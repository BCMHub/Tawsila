#!/usr/bin/env bash
# TAW-30 plan section 3: the only way the database suites are run.
#   run-db-suite.sh <pgtap|pgtap-schema|pgtap-red|taw30-mutation|taw29-concurrency|taw29-mutation|first-signin>
# Resets the local database, establishes Q (quiesce.sh; a failure exits 2 before
# the suite), runs the suite, and resets again on every exit path.
# The two checkpoint suites run each file with the per-file command of plan
# section 3 and classify the logs with tap-select.sh against expected-red.tsv,
# whose sha256 must equal the record in $EV/expected-red.sha256 (else exit 2).
set -euo pipefail
root=$(git rev-parse --show-toplevel)
here="$root/supabase/tests/taw30"
EV=${TAW30_EV:-/Users/sherifehab/Developer/Tawsila/.clh/evidence/TAW-30}
container=supabase_db_tawsila
suite=${1:-}
case $suite in
  pgtap|pgtap-schema|pgtap-red|taw30-mutation|taw29-concurrency|taw29-mutation|first-signin) ;;
  *) echo 'usage: run-db-suite.sh <pgtap|pgtap-schema|pgtap-red|taw30-mutation|taw29-concurrency|taw29-mutation|first-signin>' >&2; exit 2 ;;
esac
cd "$root"

reset_db() { supabase db reset >/dev/null 2>&1; }
on_exit() {
  local rc=$?
  if ! reset_db; then echo 'run-db-suite: final supabase db reset failed' >&2; [[ $rc -eq 0 ]] && rc=2; fi
  exit "$rc"
}
trap on_exit EXIT

# Checkpoint suites: the expectation file must be the recorded one.
if [[ $suite == pgtap-red || $suite == pgtap-schema ]]; then
  [[ -f $EV/expected-red.sha256 ]] || { echo "missing $EV/expected-red.sha256" >&2; exit 2; }
  actual=$(shasum -a 256 "$here/expected-red.tsv" | cut -d' ' -f1)
  recorded=$(cut -d' ' -f1 < "$EV/expected-red.sha256")
  [[ $actual == "$recorded" ]] || { echo 'expected-red.tsv differs from its recorded sha256' >&2; exit 2; }
fi

reset_db || { echo 'run-db-suite: supabase db reset failed' >&2; exit 2; }
if ! bash "$here/quiesce.sh"; then
  echo 'run-db-suite: Q not established; suite not run' >&2
  exit 2
fi

per_file() {
  # Plan section 3, per-file checkpoint command; status captured without pipefail.
  local stage=$1 logs file name st
  logs=$(mktemp -d "${TMPDIR:-/tmp}/taw30-$stage.XXXXXX")
  for file in "$root"/supabase/tests/database/*.sql; do
    name=$(basename "$file")
    if docker exec -i "$container" psql -X -q -A -t -U postgres -d postgres -v ON_ERROR_STOP=1 -f - \
        < "$file" > "$logs/$name.log" 2>&1; then st=0; else st=$?; fi
    printf '%s\n' "$st" > "$logs/$name.status"
  done
  echo "logs: $logs"
  if bash "$here/tap-select.sh" "$stage" "$logs"; then st=0; else st=$?; fi
  return "$st"
}

case $suite in
  pgtap)
    # pgTAP skip/todo calls would let exit 0 rest on unexecuted assertions (P-F14).
    if grep -rEiq '(^|[^a-z0-9_])(skip|todo|todo_start|todo_end)[[:space:]]*\(' "$root/supabase/tests/database/"; then
      st=0
    else
      st=$?
    fi
    case $st in
      1) ;;
      0) echo 'run-db-suite: pgTAP skip/todo call found' >&2; exit 2 ;;
      *) echo 'run-db-suite: skip/todo scan failed' >&2; exit 2 ;;
    esac
    supabase test db
    ;;
  pgtap-red) per_file red ;;
  pgtap-schema) per_file schema ;;
  taw30-mutation) bash "$here/mutation.sh" ;;
  taw29-concurrency) bash "$root/supabase/tests/taw29/concurrency.sh" ;;
  taw29-mutation) bash "$root/supabase/tests/taw29/mutation.sh" ;;
  first-signin) bash "$root/supabase/tests/concurrency/first-signin.sh" ;;
esac
