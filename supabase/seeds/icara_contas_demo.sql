-- =====================================================================
-- Contas de demonstração do Içara Training Club (1 por perfil)
--
--   admin.itc@dsagende.com.br  → owner (Administrador / dono do box)
--   coach.itc@dsagende.com.br  → coach (avisos passam por aprovação)
--   aluno.itc@dsagende.com.br  → aluno com plano TOTAL Livre ativo, anamnese e
--                                 consentimento LGPD preenchidos, mensalidade paga
--
-- NÃO rode este arquivo direto: a senha fica fora do git. Use
--   scripts/seed-icara-demo.sh
-- que troca {{DEMO_PASSWORD}} pela senha do arquivo .env.seed (gitignored).
--
-- Pode rodar mais de uma vez: se a conta já existe, só reaplica senha, papel e plano.
--
-- is_test = false de propósito: pessoas com is_test aparecem no "login de teste"
-- (list_test_people / claim_test_person), que qualquer visitante consegue usar.
-- =====================================================================
do $$
declare
  v_box      uuid;
  v_instance uuid;
  v_pass     text := '{{DEMO_PASSWORD}}';
  v_plan     plans;
  v_today    date;
  acc        record;
  v_uid      uuid;
  v_pid      uuid;
begin
  if v_pass like '{{%' or length(v_pass) < 10 then
    raise exception 'Senha não substituída: rode scripts/seed-icara-demo.sh';
  end if;

  select id into v_box from boxes where slug = 'icara-training-club';
  if v_box is null then raise exception 'Box icara-training-club não encontrado'; end if;
  select (now() at time zone timezone)::date into v_today from boxes where id = v_box;

  select * into v_plan from plans where box_id = v_box and code = 'TOT_LIVRE_MENSAL' and active;
  if v_plan.id is null then raise exception 'Plano TOT_LIVRE_MENSAL não encontrado/ativo'; end if;

  select u.instance_id into v_instance from auth.users u where u.instance_id is not null limit 1;
  v_instance := coalesce(v_instance, '00000000-0000-0000-0000-000000000000');

  for acc in
    select * from (values
      ('admin.itc@dsagende.com.br', 'Admin Demonstração ITC', 'owner'::member_role, '+5548900000101', date '1988-03-14'),
      ('coach.itc@dsagende.com.br', 'Coach Demonstração ITC', 'coach'::member_role, '+5548900000102', date '1993-07-22'),
      ('aluno.itc@dsagende.com.br', 'Aluno Demonstração ITC', 'aluno'::member_role, '+5548900000103', date '1997-11-05')
    ) t(email, name, role, phone, birth)
  loop
    -- 1. conta de login (confirmada, senha bcrypt)
    select id into v_uid from auth.users where lower(email) = acc.email;
    if v_uid is null then
      v_uid := gen_random_uuid();
      insert into auth.users (
        instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
        raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
        confirmation_token, recovery_token, email_change_token_new, email_change
      ) values (
        v_instance, v_uid, 'authenticated', 'authenticated', acc.email, crypt(v_pass, gen_salt('bf')), now(),
        jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email')),
        jsonb_build_object('full_name', acc.name, 'box_id', v_box, 'demo_account', true),
        now(), now(), '', '', '', ''
      );
      insert into auth.identities (id, user_id, provider_id, identity_data, provider, created_at, updated_at)
      values (gen_random_uuid(), v_uid, v_uid::text,
              jsonb_build_object('sub', v_uid::text, 'email', acc.email, 'email_verified', true),
              'email', now(), now());
    else
      update auth.users
         set encrypted_password = crypt(v_pass, gen_salt('bf')),
             email_confirmed_at = coalesce(email_confirmed_at, now()),
             banned_until = null, updated_at = now()
       where id = v_uid;
    end if;

    -- 2. cadastro no box
    select id into v_pid from people where box_id = v_box and auth_user_id = v_uid;
    if v_pid is null then
      insert into people (box_id, auth_user_id, name, phone, role, birth_date, is_test, active, financial_status)
      values (v_box, v_uid, acc.name, acc.phone, acc.role, acc.birth, false, true, 'ativo')
      returning id into v_pid;
    end if;

    update people set
      name = acc.name, role = acc.role, active = true, deactivated_at = null, is_test = false,
      blocked_at = null, financial_status = 'ativo',
      can_publish_notices_directly = false,          -- coach: avisos vão para aprovação do admin
      plan       = case when acc.role = 'aluno' then 'ilimitado'::plan_kind end,
      plan_id    = case when acc.role = 'aluno' then v_plan.id end,
      due_date   = case when acc.role = 'aluno' then v_today + 30 end
    where id = v_pid;

    -- 3. sem troca de senha obrigatória: login imediato
    insert into profiles (user_id, must_change_password) values (v_uid, false)
    on conflict (user_id) do update set must_change_password = false;

    -- 4. aluno: anamnese (PAR-Q) + consentimento e mensalidade paga
    if acc.role = 'aluno' then
      insert into health_forms (person_id, consent_at, consent_version,
                                has_heart_condition, has_chest_pain, had_dizziness,
                                has_injury, injury_info, uses_medication, coach_notes, injuries, experience)
      values (v_pid, now(), 'v1', false, false, false,
              true, 'Tendinite leve no ombro direito (2024), já tratada.', false,
              'Conta de demonstração — dados fictícios.', 'Tendinite leve no ombro direito (2024), já tratada.',
              'Treina funcional há 1 ano')
      on conflict (person_id) do nothing;

      if not exists (select 1 from payments where person_id = v_pid and status = 'pago' and paid_at > now() - interval '30 days') then
        insert into payments (box_id, person_id, kind, plan, plan_id, amount, method, status, paid_at)
        values (v_box, v_pid, 'mensalidade', 'ilimitado', v_plan.id, v_plan.monthly_price, 'pix', 'pago', now());
      end if;
    end if;
  end loop;
end $$;

-- conferência
select u.email, p.role, p.active, plan_status(p.id) as plano, pl.name as plano_nome,
       (select count(*) from health_forms h where h.person_id = p.id) as anamnese,
       coalesce(f.must_change_password, false) as troca_senha
  from people p
  join auth.users u on u.id = p.auth_user_id
  left join plans pl on pl.id = p.plan_id
  left join profiles f on f.user_id = p.auth_user_id
 where lower(u.email) in ('admin.itc@dsagende.com.br', 'coach.itc@dsagende.com.br', 'aluno.itc@dsagende.com.br')
 order by p.role;
