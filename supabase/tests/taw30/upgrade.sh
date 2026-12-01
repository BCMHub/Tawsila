#!/usr/bin/env bash
# TAW-30 plan section 3 "Clean rebuild and upgrade path" (P-F22, P-F34).
#   upgrade.sh --schema-only            T2 checkpoint: PASS upgrade schema
#   upgrade.sh                          T3 checkpoint and later: PASS upgrade
#   upgrade.sh --abort-case ride|series PASS upgrade abort ride|series
# Each resets to 20261120090200, commits upgrade-fixture.psql, and resets again
# on every exit path. Exit 1 on a failed check; 2 on a harness problem.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
here="$root/supabase/tests/taw30"
base_version=20261120090200
container=supabase_db_tawsila
owner_sql=(docker exec -i "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -X -q)
mode=full abort_case=
case "${1:-}" in
  '') ;;
  --schema-only) [[ $# -eq 1 ]] || exit 2; mode=schema ;;
  --abort-case) [[ $# -eq 2 && ( $2 == ride || $2 == series ) ]] || { echo 'usage: upgrade.sh [--schema-only | --abort-case ride|series]' >&2; exit 2; }
    abort_case=$2 ;;
  *) echo 'usage: upgrade.sh [--schema-only | --abort-case ride|series]' >&2; exit 2 ;;
esac
cd "$root"
work=$(mktemp -d "${TMPDIR:-/tmp}/taw30-upgrade.XXXXXX")
on_exit() {
  local rc=$?
  rm -rf "$work"
  supabase db reset >/dev/null 2>&1 || { echo 'upgrade: final supabase db reset failed' >&2; [[ $rc -eq 0 ]] && rc=2; }
  exit "$rc"
}
trap on_exit EXIT
fail() { echo "FAIL upgrade: $*" >&2; exit 1; }

supabase db reset --version "$base_version" >/dev/null 2>&1 || { echo 'upgrade: reset to base version failed' >&2; exit 2; }
bash "$here/quiesce.sh" || { echo 'upgrade: Q not established' >&2; exit 2; }
"${owner_sql[@]}" -f - < "$here/upgrade-fixture.psql" >/dev/null || { echo 'upgrade: fixture failed' >&2; exit 2; }

if [[ -z $abort_case ]]; then
  supabase migration up --local >"$work/migrate.log" 2>&1 || { sed -n '1,40p' "$work/migrate.log" >&2; fail 'supabase migration up failed'; }
  if ! "${owner_sql[@]}" -v mode="$mode" -f - < "$here/upgrade-check.psql" >"$work/check.log" 2>&1; then
    cat "$work/check.log" >&2
    fail "upgrade-check ($mode)"
  fi
  if [[ $mode == schema ]]; then echo 'PASS upgrade schema'; else echo 'PASS upgrade'; fi
  exit 0
fi

# Abort case (P-F34): one future cancellation time, then <ts1> must refuse.
"${owner_sql[@]}" -f - < "$here/upgrade-abort-$abort_case.psql" >/dev/null || { echo 'upgrade: abort fixture failed' >&2; exit 2; }
counts=$("${owner_sql[@]}" -A -t -F ' ' -c "select
  (select count(*) from public.rides where cancelled_at > now()),
  (select count(*) from public.ride_series where cancelled_at > now())")
case "$abort_case:$counts" in
  'ride:1 0'|'series:0 1') ;;
  *) echo "upgrade: abort pre-check found [$counts] future rows (rides, series)" >&2; exit 2 ;;
esac
shopt -s nullglob
ts1_files=("$root"/supabase/migrations/*_taw30_requests.sql)
shopt -u nullglob
if ((${#ts1_files[@]} == 0)); then echo 'MISSING migration <ts1>'; exit 1; fi
((${#ts1_files[@]} == 1)) || { echo 'upgrade: more than one *_taw30_requests.sql' >&2; exit 2; }
before=$("${owner_sql[@]}" -A -t -c "select string_agg(conname || '=' || pg_get_constraintdef(oid), ';' order by conname)
  from pg_constraint where conrelid = 'public.pilot_events'::regclass and contype = 'c'")
if docker exec -i "$container" psql -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=terse -1 -f - \
    < "${ts1_files[0]}" >"$work/abort.out" 2>"$work/abort.err"; then
  fail 'the migration applied despite a future cancelled_at'
fi
if [[ $(wc -l < "$work/abort.err" | tr -d ' ') != 1 ]] \
   || ! grep -Eqx 'psql:<stdin>:[0-9]+: ERROR:  future_cancelled_at_present' "$work/abort.err"; then
  sed -n '1,20p' "$work/abort.err" >&2
  fail 'the migration did not stop with exactly future_cancelled_at_present'
fi
after=$("${owner_sql[@]}" -A -t -c "select concat_ws(' ',
  to_regclass('public.seat_requests') is null,
  not exists (select from pg_proc where proname = 'taw30_no_future_cancel'),
  (select count(*) from pg_constraint where conrelid = 'public.pilot_events'::regclass
     and conname in ('pilot_events_event_type_check', 'pilot_events_check')))")
checks=$("${owner_sql[@]}" -A -t -c "select string_agg(conname || '=' || pg_get_constraintdef(oid), ';' order by conname)
  from pg_constraint where conrelid = 'public.pilot_events'::regclass and contype = 'c'")
[[ $after == 't t 2' && $checks == "$before" ]] || fail "the migration left changes behind [$after]"
echo "PASS upgrade abort $abort_case"
