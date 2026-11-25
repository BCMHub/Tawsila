#!/usr/bin/env bash
# TAW-30 spec 13 "Concurrency mutations" (F48, F55, F93, F96, F99, F108, F116)
# and plan section 3 "Script lifecycle". For each mutation:
#   reset -> Q -> baseline scenario(s) in prepared mode (must PASS)
#   reset -> apply the committed mutation -> Q -> the same scenario(s) in prepared
#   mode (must fail with the named symptom) -> reset (trap on every exit path).
# A baseline failure exits 2 before any mutation is counted; a mutation whose
# scenario passes, or fails with another symptom, is undetected (exit 1); any
# fixture, connection or setup failure is a harness error (exit 2).
# Function-body mutations edit one marked region of the live definition
# (pg_get_functiondef); the T3 bodies carry the markers `-- taw30:mutation:<region>:start`
# and `:end` (rulings.md T3 constraints). A missing marker is a harness error.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
here="$root/supabase/tests/taw30"
container=supabase_db_tawsila
db=(docker exec -i "$container" psql -X -q -A -t -U postgres -d postgres -v ON_ERROR_STOP=1)
work=$(mktemp -d "${TMPDIR:-/tmp}/taw30-conc-mutations.XXXXXX")
cd "$root"
on_exit() {
  local rc=$?
  rm -rf "$work"
  supabase db reset >/dev/null 2>&1 || { echo 'concurrency-mutations: final reset failed' >&2; [[ $rc -eq 0 ]] && rc=2; }
  exit "$rc"
}
trap on_exit EXIT
harness() { echo "HARNESS concurrency-mutations: $*" >&2; exit 2; }

fresh() {
  supabase db reset >/dev/null 2>&1 || harness 'reset failed'
  if [[ -n ${1:-} ]]; then
    printf '%s\n' "$1" | "${db[@]}" -f - >"$work/apply.log" 2>&1 || { cat "$work/apply.log" >&2; harness 'mutation did not apply'; }
  fi
  bash "$here/quiesce.sh" >/dev/null || harness 'Q not established'
}

# edit FUNCTION REGION PATTERN REPLACEMENT: SQL that rewrites one marked region.
edit() {
  local pat=${3//\'/\'\'} rep=${4//\'/\'\'}
  cat <<SQL
do \$m\$
declare d text; r text; s int; e int;
begin
  d := pg_get_functiondef('$1'::regprocedure);
  -- Exactly one ordered, nonempty region; only that region is rewritten.
  if regexp_count(d, '-- taw30:mutation:$2:start') <> 1 or regexp_count(d, '-- taw30:mutation:$2:end') <> 1 then
    raise exception 'mutation marker $2 missing or repeated in $1';
  end if;
  s := strpos(d, '-- taw30:mutation:$2:start'); e := strpos(d, '-- taw30:mutation:$2:end');
  if e <= s + length('-- taw30:mutation:$2:start') then raise exception 'mutation region $2 of $1 is empty or out of order'; end if;
  r := substr(d, s, e - s);
  if r !~* '$pat' then raise exception 'mutation pattern absent in region $2 of $1'; end if;
  execute left(d, s - 1) || regexp_replace(r, '$pat', '$rep', 'gi') || substr(d, e);
end
\$m\$;
SQL
}
job='public.extend_weekday_series()'
send='public.request_seat(uuid,uuid,integer,text,text)'
decide='public.decide_request(uuid,text)'
withdraw='public.withdraw_request(uuid)'
seat='public.cancel_my_seat(uuid,text)'

# name, scenarios (space-separated), symptom regexes (one per scenario, ';'-separated), SQL
M_NAMES=() M_SCENARIOS=() M_SYMPTOMS=() M_SQL=()
add() { M_NAMES+=("$1"); M_SCENARIOS+=("$2"); M_SYMPTOMS+=("$3"); M_SQL+=("$4"); }
# The old job (spec 13): TAW-29's committed body, which locks each series owner's
# accounts row for update, per series, inside the series loop.
taw29_job() {
  awk 'f || /^create function public\.extend_weekday_series\(\) returns int$/ { f = 1; print } f && /^\$\$;$/ { exit }' \
    "$root/supabase/migrations/20261120090100_taw29_ride_functions.sql" | sed '1s/^create function/create or replace function/'
}
old_job=$(taw29_job)
[[ $old_job == *'for update;'* && $old_job == *'$$;' ]] || harness 'TAW-29 job body not found in its migration'
add job-accounts-for-update 11 '^SYMPTOM:11a-job-waits-on-blocker$' "$old_job"
add share-code-no-reservation 11 '^SYMPTOM:wait:p$' \
  "$(edit 'public.taw29_new_share_code()' share-code-reservation 'pg_try_advisory_xact_lock\(' 'true or pg_try_advisory_xact_lock(')"
add job-level2-wait 23 '^SYMPTOM:23-catalogue-wait$|deadlock detected' \
  "$(edit "$job" job-level2 'skip locked' '')"
add job-series-wait '11 23' '^SYMPTOM:11e-job-waits-on-series$;^SYMPTOM:23-job-waits-on-series$' \
  "$(edit "$job" job-series 'skip locked' '')"
add send-level2-wait 26 '^SYMPTOM:wait:(c|own)$|deadlock detected' \
  "$(edit "$send" level2 'nowait' '')"
add guard-wait-clients 28 '^SYMPTOM:wait:w$|deadlock detected' \
  "$(edit "$send" guard 'nowait' '')$(edit "$withdraw" guard 'nowait' '')$(edit "$decide" guard 'nowait' '')$(edit "$seat" guard 'nowait' '')"
add guard-wait-job 28 '^SYMPTOM:wait:job$|deadlock detected' \
  "$(edit "$job" guard 'nowait' '')"
add second-account-wait 29 '^SYMPTOM:wait:w$|deadlock detected' \
  "$(edit "$send" second-account 'nowait' '')$(edit "$decide" second-account 'nowait' '')"
add job-later-accounts-wait 29 '^SYMPTOM:wait:job$|deadlock detected' \
  "$(edit "$job" job-accounts 'skip locked' '')"
add old-pending-predicate 14 '^SYMPTOM:14-too-many-pending$' \
  "$(edit "$send" accepted-at-v-now "'cancelled'" "'accepted'")"
add expired-user-rider '25 27' '^SYMPTOM:25-(cancel-waits-on-account|deadlock)$;^SYMPTOM:27-sweep-waits-on-account$' \
  "create or replace function public.taw30c_mutation_expired_user() returns trigger language plpgsql as \$t\$
     begin new.user_id := (select rider_id from public.seat_requests where id = new.request_id); return new; end \$t\$;
   create trigger taw30c_mutation_expired_user before insert on public.pilot_events for each row
     when (new.event_type = 'request_expired') execute function public.taw30c_mutation_expired_user();
   do \$d\$ declare c name; begin
     select conname into strict c from pg_constraint where conrelid = 'public.pilot_events'::regclass
       and contype = 'c' and cardinality(conkey) > 1;
     execute format('alter table public.pilot_events drop constraint %I', c); end \$d\$;"

run_scenario() { # scenario -> exit status; output in $work/out
  local st
  if bash "$here/concurrency.sh" --scenario "$1" --no-reset >"$work/out" 2>&1; then st=0; else st=$?; fi
  return "$st"
}

detected=0 total=0 missed=()
for m in "${!M_NAMES[@]}"; do
  name=${M_NAMES[$m]} scenarios=${M_SCENARIOS[$m]} symptoms=${M_SYMPTOMS[$m]} sql=${M_SQL[$m]}
  # Baselines.
  for n in $scenarios; do
    fresh ''
    if ! run_scenario "$n"; then
      cat "$work/out" >&2
      harness "baseline scenario $n failed before mutation $name"
    fi
  done
  total=$((total + 1))
  ok=1 i=0
  IFS=';' read -r -a patterns <<<"$symptoms"
  for n in $scenarios; do
    fresh "$sql"
    if run_scenario "$n"; then st=0; else st=$?; fi
    case $st in
      0) ok=0; echo "MISSED $name: scenario $n passed under the mutation" >&2 ;;
      1) if ! grep -Eq "${patterns[$i]}" "$work/out"; then
           ok=0; echo "MISSED $name: scenario $n failed without the named symptom [${patterns[$i]}]" >&2
           sed 's/^/    /' "$work/out" | tail -n 20 >&2
         fi ;;
      *) cat "$work/out" >&2; harness "scenario $n under $name: harness error ($st)" ;;
    esac
    i=$((i + 1))
  done
  if ((ok)); then detected=$((detected + 1)); echo "detected $name"; else missed+=("$name"); fi
done
echo "$detected/$total"
((${#missed[@]} == 0)) || { printf 'undetected concurrency mutation: %s\n' "${missed[@]}" >&2; exit 1; }
echo 'PASS concurrency mutations'
