-- =====================================================================
-- Notificações do administrador: "Quero ser chamado" em tempo real
--
-- Depende de: 20261123_painel_admin.sql (leads, submit_lead) e
--             20261208_gestao_equipe.sql (is_owner com people.active).
--
-- O que entra:
--   1. notificacoes                → uma linha por pedido de contato, isolada por box_id
--                                    (box_id é o tenant do projeto).
--   2. RLS                         → só o administrador (owner ativo) do box lê e marca como lida.
--                                    Ninguém insere direto: quem cria é o trigger abaixo.
--   3. trigger em leads            → todo "Quero ser chamado" (submit_lead) gera a notificação,
--                                    inclusive quando o mesmo WhatsApp pede de novo em 24 h
--                                    (submit_lead atualiza o lead em vez de duplicar).
--   4. Realtime                    → o painel escuta INSERT filtrado por box_id. O Realtime
--                                    aplica o RLS, então outro box nunca recebe a linha.
--
-- LGPD: a notificação copia nome e WhatsApp do lead. Ela some junto com o lead
-- (on delete cascade), então excluir o lead a pedido do titular apaga as duas coisas.
--
-- Pode rodar mais de uma vez.
-- =====================================================================


-- ---------- 1. tabela ----------
create table if not exists notificacoes (
  id         uuid primary key default gen_random_uuid(),
  box_id     uuid not null references boxes(id) on delete cascade,
  tipo       text not null check (tipo in ('quero_ser_chamado')),
  titulo     text not null check (length(titulo) <= 120),
  mensagem   text not null check (length(mensagem) <= 800),
  lead_id    uuid references leads(id) on delete cascade,
  nome       text check (length(nome) <= 120),
  telefone   text,                                   -- E.164, para o botão do WhatsApp
  contexto   text check (length(contexto) <= 60),    -- onde clicou: interesse escolhido no formulário
  lida       boolean not null default false,
  lida_em    timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists notificacoes_box_created_idx on notificacoes (box_id, created_at desc);
create index if not exists notificacoes_box_unread_idx  on notificacoes (box_id) where not lida;
create index if not exists notificacoes_lead_idx        on notificacoes (lead_id);


-- ---------- 2. RLS ----------
alter table notificacoes enable row level security;
revoke all on notificacoes from anon, authenticated;
grant select on notificacoes to authenticated;
grant update (lida) on notificacoes to authenticated;  -- só o status de leitura (lida_em vem do trigger)

drop policy if exists notificacoes_owner_read on notificacoes;
create policy notificacoes_owner_read on notificacoes for select to authenticated
  using (is_owner(box_id));

drop policy if exists notificacoes_owner_mark_read on notificacoes;
create policy notificacoes_owner_mark_read on notificacoes for update to authenticated
  using (is_owner(box_id)) with check (is_owner(box_id));

-- lida_em acompanha lida (o cliente só manda lida = true/false)
create or replace function _notificacoes_lida_em() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.lida is distinct from old.lida then
    new.lida_em := case when new.lida then now() else null end;
  end if;
  return new;
end $$;

drop trigger if exists notificacoes_lida_em on notificacoes;
create trigger notificacoes_lida_em before update on notificacoes
  for each row execute function _notificacoes_lida_em();


-- ---------- 3. disparo a partir do "Quero ser chamado" ----------
create or replace function _notificar_lead() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_fone text; v_msg text; v_titulo text;
begin
  -- update que não é um novo pedido (recepção mudando status/anotação): não notifica
  if tg_op = 'UPDATE' and new.consent_at is not distinct from old.consent_at then
    return new;
  end if;

  v_fone := regexp_replace(coalesce(new.phone, ''), '\D', '', 'g');
  if length(v_fone) in (12, 13) and left(v_fone, 2) = '55' then
    v_fone := '(' || substr(v_fone, 3, 2) || ') ' || substr(v_fone, 5, length(v_fone) - 8) || '-' || right(v_fone, 4);
  else
    v_fone := new.phone;
  end if;

  v_titulo := case when tg_op = 'UPDATE' then 'Pediu contato de novo' else 'Nova solicitação de contato' end;
  v_msg := new.name || ' · ' || v_fone
        || ' · ' || coalesce('Interesse: ' || new.interest, 'Formulário da página')
        || coalesce(' · "' || left(new.message, 200) || '"', '');

  insert into notificacoes (box_id, tipo, titulo, mensagem, lead_id, nome, telefone, contexto)
  values (new.box_id, 'quero_ser_chamado', v_titulo, left(v_msg, 800), new.id, new.name, new.phone, new.interest);
  return new;
end $$;
revoke execute on function _notificar_lead() from public, anon, authenticated;

drop trigger if exists leads_notificar on leads;
create trigger leads_notificar after insert or update of consent_at on leads
  for each row execute function _notificar_lead();


-- ---------- 4. Realtime ----------
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notificacoes') then
    alter publication supabase_realtime add table notificacoes;
  end if;
end $$;
