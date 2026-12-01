#!/usr/bin/env bash
# TAW-30 spec 8.2 Q (F111, F114, F116) and plan section 3: establish the
# quiesced local stack on the current database, keeping its data.
#   1. D1: the Google client variable must reach a child process (else exit 2).
#   2. Required jobs: taw29-extend-weekday-series always; taw30-expire-seat-requests
#      once <ts2>_taw30_request_functions is applied (before that it must be absent).
#   3. Record each job's jobid, command, username and database; commit it inactive.
#   4. supabase stop, then supabase start (data kept; output never printed).
#   5. Each job unchanged and inactive, and no backend running its command.
# Exit 0 prints "Q established"; every failed check exits 2. Prints no secret.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
container=supabase_db_tawsila
psql=(docker exec -i "$container" psql -X -q -A -t -U postgres -d postgres -v ON_ERROR_STOP=1)
fail() { echo "quiesce: $*" >&2; exit 2; }

# 1. D1 (plan section 2): a child process must see the variable exported and nonempty.
if sh -c 'test -n "${SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID:-}"'; then
  echo 'D1 present'
else
  echo 'D1 absent'
  fail 'SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID is not exported; nothing stopped'
fi

# 2. Which TAW-30 function migration exists and whether it is applied.
shopt -s nullglob
ts2_files=("$root"/supabase/migrations/*_taw30_request_functions.sql)
shopt -u nullglob
((${#ts2_files[@]} <= 1)) || fail 'more than one *_taw30_request_functions.sql migration'
ts2_applied=0
if ((${#ts2_files[@]} == 1)); then
  ts2=$(basename "${ts2_files[0]}"); ts2=${ts2%%_*}
  [[ $ts2 =~ ^[0-9]+$ ]] || fail "unexpected migration name ${ts2_files[0]}"
  applied=$("${psql[@]}" -c "select count(*) from supabase_migrations.schema_migrations where version = '$ts2'") \
    || fail 'cannot read supabase_migrations.schema_migrations'
  [[ $applied == 1 ]] && ts2_applied=1
fi
jobs=(taw29-extend-weekday-series)
if ((ts2_applied)); then
  jobs+=(taw30-expire-seat-requests)
else
  present=$("${psql[@]}" -c "select count(*) from cron.job where jobname = 'taw30-expire-seat-requests'") \
    || fail 'cannot read cron.job'
  [[ $present == 0 ]] || fail 'taw30-expire-seat-requests exists before its migration is applied'
fi

# 3. Record identity, then commit every required job inactive.
identity() {
  "${psql[@]}" -F $'\t' -c "select jobid, command, username, database from cron.job where jobname = '$1'"
}
recorded=()
for job in "${jobs[@]}"; do
  rows=$(identity "$job") || fail "cannot read cron.job for $job"
  [[ -n $rows && $(printf '%s\n' "$rows" | wc -l | tr -d ' ') == 1 ]] || fail "expected exactly one cron.job row named $job"
  recorded+=("$rows")
  jobid=${rows%%$'\t'*}
  "${psql[@]}" -c "select cron.alter_job($jobid, active => false)" >/dev/null || fail "cannot deactivate $job"
done

# 4. Restart the stack with its data. The CLI output may contain local keys.
cd "$root"
supabase stop >/dev/null 2>&1 || fail 'supabase stop failed'
supabase start >/dev/null 2>&1 || fail 'supabase start failed'
for _ in $(seq 1 60); do
  "${psql[@]}" -c 'select 1' >/dev/null 2>&1 && break
  sleep 1
done
"${psql[@]}" -c 'select 1' >/dev/null 2>&1 || fail 'database not reachable after restart'

# 5. Each job unchanged and inactive; no backend running its command.
for i in "${!jobs[@]}"; do
  job=${jobs[$i]}
  rows=$(identity "$job") || fail "cannot re-read cron.job for $job"
  [[ $rows == "${recorded[$i]}" ]] || fail "$job changed across the restart"
  active=$("${psql[@]}" -c "select active from cron.job where jobname = '$job'")
  [[ $active == f ]] || fail "$job is active after the restart"
  case $job in
    taw29-extend-weekday-series) needle=extend_weekday_series ;;
    taw30-expire-seat-requests) needle=expire_seat_requests ;;
  esac
  running=$("${psql[@]}" -c "select count(*) from pg_stat_activity
    where pid <> pg_backend_pid() and query ilike '%$needle%' and state <> 'idle'")
  [[ $running == 0 ]] || fail "a backend is running $needle"
done
echo "Q established (${jobs[*]})"
