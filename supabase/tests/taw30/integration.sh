#!/usr/bin/env bash
# TAW-30 plan section 3 "Integration" (P-F24, P-F27): run the app integration
# suites against a freshly reset LOCAL stack, injecting the local values without
# printing them or writing them to a file.
#   integration.sh [jest args]
# Exit 3 (BLOCKED, Jest never started) when the stack, its values or the
# fixtures are not available. Otherwise exec npm run test:integration.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
container=supabase_db_tawsila
owner_sql=(docker exec -i "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -X -q)
node_env=/Users/sherifehab/Developer/Tawsila/.clh/evidence/TAW-3/node24.env
blocked() { echo "BLOCKED: $*" >&2; exit 3; }

# (1) Nothing inherited survives.
unset SUPABASE_URL SUPABASE_ANON_KEY SUPABASE_SERVICE_ROLE_KEY
cd "$root"

# (2) Local stack status, read in this process only.
if ! S="$(supabase status -o env 2>/dev/null)"; then blocked 'local stack status'; fi

# (3) Each name exactly once with a nonempty value (quotes stripped).
value_of() {
  local name=$1 lines
  lines=$(printf '%s\n' "$S" | grep -E "^${name}=" || true)
  [[ -n $lines && $(printf '%s\n' "$lines" | wc -l | tr -d ' ') == 1 ]] || blocked "$name missing"
  lines=${lines#*=}; lines=${lines#\"}; lines=${lines%\"}
  [[ -n $lines ]] || blocked "$name missing"
  printf '%s' "$lines"
}
api_url=$(value_of API_URL) || exit 3
anon_key=$(value_of ANON_KEY) || exit 3
service_key=$(value_of SERVICE_ROLE_KEY) || exit 3
unset S

# (4) Loopback host only.
host=${api_url#*://}; host=${host%%/*}; host=${host%:*}
[[ $host == 127.0.0.1 || $host == localhost ]] || blocked 'API_URL is not a local host'

# (5) Fresh local data with the documented hands-on fixtures.
supabase db reset >/dev/null 2>&1 || blocked 'supabase db reset'
"${owner_sql[@]}" -v load_taw4_fixtures=1 -f - < "$root/supabase/tests/seed/taw4-dev-fixtures.sql" >/dev/null 2>&1 \
  || blocked 'integration fixtures'
# shellcheck disable=SC1090
( . "$node_env" && node "$root/supabase/seed/catalogue/load-catalogue.mjs" --include-unverified ) \
  | "${owner_sql[@]}" -f - >/dev/null 2>&1 || blocked 'integration fixtures'

# (6) Prerequisites read by rides.integration.test.tsx with .single().
counts=$("${owner_sql[@]}" -A -t -F ' ' <<'SQL'
select
  (select count(*) from public.communities where active),
  (select count(*) from public.legal_documents where kind = 'terms' and is_current),
  (select count(*) from public.legal_documents where kind = 'privacy' and is_current),
  (select count(*) from public.routes where active),
  (select count(*) from public.car_types where active),
  (select count(*) from public.car_brands where active),
  (select count(*) from public.car_brands b where b.active
     and not exists (select 1 from public.car_models m where m.brand_id = b.id and m.active));
SQL
) || blocked 'integration fixtures'
read -r communities terms privacy routes types brands bare_brands <<<"$counts"
((communities >= 1)) || blocked 'integration fixtures communities'
((terms >= 1)) || blocked 'integration fixtures terms'
((privacy >= 1)) || blocked 'integration fixtures privacy'
((routes >= 1)) || blocked 'integration fixtures routes'
((types >= 1)) || blocked 'integration fixtures car_types'
((brands >= 1)) || blocked 'integration fixtures car_brands'
((bare_brands == 0)) || blocked 'integration fixtures car_models'

# (7) Export and run Jest from apps/mobile with Node 24.
export SUPABASE_URL=$api_url SUPABASE_ANON_KEY=$anon_key SUPABASE_SERVICE_ROLE_KEY=$service_key
unset api_url anon_key service_key
cd "$root/apps/mobile"
# shellcheck disable=SC1090
. "$node_env"
exec npm run test:integration -- "$@"
