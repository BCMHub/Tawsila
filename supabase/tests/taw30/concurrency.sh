#!/usr/bin/env bash
# TAW-30 spec 8.2 scenarios 1-31 and plan section 3 "Script lifecycle" (P-F5).
#   concurrency.sh                         standalone: reset, Q, all 31 scenarios
#   concurrency.sh --scenario N            standalone: reset, Q, scenario N
#   concurrency.sh --scenario N --no-reset prepared: scenario N on the database as
#                                          the caller left it (Q established by the
#                                          caller); never resets
# Standalone mode installs a reset trap on every exit path. Exit 0 prints
# PASS <n> scenarios; 1 names the failing scenario and assertion; 2 is a harness
# error (Q, setup). Before scenario 1 the TAW-30 objects must exist, else exit 1
# with "TAW-30 objects missing" (as TAW-29's script checks its objects).
# Scenario 31 and the F107 case of 14 install the advisory-lock body of
# taw30_test_pause() and restore the empty body with create or replace (trap).
set -euo pipefail
root=$(git rev-parse --show-toplevel)
here="$root/supabase/tests/taw30"
scenario='' reset=1
while (($#)); do
  case $1 in
    --scenario) [[ ${2:-} =~ ^([1-9]|[12][0-9]|3[01])$ ]] || { echo 'usage: concurrency.sh [--scenario 1-31 [--no-reset]]' >&2; exit 2; }
      scenario=$2; shift 2 ;;
    --no-reset) reset=0; shift ;;
    *) echo 'usage: concurrency.sh [--scenario 1-31 [--no-reset]]' >&2; exit 2 ;;
  esac
done
[[ $reset == 1 || -n $scenario ]] || { echo '--no-reset needs --scenario' >&2; exit 2; }

tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/taw30-concurrency.XXXXXX")
# shellcheck source=concurrency-lib.sh
. "$here/concurrency-lib.sh"
PAUSE_INSTALLED=0
restore_pause() {
  if ((PAUSE_INSTALLED)); then
    q "create or replace function public.taw30_test_pause() returns void language plpgsql
         security definer set search_path = '' as \$\$ begin end \$\$;" >/dev/null 2>&1 || true
    PAUSE_INSTALLED=0
  fi
}
on_exit() {
  local rc=$?
  sess_close_all 2>/dev/null || true
  restore_pause
  q "drop trigger if exists taw30c_barrier on public.cancellations; drop function if exists taw30_conc.barrier_trigger();" >/dev/null 2>&1 || true
  rm -rf "$tmp_dir"
  if ((reset)); then
    (cd "$root" && supabase db reset >/dev/null 2>&1) || { echo 'concurrency: final reset failed' >&2; [[ $rc -eq 0 ]] && rc=2; }
  fi
  exit "$rc"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if ((reset)); then
  (cd "$root" && supabase db reset >/dev/null 2>&1) || { echo 'concurrency: reset failed' >&2; exit 2; }
  bash "$here/quiesce.sh" || { echo 'concurrency: Q not established' >&2; exit 2; }
fi

objects=$(q "select to_regclass('public.seat_requests') is not null and to_regclass('public.seat_holds') is not null
  and to_regclass('public.cancellations') is not null
  and to_regprocedure('public.request_seat(uuid,uuid,integer,text,text)') is not null
  and to_regprocedure('public.decide_request(uuid,text)') is not null
  and to_regprocedure('public.withdraw_request(uuid)') is not null
  and to_regprocedure('public.cancel_my_seat(uuid,text)') is not null
  and to_regprocedure('public.cancel_my_ride(uuid,text,uuid[],text)') is not null
  and to_regprocedure('public.expire_seat_requests()') is not null
  and to_regprocedure('public.taw30_test_pause()') is not null
  and to_regprocedure('public.get_my_ride_status(uuid)') is not null") || { echo 'concurrency: cannot query the local database' >&2; exit 2; }
[[ $objects == t ]] || { echo 'FAIL TAW-30 objects missing'; exit 1; }
install_helpers || { echo 'concurrency: helper install failed' >&2; exit 2; }

# Test-only hooks (disposable database).
install_pause() {
  q "create or replace function public.taw30_test_pause() returns void language plpgsql
       security definer set search_path = '' as \$\$ begin perform pg_advisory_xact_lock(hashtext('taw30-test-pause')); end \$\$;" >/dev/null
  PAUSE_INSTALLED=1
}
# A barrier inside cancel_my_ride: its first cancellations insert waits for key
# taw30c-barrier while a controller session holds it (after the function's locks).
install_barrier() {
  q "create or replace function taw30_conc.barrier_trigger() returns trigger language plpgsql as \$\$
       begin perform pg_advisory_xact_lock(hashtext('taw30c-barrier')); return new; end \$\$;
     drop trigger if exists taw30c_barrier on public.cancellations;
     create trigger taw30c_barrier before insert on public.cancellations for each row
       execute function taw30_conc.barrier_trigger();" >/dev/null
}
remove_barrier() { q "drop trigger if exists taw30c_barrier on public.cancellations" >/dev/null; }

# shellcheck source=concurrency-scenarios-1.sh
. "$here/concurrency-scenarios-1.sh"
# shellcheck source=concurrency-scenarios-2.sh
. "$here/concurrency-scenarios-2.sh"
# shellcheck source=concurrency-scenarios-3.sh
. "$here/concurrency-scenarios-3.sh"

passed=0 failures=()
run_one() {
  local n=$1 rc
  echo "scenario $n: $(scenario_title "$n")"
  # The scenario runs in a subshell with set -e; its sessions, hooks and the
  # run's fixtures are cleaned up on the subshell's exit.
  set +e
  (
    trap 'sess_close_all 2>/dev/null; restore_pause; remove_barrier 2>/dev/null; cleanup_run '"$n"' 2>/dev/null' EXIT
    set -e
    "scenario_$n"
  )
  rc=$?
  set -e
  if ((rc == 0)); then
    passed=$((passed + 1)); echo "ok $n - $(scenario_title "$n")"
  elif ((rc == 2)); then
    echo "harness error in scenario $n" >&2; exit 2
  else
    failures+=("$n"); echo "not ok $n - $(scenario_title "$n")" >&2
  fi
}

if [[ -n $scenario ]]; then
  run_one "$scenario"
  total=1
else
  for n in $(seq 1 31); do run_one "$n"; done
  total=31
fi
if ((${#failures[@]})); then
  echo "FAIL $passed/$total scenarios; failing: ${failures[*]}" >&2
  exit 1
fi
echo "PASS $total scenarios"
