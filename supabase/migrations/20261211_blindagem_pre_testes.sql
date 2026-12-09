-- =====================================================================
-- Blindagem antes da rodada de testes do Içara (auditoria de 24/11/2026)
-- Aplicado em produção em 24/11/2026. Ver docs/seguranca/relatorio-2026-11-24.md
--
-- 1. Login de teste não dá mais acesso de equipe (C-1)
--    Qualquer visitante faz signInAnonymously() + claim_test_person() e vira a pessoa
--    de teste escolhida. Se ela é coach/owner, ganha is_staff() e lê as anamneses
--    reais do box. Agora só dá para "virar" aluno/visitante de teste, e o Içara,
--    que já tem contas reais de demonstração, deixa de ter login de teste.
-- 2. anon sem GRANT de escrita nas tabelas (defesa em profundidade, M-3)
-- 3. search_path fixo nas funções que o linter apontou (M-4)
--
-- Pode rodar mais de uma vez.
-- =====================================================================

-- ---------- 1. login de teste ----------
update boxes set test_login_enabled = false where slug = 'icara-training-club';

create or replace function list_test_people(p_box uuid)
returns table (id uuid, name text, role member_role, plan plan_kind, billing text, phone_hint text)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.role, p.plan, plan_status(p.id), '•••• ' || right(regexp_replace(p.phone, '\D', '', 'g'), 4)
    from people p join boxes b on b.id = p.box_id
   where p.box_id = p_box and p.is_test and b.test_login_enabled
     and p.role not in ('owner', 'coach')
   order by p.role, p.name
$$;

create or replace function claim_test_person(p_person uuid)
returns people
language plpgsql security definer set search_path = public as $$
declare p people;
begin
  if auth.uid() is null then raise exception 'NAO_AUTENTICADO'; end if;
  select pp.* into p from people pp join boxes b on b.id = pp.box_id
   where pp.id = p_person and pp.is_test and b.test_login_enabled
     and pp.role not in ('owner', 'coach');          -- equipe nunca por login de teste
  if p.id is null then raise exception 'TESTE_DESATIVADO'; end if;

  update people set auth_user_id = null where auth_user_id = auth.uid() and id <> p_person;
  update people set auth_user_id = auth.uid() where id = p_person returning * into p;
  return p;
end $$;

-- ---------- 2. anon: só leitura onde precisa ----------
-- Hoje o RLS já barra (não há policy de escrita), mas o GRANT não deveria existir.
revoke insert, update, delete, truncate on all tables in schema public from anon;
revoke select on
  people, payments, bookings, waitlist, class_sessions, special_days, stories, story_views,
  wods, recurrences, recurring_bookings, whatsapp_outbox, bot_sessions, checkin_tokens,
  person_badges, badges, schedule_slots, boxes
from anon;
-- featured_clients continua legível por anon (seção "Clientes" da landing).

-- ---------- 3. search_path ----------
alter function is_birthday(date, date)              set search_path = public;
alter function billing_status(uuid)                  set search_path = public;
alter function normalize_phone(text)                 set search_path = public;
alter function normalize_cpf(text)                   set search_path = public;
alter function is_valid_cpf(text)                    set search_path = public;
alter function _week_start(timestamptz, text)        set search_path = public;
alter function _provisional_password(text, text)     set search_path = public;
alter function award_badges()                        set search_path = public;
alter function expire_holds()                        set search_path = public;
alter function enforce_billing()                     set search_path = public;
alter function _confirm_payment(uuid, pay_method, uuid) set search_path = public;
alter function _close_session(uuid)                  set search_path = public;
alter function _checkin_qr(uuid, text, uuid)         set search_path = public;
