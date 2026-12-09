-- =====================================================================
-- Grade semanal e regras do box editáveis pelo administrador
-- Painel do administrador → Turmas → "Grade semanal e regras"
--
-- Depende de: 20261119_icara_training_club.sql (modalities, schedule_slots.modality_id),
--             20261130_feriados_aulas_especiais.sql (ensure_sessions, colunas de cancelamento),
--             20261130_horario_fixo.sql (recurring_bookings),
--             20261207_coach_por_aula_e_trocas.sql (coach_swaps),
--             20261208_gestao_equipe.sql (_is_box_coach com people.active).
--
-- O que entra:
--   1. admin_get_grade     → grade ativa + modalidades + regras, com quantos alunos cada turma tem.
--   2. admin_save_slot     → cria ou edita uma turma da grade.
--        • vagas, cota de experimental, coach, modalidade, nível, nome e duração valem na hora
--          (as reservas leem schedule_slots ao vivo);
--        • mudar o DIA ou o HORÁRIO só pode quando a turma não tem reserva futura nem aluno
--          com horário fixo: senão os alunos ficariam numa aula que mudou de hora sem saber.
--          Nesse caso o admin cria a turma nova e remove a antiga (que avisa quantos saem).
--        • baixar as vagas abaixo do que já está reservado não tira ninguém: só avisa.
--   3. admin_remove_slot   → tira a turma da grade: cancela as aulas futuras, desfaz as reservas,
--                            limpa a lista de espera e desliga os horários fixos dos alunos.
--                            Criar de novo no mesmo dia/horário reabre as aulas canceladas.
--   4. admin_set_box_rules → prazo para cancelar sem perder o crédito, antecedência da agenda
--                            e carência do pagamento (as três já são aplicadas pelas RPCs de reserva).
--
-- Pode rodar mais de uma vez.
-- =====================================================================

-- marcador das aulas canceladas por remoção da turma (para reabrir se a turma voltar)
create or replace function _slot_removed_reason() returns text
language sql immutable set search_path = public as $$ select 'Turma removida da grade'::text $$;


-- ---------- 1. leitura ----------
create or replace function admin_get_grade(p_box uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare bx boxes; v jsonb;
begin
  perform _assert_owner(p_box);
  select * into bx from boxes where id = p_box;

  select jsonb_build_object(
    'rules', jsonb_build_object(
      'min_cancel_minutes', bx.min_cancel_minutes,
      'book_ahead_days',    bx.book_ahead_days,
      'grace_days',         bx.grace_days),
    'modalities', coalesce((
      select jsonb_agg(jsonb_build_object('id', m.id, 'code', m.code, 'name', m.name, 'color', m.color) order by m.display_order, m.name)
        from modalities m where m.box_id = p_box and m.active), '[]'::jsonb),
    'slots', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', sl.id,
               'weekday', sl.weekday,
               'start_time', to_char(sl.start_time, 'HH24:MI'),
               'duration_min', sl.duration_min,
               'level', sl.level,
               'capacity', sl.capacity,
               'trial_quota', sl.trial_quota,
               'label', sl.label,
               'modality_id', sl.modality_id,
               'modality_name', m.name,
               'modality_color', m.color,
               'coach_id', sl.coach_id,
               'coach_name', c.name,
               'future_bookings', coalesce(fb.n, 0),
               'max_booked', coalesce(fb.max_n, 0),
               'fixed_students', (select count(*) from recurring_bookings rb where rb.schedule_slot_id = sl.id and rb.active))
             order by sl.weekday, sl.start_time)
        from schedule_slots sl
        left join modalities m on m.id = sl.modality_id
        left join people c on c.id = sl.coach_id
        left join lateral (
          select sum(k.n)::int as n, max(k.n)::int as max_n from (
            select count(*) as n
              from class_sessions s join bookings b on b.session_id = s.id
             where s.slot_id = sl.id and s.starts_at > now() and not s.cancelled
               and b.status in ('reservado', 'pre_reserva')
             group by s.id) k
        ) fb on true
       where sl.box_id = p_box and sl.active), '[]'::jsonb)
  ) into v;
  return v;
end $$;


-- ---------- 2. criar / editar turma ----------
create or replace function admin_save_slot(
  p_box uuid, p_slot uuid, p_weekday int, p_time time, p_duration int,
  p_capacity int, p_trial_quota int, p_modality uuid, p_coach uuid, p_level text, p_label text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  sl schedule_slots; other schedule_slots; v_id uuid; v_label text := nullif(trim(coalesce(p_label, '')), '');
  v_moved boolean := false; v_over int := 0; v_reopened int := 0;
begin
  perform _assert_owner(p_box);

  if p_weekday is null or p_weekday not between 0 and 6 or p_time is null then raise exception 'HORARIO_INVALIDO'; end if;
  if p_duration is null or p_duration not between 15 and 240 then raise exception 'DURACAO_INVALIDA'; end if;
  if p_capacity is null or p_capacity not between 1 and 200 then raise exception 'CAPACIDADE_INVALIDA'; end if;
  if p_trial_quota is null or p_trial_quota < 0 or p_trial_quota > p_capacity then raise exception 'COTA_INVALIDA'; end if;
  if p_level is null or p_level not in ('misto', 'iniciante', 'scaled', 'rx') then raise exception 'NIVEL_INVALIDO'; end if;
  if v_label is not null and length(v_label) > 40 then raise exception 'NOME_TURMA_INVALIDO'; end if;
  if p_modality is not null and not exists (select 1 from modalities where id = p_modality and box_id = p_box and active) then
    raise exception 'MODALIDADE_INVALIDA';
  end if;
  -- coach precisa estar ativo; manter o coach que a turma já tinha não é bloqueado
  if p_coach is not null and not _is_box_coach(p_box, p_coach)
     and not exists (select 1 from schedule_slots where id = p_slot and coach_id = p_coach) then
    raise exception 'COACH_INVALIDO';
  end if;

  if p_slot is null then
    -- turma nova. Se já existiu uma turma removida nesse dia/horário, ela volta (o unique não deixa duas).
    select * into other from schedule_slots
     where box_id = p_box and weekday = p_weekday and start_time = p_time for update;
    if other.id is not null and other.active then raise exception 'HORARIO_OCUPADO'; end if;

    if other.id is not null then
      update schedule_slots
         set active = true, duration_min = p_duration, capacity = p_capacity, trial_quota = p_trial_quota,
             modality_id = p_modality, coach_id = p_coach, level = p_level::class_level, label = v_label
       where id = other.id;
      v_id := other.id;
      -- as aulas futuras canceladas pela remoção voltam; em dia de feriado ficam canceladas pelo feriado
      update class_sessions s
         set cancelled = false, cancel_reason = null, cancelled_at = null
       where s.slot_id = v_id and s.starts_at > now() and s.closed_at is null
         and s.cancelled and s.cancel_reason = _slot_removed_reason()
         and not exists (select 1 from special_days sd join boxes b on b.id = sd.box_id
                          where sd.box_id = p_box and sd.kind = 'feriado'
                            and sd.day = (s.starts_at at time zone b.timezone)::date);
      get diagnostics v_reopened = row_count;
      update class_sessions s
         set cancel_reason = sd.title, cancelled_by_holiday = true
        from special_days sd, boxes b
       where b.id = p_box and sd.box_id = p_box and sd.kind = 'feriado'
         and s.slot_id = v_id and s.starts_at > now() and s.closed_at is null
         and s.cancelled and s.cancel_reason = _slot_removed_reason()
         and sd.day = (s.starts_at at time zone b.timezone)::date;
    else
      insert into schedule_slots (box_id, weekday, start_time, duration_min, capacity, trial_quota, modality_id, coach_id, level, label)
      values (p_box, p_weekday, p_time, p_duration, p_capacity, p_trial_quota, p_modality, p_coach, p_level::class_level, v_label)
      returning id into v_id;
    end if;

  else
    select * into sl from schedule_slots where id = p_slot for update;
    if sl.id is null or sl.box_id <> p_box or not sl.active then raise exception 'TURMA_NAO_ENCONTRADA'; end if;
    v_id := sl.id;
    v_moved := sl.weekday <> p_weekday or sl.start_time <> p_time;

    if v_moved then
      if exists (select 1 from schedule_slots where box_id = p_box and weekday = p_weekday and start_time = p_time and id <> sl.id) then
        raise exception 'HORARIO_OCUPADO';
      end if;
      -- aluno com reserva futura (inclusive cancelamento tardio, que conta crédito) ou horário fixo → não muda
      if exists (select 1 from class_sessions s join bookings b on b.session_id = s.id
                  where s.slot_id = sl.id and s.starts_at > now() and s.closed_at is null
                    and b.status not in ('cancelado', 'expirado'))
         or exists (select 1 from recurring_bookings where schedule_slot_id = sl.id and active) then
        raise exception 'HORARIO_COM_ALUNOS';
      end if;
      -- Aulas já geradas no horário antigo (nenhum aluno ativo nelas). Sem reserva nenhuma: saem.
      -- Com histórico (reserva cancelada/expirada, que pode ter pagamento ligado): ficam canceladas.
      -- ensure_sessions gera as do horário novo.
      delete from class_sessions s
       where s.slot_id = sl.id and s.starts_at > now() and s.closed_at is null
         and not exists (select 1 from bookings b where b.session_id = s.id);
      update class_sessions
         set cancelled = true, cancel_reason = 'Horário da turma mudou', cancelled_at = now(), cancelled_by_holiday = false
       where slot_id = sl.id and starts_at > now() and closed_at is null and not cancelled;
      delete from waitlist w using class_sessions s
       where w.session_id = s.id and s.slot_id = sl.id and s.starts_at > now() and s.cancelled;
    end if;

    if sl.coach_id is distinct from p_coach then
      update class_sessions set coach_override = null
       where slot_id = sl.id and coach_override is not distinct from p_coach and starts_at > now();
      update coach_swaps set status = 'cancelada', decided_at = now()
       where slot_id = sl.id and scope = 'turma' and status = 'pendente';
    end if;

    update schedule_slots
       set weekday = p_weekday, start_time = p_time, duration_min = p_duration, capacity = p_capacity,
           trial_quota = p_trial_quota, modality_id = p_modality, coach_id = p_coach,
           level = p_level::class_level, label = v_label
     where id = sl.id;
  end if;

  perform ensure_sessions(p_box);

  -- aulas futuras com mais reservas do que as vagas novas (ninguém é tirado; só avisa)
  select count(*) into v_over from (
    select s.id from class_sessions s join bookings b on b.session_id = s.id
     where s.slot_id = v_id and s.starts_at > now() and not s.cancelled and s.capacity_override is null
       and b.status in ('reservado', 'pre_reserva')
     group by s.id having count(*) > p_capacity) k;

  return jsonb_build_object('slot_id', v_id, 'created', p_slot is null, 'moved', v_moved,
                            'over_capacity', v_over, 'reopened_sessions', v_reopened);
end $$;


-- ---------- 3. remover turma ----------
create or replace function admin_remove_slot(p_slot uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare sl schedule_slots; v_ids uuid[]; v_bookings int; v_fixed int;
begin
  select * into sl from schedule_slots where id = p_slot for update;
  if sl.id is null or not sl.active then raise exception 'TURMA_NAO_ENCONTRADA'; end if;
  perform _assert_owner(sl.box_id);

  update schedule_slots set active = false where id = sl.id;

  with upd as (
    update class_sessions s
       set cancelled = true, cancel_reason = _slot_removed_reason(), cancelled_at = now()
     where s.slot_id = sl.id and s.starts_at > now() and s.closed_at is null and not s.cancelled
    returning s.id
  ) select coalesce(array_agg(id), '{}') into v_ids from upd;

  -- as que já estavam canceladas por feriado passam a ser "turma removida":
  -- senão tirar o feriado depois reabriria aula de uma turma que não existe mais
  update class_sessions
     set cancel_reason = _slot_removed_reason(), cancelled_by_holiday = false
   where slot_id = sl.id and starts_at > now() and closed_at is null and cancelled_by_holiday;

  update bookings set status = 'cancelado', cancel_reason = 'turma_removida'
   where session_id = any(v_ids) and status in ('reservado', 'pre_reserva');
  get diagnostics v_bookings = row_count;

  delete from waitlist where session_id = any(v_ids);

  update recurring_bookings set active = false, updated_at = now()
   where schedule_slot_id = sl.id and active;
  get diagnostics v_fixed = row_count;

  update coach_swaps set status = 'cancelada', decided_at = now()
   where status = 'pendente' and (slot_id = sl.id or session_id = any(v_ids));

  return jsonb_build_object('cancelled_sessions', coalesce(array_length(v_ids, 1), 0),
                            'cancelled_bookings', v_bookings, 'fixed_students', v_fixed);
end $$;


-- ---------- 4. regras ----------
create or replace function admin_set_box_rules(p_box uuid, p_min_cancel_minutes int, p_book_ahead_days int, p_grace_days int)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _assert_owner(p_box);
  if p_min_cancel_minutes is null or p_min_cancel_minutes not between 0 and 2880
     or p_book_ahead_days is null or p_book_ahead_days not between 0 and 60
     or p_grace_days is null or p_grace_days not between 0 and 15 then
    raise exception 'REGRA_INVALIDA';
  end if;
  update boxes
     set min_cancel_minutes = p_min_cancel_minutes, book_ahead_days = p_book_ahead_days, grace_days = p_grace_days
   where id = p_box;
end $$;


-- ---------- permissões ----------
revoke execute on function
  _slot_removed_reason(), admin_get_grade(uuid),
  admin_save_slot(uuid, uuid, int, time, int, int, int, uuid, uuid, text, text),
  admin_remove_slot(uuid), admin_set_box_rules(uuid, int, int, int)
from public, anon;
grant execute on function
  admin_get_grade(uuid),
  admin_save_slot(uuid, uuid, int, time, int, int, int, uuid, uuid, text, text),
  admin_remove_slot(uuid), admin_set_box_rules(uuid, int, int, int)
to authenticated, service_role;
