#!/usr/bin/env bash
# Cria/atualiza as 3 contas de demonstração do Içara Training Club no projeto Supabase linkado.
# A senha fica em .env.seed (fora do git). Na 1ª execução, se o arquivo não existir,
# o script gera uma senha forte e grava lá.
#
#   ./scripts/seed-icara-demo.sh            # usa o projeto de supabase/.temp/linked-project.json
#   SUPABASE_REF=xxxx ./scripts/seed-icara-demo.sh
set -euo pipefail
cd "$(dirname "$0")/.."

SEED_ENV=.env.seed
if [[ ! -f $SEED_ENV ]]; then
  pass="Itc-Demo-$(openssl rand -base64 18 | tr -dc 'A-HJ-NP-Za-km-z2-9' | head -c 10)"
  umask 077
  printf '# Senha das contas de demonstração do Içara (scripts/seed-icara-demo.sh). NÃO commitar.\nDEMO_PASSWORD=%s\n' "$pass" > "$SEED_ENV"
  echo "Senha nova gerada em $SEED_ENV"
fi
# shellcheck disable=SC1090
source "$SEED_ENV"
[[ -n ${DEMO_PASSWORD:-} ]] || { echo "DEMO_PASSWORD vazio em $SEED_ENV" >&2; exit 1; }
[[ $DEMO_PASSWORD != *"'"* ]] || { echo "A senha não pode conter aspas simples" >&2; exit 1; }

REF=${SUPABASE_REF:-$(sed -n 's/.*"ref":"\([^"]*\)".*/\1/p' supabase/.temp/linked-project.json)}
tmp=$(mktemp -t seed-icara.XXXXXX.sql)
trap 'rm -f "$tmp"' EXIT
sed "s/{{DEMO_PASSWORD}}/${DEMO_PASSWORD//\//\\/}/" supabase/seeds/icara_contas_demo.sql > "$tmp"

supabase db query --remote="$REF" -f "$tmp" "$@"
