#!/usr/bin/env bash
# TAW-30 spec 13 "Mutation evidence" and plan section 3 (P-F31): one rolled-back
# mutation per forbidden cell of expected-privileges.csv plus every row of
# structural-mutations.csv, each run against every test file that declares its
# ids. Run by run-db-suite.sh taw30-mutation (one Q for the whole suite, F118).
#   1. gen-privileges.sh --check (static routing) must pass, else exit 2.
#   2. Baseline: every taw30_*.test.sql runs once unmutated and must be complete
#      and all ok (TAW-29 rule); otherwise exit 1 and no mutation is attempted.
#   3. Per mutation and declared file: one session `begin;` [the file's isolation
#      line] <mutation>; <the file without its begin;>, keeping its rollback.
#      Detected only when the run is complete, has no ERROR, and every expected
#      id that the file produces is `not ok`.
# Prints <detected>/<total>; exit 1 if any mutation is missed.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
here="$root/supabase/tests/taw30"
tests="$root/supabase/tests/database"
container=supabase_db_tawsila
psql=(docker exec -i "$container" psql -X -q -A -t -U postgres -d postgres -v ON_ERROR_STOP=1)
work=$(mktemp -d "${TMPDIR:-/tmp}/taw30-mutations.XXXXXX")
completed=0
trap 'rc=$?; rm -rf "$work"; if [[ $rc -eq 0 && $completed -ne 1 ]]; then rc=1; fi; exit "$rc"' EXIT

bash "$here/gen-privileges.sh" --check >/dev/null || { echo 'mutation: gen-privileges.sh --check failed' >&2; exit 2; }

# Mutation list: name <TAB> sql <TAB> expected ids (|) <TAB> files (;).
python3 - "$here" > "$work/mutations" <<'PY'
import csv
import sys
from pathlib import Path

here = Path(sys.argv[1])
out = []
for row in csv.DictReader((here / 'expected-privileges.csv').open(newline='')):
    if row['allowed'] != 'false':
        continue
    obj, kind, role, privilege = row['object'], row['kind'], row['role'], row['privilege']
    grantee = 'public' if role == 'PUBLIC' else role
    if kind == 'table':
        sql = f'grant {privilege.lower()} on table public.{obj} to {grantee}'
    elif kind == 'column':
        sql = f'grant {privilege.lower()} on table public.{obj} to {grantee}'
    elif kind == 'sequence':
        sql = f'grant {privilege.lower()} on sequence public.{obj} to {grantee}'
    elif kind == 'function':
        sql = f'grant execute on function public.{obj} to {grantee}'
    else:
        raise SystemExit(f'unknown kind {kind}')
    name = f'cell:{obj}:{kind}:{role}:{privilege}'
    out.append((name, sql, row['expected_ids'], row['test_file']))
for row in csv.DictReader((here / 'structural-mutations.csv').open(newline='')):
    out.append(('struct:' + row['name'], row['sql'], row['expected_ids'], row['test_files']))
for name, sql, ids, files in out:
    if any(c in sql for c in '\t\r\n') or not ids or not files:
        raise SystemExit(f'malformed mutation {name}')
    print('\t'.join((name, sql, ids, files)))
PY

# classify <tap> <mode> [expected ids (|)] <plan n>
classify() {
  python3 - "$@" <<'PY'
import re
import sys
from pathlib import Path

path, mode, expected, n, status = sys.argv[1:6]
if status != '0':
    raise SystemExit(f'psql exit {status}')
lines = Path(path).read_text().splitlines()
plans = [int(m.group(1)) for line in lines if (m := re.fullmatch(r'1\.\.(\d+)', line))]
results = {}
numbers = []
for line in lines:
    m = re.fullmatch(r'(not )?ok (\d+) - (\S+)(?: .*)?', line)
    if m:
        if re.search(r'\s+#\s*(TODO|SKIP)\b', line, re.IGNORECASE):
            raise SystemExit(f'forbidden directive: {line}')
        numbers.append(int(m.group(2)))
        if m.group(3) in results:
            raise SystemExit(f'duplicate assertion id: {m.group(3)}')
        results[m.group(3)] = not m.group(1)
if any(re.search(r'Bail out!|(?:ERROR|FATAL|PANIC):', line) for line in lines):
    raise SystemExit('aborted/error session')
if plans != [int(n)] or sorted(numbers) != list(range(1, int(n) + 1)):
    raise SystemExit('incomplete TAP plan/results')
if mode == 'baseline':
    failed = [i for i, ok in results.items() if not ok]
    if failed:
        raise SystemExit('baseline not green: ' + '|'.join(failed[:20]))
else:
    mine = [i for i in expected.split('|') if i in results]
    if not mine:
        raise SystemExit('no expected id is produced by this file')
    if any(results[i] for i in mine):
        raise SystemExit('not every expected id failed: ' + '|'.join(i for i in mine if results[i]))
    # The ids this file produced and failed; the caller requires their union over the
    # mutation's files to cover every expected id.
    print('\n'.join(mine))
PY
}
plan_of() { grep -oE '^select plan\([0-9]+\);$' "$1" | grep -oE '[0-9]+'; }

# 2. Baseline.
baseline_ok=1
for file in "$tests"/taw30_*.test.sql; do
  name=$(basename "$file")
  [[ $(head -n 1 "$file") == 'begin;' ]] || { echo "mutation: $name must start with begin;" >&2; exit 2; }
  if "${psql[@]}" -f - < "$file" > "$work/$name.baseline" 2>&1; then st=0; else st=$?; fi
  if ! classify "$work/$name.baseline" baseline - "$(plan_of "$file")" "$st" 2> "$work/$name.why"; then
    baseline_ok=0
    echo "baseline $name: $(cat "$work/$name.why")" >&2
    grep -m1 'ERROR:' "$work/$name.baseline" >&2 || true
  fi
done
((baseline_ok)) || { echo 'mutation: baseline not clean (TAW-30 objects missing?); no mutation attempted' >&2; exit 1; }
echo 'baseline OK'

# 3. Mutations.
total=0 detected=0 missed=()
while IFS=$'\t' read -r name sql ids files; do
  total=$((total + 1))
  ok=1
  : > "$work/seen"
  IFS=';' read -r -a file_list <<<"$files"
  for f in "${file_list[@]}"; do
    file="$tests/$f"
    session="$work/session.sql"
    {
      printf 'begin;\n'
      if [[ $(sed -n 2p "$file") == 'set transaction isolation level read committed;' ]]; then
        printf 'set transaction isolation level read committed;\n'
        printf '%s;\n' "$sql"
        tail -n +3 "$file"
      else
        printf '%s;\n' "$sql"
        tail -n +2 "$file"
      fi
    } > "$session"
    if "${psql[@]}" -f - < "$session" > "$work/run.tap" 2>&1; then st=0; else st=$?; fi
    if ! classify "$work/run.tap" mutation "$ids" "$(plan_of "$file")" "$st" >> "$work/seen" 2> "$work/run.why"; then
      ok=0
      echo "MISSED $name in $f: $(cat "$work/run.why")" >&2
    fi
  done
  # Every expected id must have been produced (and failed) by one of the files.
  IFS='|' read -r -a want_ids <<<"$ids"
  for want in "${want_ids[@]}"; do
    grep -qxF -e "$want" "$work/seen" || { ok=0; echo "MISSED $name: expected id $want never ran" >&2; }
  done
  if ((ok)); then detected=$((detected + 1)); echo "detected $name"; else missed+=("$name"); fi
done < "$work/mutations"
echo "$detected/$total"
((${#missed[@]} == 0)) || { printf 'undetected mutation: %s\n' "${missed[@]}" >&2; exit 1; }
completed=1
