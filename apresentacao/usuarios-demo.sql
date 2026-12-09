-- =====================================================================
-- Box de DEMONSTRAÇÃO para a apresentação da disciplina (SENAC)
--
-- Cria um box separado ("Box Demonstração", slug demo) com 3 contas de teste
-- (gestor, coach e aluno), grade de aulas todos os dias e um plano.
-- Fica isolado do Içara Training Club: quem testar NÃO vê dados de alunos reais.
--
-- Como rodar: Supabase → SQL Editor → cole tudo → Run.
-- Pode rodar de novo a qualquer momento: recria a grade e REDEFINE as senhas
-- (útil se alguém trocar a senha durante a aula).
--
-- Endereços para testar (depois de rodar):
--   Aluno:          https://dev-juliadimas.github.io/ds-agende/clientes/demo/agenda
--   Gestor / coach: https://dev-juliadimas.github.io/ds-agende/clientes/demo/painel
--
-- Para desligar depois da apresentação:
--   update boxes set is_active = false where slug = 'demo';
-- =====================================================================

-- Ajuda: grava só as colunas que existem neste banco (o banco de produção pode estar
-- um pouco diferente do schema.sql). Coluna ausente é pulada, sem erro.
create or replace function pg_temp.demo_set(p_table text, p_id uuid, p_vals jsonb, p_key text default 'id')
returns void language plpgsql as $f$
declare k text; v jsonb;
begin
  for k, v in select * from jsonb_each(p_vals) loop
    if exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = p_table and column_name = k) then
      if v = 'null'::jsonb then
        execute format('update public.%I set %I = null where %I = %L', p_table, k, p_key, p_id);
      else
        execute format('update public.%I set %I = %L where %I = %L', p_table, k, v #>> '{}', p_key, p_id);
      end if;
    else
      raise notice 'Coluna %.% não existe neste banco: pulada.', p_table, k;
    end if;
  end loop;
end $f$;

do $$
declare
  v_box   uuid;
  v_cross uuid;
  v_func  uuid;
  v_plan  uuid;
  v_coach uuid;
  u record;
  s record;
  v_uid uuid;
  v_person uuid;
begin
  -- ---------- 1. Box ----------
  select id into v_box from boxes where slug = 'demo';
  if v_box is null then
    insert into boxes (name, slug) values ('Box Demonstração', 'demo') returning id into v_box;
  end if;
  perform pg_temp.demo_set('boxes', v_box, jsonb_build_object(
    'name', 'Box Demonstração',
    'category', 'Demonstração',
    'is_active', true,
    'brand_primary', '#472415',
    'brand_secondary', '#BF9055',
    'test_login_enabled', false,   -- login só por e-mail e senha
    'gps_checkin_enabled', false,  -- ninguém está fisicamente no box
    'book_ahead_days', 7,
    'min_cancel_minutes', 0,       -- cancelar até o início, sem penalidade
    'noshow_rule_enabled', false,
    'dispatch_reminder', false, 'dispatch_waitlist', false, 'dispatch_billing', false,
    'dispatch_badge', false, 'dispatch_rescue', false   -- sem mensagens de WhatsApp
  ));

  -- ---------- 2. Modalidades ----------
  insert into modalities (box_id, code, name, color, display_order)
  values (v_box, 'CROSS', 'CROSS', '#A65233', 1),
         (v_box, 'FUNCIONAL', 'FUNCIONAL', '#BF9055', 2)
  on conflict (box_id, code) do update set name = excluded.name, color = excluded.color, active = true;
  select id into v_cross from modalities where box_id = v_box and code = 'CROSS';
  select id into v_func  from modalities where box_id = v_box and code = 'FUNCIONAL';

  -- ---------- 3. Plano ----------
  insert into plans (box_id, code, name, family, kind, weekly_limit, period, months, monthly_price, display_order)
  values (v_box, 'TOT_LIVRE_MENSAL', 'TOTAL Livre · Mensal', 'TOTAL', 'plano', null, 'mensal', 1, 199.00, 1)
  on conflict (box_id, code) do update set active = true;
  select id into v_plan from plans where box_id = v_box and code = 'TOT_LIVRE_MENSAL';
  delete from plan_modalities where plan_id = v_plan;
  insert into plan_modalities (plan_id, modality_id) values (v_plan, v_cross), (v_plan, v_func);

  -- ---------- 4. Contas (auth) + cadastro no box ----------
  for u in
    select * from (values
      ('gestor.demo@dsagende.test', 'Gestor-svxh5857', 'Gestor Demonstração', 'owner'::member_role, '5548900000001'),
      ('coach.demo@dsagende.test',  'Coach-ncwx3876',  'Coach Demonstração',  'coach'::member_role, '5548900000002'),
      ('aluno.demo@dsagende.test',  'Aluno-swfk5664',  'Aluno Demonstração',  'aluno'::member_role, '5548900000003')
    ) as t(email, pw, name, role, phone)
  loop
    select id into v_uid from auth.users where email = u.email;
    if v_uid is null then
      v_uid := gen_random_uuid();
      insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                              raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                              confirmation_token, email_change, email_change_token_new, recovery_token)
      values ('00000000-0000-0000-0000-000000000000', v_uid, 'authenticated', 'authenticated', u.email,
              extensions.crypt(u.pw, extensions.gen_salt('bf')), now(),
              '{"provider":"email","providers":["email"]}'::jsonb,
              jsonb_build_object('box_id', v_box, 'phone', u.phone), now(), now(), '', '', '', '');
      insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
      values (gen_random_uuid(), v_uid, v_uid::text,
              jsonb_build_object('sub', v_uid::text, 'email', u.email, 'email_verified', true),
              'email', now(), now(), now());
    else
      update auth.users set encrypted_password = extensions.crypt(u.pw, extensions.gen_salt('bf')),
                            email_confirmed_at = coalesce(email_confirmed_at, now()), updated_at = now()
       where id = v_uid;
    end if;

    if to_regclass('public.profiles') is not null then
      insert into profiles (user_id) values (v_uid) on conflict (user_id) do nothing;
      perform pg_temp.demo_set('profiles', v_uid,
        '{"must_change_password": false, "is_super_admin": false}'::jsonb, 'user_id');
    end if;

    select id into v_person from people where box_id = v_box and phone = u.phone;
    if v_person is null then
      insert into people (box_id, name, phone, role) values (v_box, u.name, u.phone, u.role)
      returning id into v_person;
    end if;
    update people set auth_user_id = null where auth_user_id = v_uid and id <> v_person;
    update people set name = u.name, role = u.role, auth_user_id = v_uid where id = v_person;
    perform pg_temp.demo_set('people', v_person, jsonb_build_object(
      'is_test', true, 'active', true, 'deactivated_at', null, 'blocked_at', null, 'financial_status', 'ativo',
      'plan',     case when u.role = 'aluno' then 'ilimitado' end,
      'plan_id',  case when u.role = 'aluno' then v_plan end,
      'due_date', case when u.role = 'aluno' then current_date + 30 end
    ));

    if u.role = 'coach' then v_coach := v_person; end if;
  end loop;

  -- ---------- 5. Grade: todos os dias, 5 horários ----------
  insert into schedule_slots (box_id, weekday, start_time, capacity, modality_id)
  select v_box, d, t::time, 12, case when t in ('07:00', '19:00') then v_func else v_cross end
    from generate_series(0, 6) d, unnest(array['07:00', '12:00', '18:00', '19:00', '20:00']) t
  on conflict (box_id, weekday, start_time) do update
    set capacity = 12, modality_id = excluded.modality_id;
  for s in select id from schedule_slots where box_id = v_box loop
    perform pg_temp.demo_set('schedule_slots', s.id, jsonb_build_object('coach_id', v_coach, 'active', true));
  end loop;

  raise notice 'Box Demonstração pronto (id %).', v_box;
end $$;

-- Conferência:
-- select p.name, p.role, u.email from people p join boxes b on b.id = p.box_id
--   left join auth.users u on u.id = p.auth_user_id where b.slug = 'demo' order by p.role;
