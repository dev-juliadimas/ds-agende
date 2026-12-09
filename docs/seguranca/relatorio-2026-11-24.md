# Relatório de segurança e proteção de dados — DS Agende

**Data:** 24/11/2026 · **Escopo:** código do repositório (branch `feat/gestao-equipe`), banco de produção `DS-Agende` (zmqngxecjncadjsyrncz) e configuração pública do Supabase Auth · **Contexto:** rodada de testes com equipe e alunos do Içara Training Club.

**Como foi feito:** leitura do código e das 32 migrations; consulta *somente leitura* ao banco de produção (políticas RLS, GRANTs, funções `security definer`, triggers); `supabase db advisors`; leitura de `/auth/v1/settings`; testes de leitura via API REST com a chave pública como anônimo, aluno e coach. Nenhum teste de escrita foi feito em produção.

---

## Resumo

| # | Severidade | Achado | Status |
|---|---|---|---|
| C-1 | **Crítica** | Qualquer visitante vira o **coach de teste do Içara** e lê as anamneses reais | **Corrigido** em 24/11 |
| A-1 | Alta | `link_my_account`: conta nova se liga a um cadastro só pelo telefone, inclusive de coach/owner | Precisa decisão de produto |
| A-2 | Alta | Cadastro aberto + e-mail **autoconfirmado** + login anônimo ligado | Ajuste no painel do Supabase |
| M-1 | Média | `check_signup_phone` / `check_self_signup` (anônimas) dizem se um telefone é aluno do box | Plano abaixo |
| M-2 | Média | Senha mínima de 6 caracteres; proteção contra senha vazada desligada | Ajuste no painel |
| M-3 | Média | `anon` tem GRANT de INSERT/UPDATE/DELETE em `people`, `payments`, `bookings`… (o RLS barra, mas não deveria existir) | **Corrigido** em 24/11 |
| M-4 | Média | 13 funções sem `search_path` fixo (3 delas `security definer`) | **Corrigido** em 24/11 |
| M-5 | Média | Sem Content-Security-Policy / HSTS / X-Frame-Options; sessão no `localStorage` | Plano abaixo |
| B-1 | Baixa | Coach vê anamnese de toda a equipe do box (não só de alunos) | Plano abaixo |
| B-2 | Baixa | Owner lê o CPF completo via `select` direto em `people` | Plano abaixo |
| B-3 | Baixa | `waitlist` aceita INSERT direto sem checar plano/limite | Plano abaixo |

**O que está bem:** RLS ativo em **todas** as 31 tabelas do `public`; nenhuma tabela tem política de escrita para o cliente (tudo passa por RPCs que conferem `auth.uid()`); isolamento entre boxes correto em todas as políticas; views com `security_invoker`; nenhuma chave secreta no código, no `dist/` ou no histórico do git.

---

## 1. Isolamento multi-tenant e RLS

**RLS ligado em 31/31 tabelas.** As políticas são só de leitura (exceto `notices`, `daily_wods`, `stories`, `story_views`, `waitlist`), e sempre filtram por box com `is_member/is_staff/is_owner(box_id)`, que exigem `people.auth_user_id = auth.uid()` **e** box ativo.

Testes feitos com a API REST (chave pública):

| Quem | `people` | `health_forms` | `payments` | `bookings` | `leads` |
|---|---|---|---|---|---|
| Anônimo (sem login) | 0 | negado | 0 | 0 | negado |
| Aluno demo | 1 (o próprio) | 0 | 1 (o próprio) | 0 | 0 |
| Coach demo | 1 (o próprio) | **3** (todas do box) | 0 | 17 (do box) | 0 |

Escrita: `people`, `payments`, `bookings`, `class_sessions`, `special_days` não têm política de INSERT/UPDATE/DELETE → o RLS nega tudo; as mudanças passam por RPCs `security definer` que conferem papel e box (`_assert_owner`, `_assert_staff`, `_assert_can_act_for`, `caller_person`). Os avisos de coach passam pelo trigger `notices_before_write`, que força `status = 'pending'` para quem não pode publicar direto — a moderação não dá para pular pela API.

Tabelas com RLS e **zero** políticas (`boxes`, `schedule_slots`, `checkin_tokens`, `bot_sessions`, `whatsapp_outbox`, `badges`, `person_badges`, `recurrences`): ninguém lê direto, só via RPC. Correto.

### C-1 (Crítica) — login de teste dá acesso de coach a qualquer visitante

- O box do Içara está com `test_login_enabled = true` e tem um **coach de teste** (`is_test = true`).
- `list_test_people` é executável por `anon` e lista esse coach (confirmado: retorna `["coach","aluno","aluno","aluno"]`).
- O app faz `signInAnonymously()` + `claim_test_person(id)` (`src/lib/api/agenda.js:104`). A função só confere `auth.uid() is not null` — qualquer pessoa na internet consegue.
- Virando esse coach, `is_staff(Içara)` fica verdadeiro e a política `health_forms_staff_read` libera **todas as anamneses do box**, incluindo as de pessoas reais (hoje: 3 fichas, de 1 owner, 1 coach e 1 aluno real), além de `staff_people`, chamada e agenda de todos.

Dado de saúde é dado sensível (LGPD art. 11). **Corrigir antes de liberar os testes.**

**Correção** (em `supabase/migrations/20261211_blindagem_pre_testes.sql`): desliga o login de teste do Içara (agora há contas reais de demonstração) e faz `list_test_people`/`claim_test_person` recusarem `owner`/`coach` em qualquer box.

### A-1 (Alta) — vínculo de conta só pelo telefone

`link_my_account(box, phone)` liga a conta logada ao primeiro cadastro do box com aquele telefone que ainda não tem conta — inclusive de papel `coach` ou `owner`. Junto com A-2 (qualquer um cria conta sem confirmar e-mail), quem souber o WhatsApp de um coach recém-cadastrado pelo admin vira esse coach.

No Içara de hoje o risco é baixo: toda a equipe e os alunos reais já têm conta. Ele cresce a cada pessoa cadastrada no painel **sem** conta. O cadastro em lote (`admin_import_students`) já cria a conta junto e não tem esse problema.

**Opções** (decisão de produto, por isso não está na migration):
1. `link_my_account` passa a ligar só `aluno`; equipe ganha conta pelo painel do admin (mesmo caminho do cadastro em lote, com senha provisória e troca no 1º acesso). **Recomendado.**
2. Exigir um segundo dado além do telefone (data de nascimento ou CPF) para ligar.

---

## 2. Dados pessoais e sensíveis (LGPD)

- **Anamnese (`health_forms`)**: gravada só por `self_signup` (com `consent_at` obrigatório e versão do termo) e lida só pela equipe do box. O aluno não lê a própria ficha pela API, só pelas RPCs. Fora C-1, está bem protegida.
  - **B-1:** a política deixa o coach ler a ficha de **toda** pessoa do box, inclusive de outros coaches e do owner. Sugestão: limitar a `role in ('aluno','visitante','dropin')` para quem não é owner.
- **Financeiro (`payments`)**: aluno vê só os próprios; owner vê do box; coach não vê. `admin_members` (com telefone, e-mail, nascimento e pendências) só para owner. `staff_people` (coach) não traz telefone nem dados financeiros. Correto.
- **CPF:** guardado em `people.cpf` (11 dígitos). As RPCs nunca devolvem o CPF, mas **B-2:** o owner consegue `select cpf from people` direto pela API. Sugestão: `revoke select (cpf) on people from authenticated` (GRANT por coluna) e mostrar só os últimos dígitos via RPC quando precisar.
- **Colunas a mais no frontend:** `src/lib/api/painel.js:48` faz `health_forms.select('*')` — aceitável (a tela mostra a ficha inteira), mas vale listar as colunas. As demais consultas diretas já listam colunas.
- **Enumeração de alunos (M-1):** `check_signup_phone` e `check_self_signup` são chamáveis sem login e respondem `nao_cadastrado` / `ja_tem_conta` / `telefone_ja_cadastrado`. Isso revela se um telefone é aluno do box. Plano: mover para depois do `signUp` (usuário autenticado) ou colocar atrás de uma Edge Function com rate limit e CAPTCHA (Supabase Auth já suporta hCaptcha/Turnstile).
- **Aniversários:** `month_birthdays` só devolve quem marcou `birthday_public`, e só para membros. Correto.
- **Contas de demonstração novas** (ver seção 5): têm acesso a dados **reais** do Içara. A senha é compartilhada, então trate essas contas como acesso de equipe e desative depois dos testes.

## 3. Autenticação, sessão e chaves

**Configuração atual do Auth** (lida em `/auth/v1/settings`):

| Item | Valor | Avaliação |
|---|---|---|
| Cadastro aberto (`disable_signup`) | `false` | ok para auto-cadastro |
| Confirmação de e-mail (`mailer_autoconfirm`) | **`true`** — não pede confirmação | **A-2**: qualquer e-mail, até de outra pessoa, vira conta na hora |
| Login anônimo | **ligado** | **A-2**: só existe para o login de teste; desligar quando ele sair |
| Provedores | só e-mail | ok |
| Proteção contra senha vazada (HaveIBeenPwned) | **desligada** (advisor) | **M-2** |
| Tamanho mínimo da senha | 6 (o front valida 6) | **M-2**: subir para 8+ com letras e números |

**Sessão:** supabase-js com `persistSession` no `localStorage` e refresh automático. É o padrão, mas um XSS lê o token — por isso a falta de CSP (M-5) pesa. O reset de senha pelo admin apaga `auth.sessions` da pessoa (bom). Não há MFA para owner.

**Força bruta:** só os limites padrão do Supabase Auth (por IP) protegem o login. Não há CAPTCHA. `submit_lead` tem limite próprio (30/hora por box). Confirme os valores em *Authentication → Rate Limits* no painel; eles não aparecem na API pública.

**Chaves:**
- O front usa só `VITE_SUPABASE_URL` e a chave **publishable** (pública por natureza). `.env` está no `.gitignore` e nunca foi commitado.
- Procurei `service_role`, `sb_secret_`, JWTs e tokens de WhatsApp/webhook em `src/`, `public/`, `dist/`, workflows e todo o histórico do git: **nenhuma chave encontrada.** O único `service_role` no bundle é texto da própria biblioteca supabase-js.
- Não há Edge Functions no projeto. O bot de WhatsApp (`src/lib/bot.js`) é só simulação da demo; o envio real está desligado no banco (`send_whatsapp := false`).

## 4. Outros pontos

- **M-3:** `anon` tem SELECT/INSERT/UPDATE/DELETE em `people`, `payments`, `bookings`, `waitlist`, `stories` etc. Hoje o RLS nega tudo (não há política para anon), mas qualquer política criada no futuro com `to public` abriria essas tabelas. A migration revoga.
- **M-4:** 13 funções sem `search_path` fixo, entre elas `_confirm_payment`, `_close_session` e `_checkin_qr` (`security definer`). A migration fixa todas.
- **M-5:** `public/_headers`, `netlify.toml` e `vercel.json` não têm `Content-Security-Policy`, `Strict-Transport-Security` nem `X-Frame-Options`/`frame-ancestors`. Sugestão: `default-src 'self'; connect-src 'self' https://zmqngxecjncadjsyrncz.supabase.co wss://zmqngxecjncadjsyrncz.supabase.co; img-src 'self' data: https:; frame-ancestors 'none'` (testar o app antes).
- **B-3:** `src/lib/api/rpc.js:80` faz INSERT direto em `waitlist`. A política confere dono e aula futura, mas não plano em dia nem limite semanal. Melhor usar uma RPC, como na reserva.
- **Validação no backend:** as RPCs validam nome, telefone, CPF (com dígito), e-mail, tamanho de texto e limite de linhas (500 no lote). Não vi SQL dinâmico (sem `execute format(...)` com entrada do usuário), então não há injeção de SQL. O React escapa o HTML por padrão e não encontrei `dangerouslySetInnerHTML` com dado do usuário.

## 5. Plano de correção — antes dos testes

| Ordem | Ação | Onde | Esforço |
|---|---|---|---|
| 1 | ✅ Feito em 24/11: `supabase/migrations/20261211_blindagem_pre_testes.sql` (C-1, M-3, M-4) | SQL Editor ou `supabase db query --remote -f …` | 5 min |
| 2 | Desligar **Allow anonymous sign-ins** (o Içara não usa mais login de teste; a demo `/demo` roda em memória) | Painel → Authentication → Sign In / Providers | 1 min |
| 3 | Ligar **Confirm email** e **Leaked password protection**; senha mínima 8 | Painel → Authentication | 2 min |
| 4 | Decidir A-1 (recomendado: `link_my_account` só para aluno) | migration nova | 30 min |
| 5 | Headers de segurança (CSP, HSTS, frame-ancestors) | `public/_headers`, `netlify.toml`, `vercel.json` | 30 min + teste |
| 6 | CAPTCHA no login/cadastro e checagem de telefone só depois do `signUp` (M-1) | Auth + front | 1–2 h |
| 7 | B-1, B-2, B-3 | migration nova | 1 h |
| 8 | Depois da rodada: trocar a senha ou desativar as 3 contas `*.itc@dsagende.com.br` | `scripts/seed-icara-demo.sh` / painel | 2 min |

> O passo 3 (confirmar e-mail) muda o auto-cadastro: o aluno passa a confirmar o e-mail antes de entrar. O fluxo já trata isso (`self_signup` aceita o *nonce* sem sessão por 30 min).

## 6. Contas de demonstração criadas

Seed: `supabase/seeds/icara_contas_demo.sql`, rodado por `scripts/seed-icara-demo.sh` (a senha fica em `.env.seed`, fora do git). Login testado pela API para os três perfis:

| E-mail | Perfil | Verificado |
|---|---|---|
| admin.itc@dsagende.com.br | owner (admin do box) | login ok · `is_owner` · painel admin (12 pessoas) |
| coach.itc@dsagende.com.br | coach (avisos vão para aprovação) | login ok · `is_staff` · sem acesso ao painel admin |
| aluno.itc@dsagende.com.br | aluno · TOTAL Livre Mensal · anamnese + consentimento · mensalidade paga | login ok · `plan_status = ativo`, `can_book = true` · 37 aulas na agenda |

As três foram criadas com `is_test = false` (assim não aparecem no login de teste) e sem troca de senha obrigatória.
