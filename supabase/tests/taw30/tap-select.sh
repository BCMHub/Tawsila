#!/usr/bin/env bash
# TAW-30 plan section 3 (P-F14): classify per-file checkpoint logs against the
# recorded expectation file. No database access.
#
#   tap-select.sh <red|schema> <log-dir> [<tsv> [<tests-dir>]]
#   tap-select.sh --self-test
#
# <log-dir> holds <file>.log (stdout and stderr of the per-file command) and
# <file>.status (its exit status) for every file of <tests-dir>.
# Exit 0: every file matches (prints PASS pgtap-<stage>); 1: a mismatch;
# 2: a harness error, a malformed or incomplete expectation file, or bad usage.
set -euo pipefail
root=$(git rev-parse --show-toplevel)

classifier=$(cat <<'PY'
import re
import sys
from pathlib import Path

DIRECTIVE = re.compile(r'\s+#\s*(TODO|SKIP)\b', re.IGNORECASE)
RESULT = re.compile(r'(not )?ok (\d+) - (.*)')
PLAN = re.compile(r'1\.\.(\d+)')
ERROR = re.compile(r'(?:^|:\s)ERROR:\s+(.*)$')
DETAIL_ABORT = re.compile(r'^(relation|function) .+ does not exist$')


class Harness(Exception):
    pass


# Plan section 3: an abort detail names a spec 3 or spec 5 object that does not exist yet.
SPEC_OBJECTS = {
    'seat_requests', 'seat_holds', 'cancellations', 'request_seat', 'decide_request', 'withdraw_request',
    'cancel_my_seat', 'get_my_ride_status', 'get_seat_request', 'list_ride_requests', 'list_my_trips',
    'request_limits', 'can_request', 'expire_seat_requests', 'taw30_test_pause', 'taw30_request_state',
    'taw30_request_view', 'taw30_person_view', 'taw30_ride_projection', 'cancel_my_ride', 'taw30_open_at',
}
ABORT_OBJECT = re.compile(r'^(?:relation|function) "?public\.([a-z_0-9]+)[("]')


def read_tsv(path):
    lines = Path(path).read_text().splitlines()
    if not lines or lines[0] != 'stage\tfile\toutcome\tn\tdetail':
        raise Harness(f'{path}: missing or wrong header')
    rows = {}
    for number, line in enumerate(lines[1:], 2):
        fields = line.split('\t')
        if len(fields) != 5:
            raise Harness(f'{path}:{number}: expected 5 tab-separated fields')
        stage, name, outcome, n, detail = fields
        if stage not in ('red', 'schema') or not name.endswith('.test.sql'):
            raise Harness(f'{path}:{number}: bad stage or file')
        if outcome in ('pass', 'notok'):
            if not re.fullmatch(r'[1-9][0-9]*', n):
                raise Harness(f'{path}:{number}: {outcome} needs the assertion count')
            if outcome == 'pass' and detail != '-':
                raise Harness(f'{path}:{number}: pass detail must be -')
            if outcome == 'notok' and (detail in ('', '-') or ' ' in detail):
                raise Harness(f'{path}:{number}: notok detail must be ids or ALL')
        elif outcome == 'abort':
            if n != '-' or not DETAIL_ABORT.match(detail):
                raise Harness(f'{path}:{number}: abort needs n - and a "... does not exist" detail')
            m = ABORT_OBJECT.match(detail)
            if not m or m.group(1) not in SPEC_OBJECTS:
                raise Harness(f'{path}:{number}: abort detail does not name a spec 3/5 object: {detail}')
        else:
            raise Harness(f'{path}:{number}: unknown outcome {outcome}')
        if (stage, name) in rows:
            raise Harness(f'{path}:{number}: duplicate row')
        rows[(stage, name)] = (outcome, n, detail)
    return rows


def plan_literal(test_file):
    plans = re.findall(r'^select plan\((\d+)\);$', Path(test_file).read_text(), flags=re.M)
    if len(plans) != 1:
        raise Harness(f'{test_file}: needs exactly one select plan(<n>); line')
    return plans[0]




def classify(row, log_text, status):
    """Return ('match'|'mismatch'|'harness error', reason)."""
    outcome, n, detail = row
    lines = log_text.splitlines()
    plans = [int(m.group(1)) for line in lines if (m := PLAN.fullmatch(line))]
    errors = [m.group(1).strip() for line in lines if (m := ERROR.search(line))]
    results = []
    for index, line in enumerate(lines):
        m = RESULT.fullmatch(line)
        if m:
            if DIRECTIVE.search(line):
                return 'mismatch', f'forbidden directive: {line}'
            results.append((index, int(m.group(2)), m.group(3).split(' ')[0], not m.group(1)))
    if not plans and not errors:
        return 'harness error', 'no TAP plan line and no ERROR line'
    fatal = [line for line in lines if re.search(r'Bail out!|\b(?:FATAL|PANIC):', line)]
    if fatal:
        return 'mismatch', f'bailout or fatal diagnostic: {fatal[0]}'

    def complete(expected_n):
        if plans != [expected_n]:
            return f'plan lines {plans}, expected [1..{expected_n}]'
        numbers = [number for _, number, _, _ in results]
        if sorted(numbers) != list(range(1, expected_n + 1)) or len(set(numbers)) != len(numbers):
            return 'missing, extra or repeated result numbers'
        return None

    if outcome in ('pass', 'notok'):
        if status != 0:
            return 'mismatch', f'exit {status}, expected 0'
        if errors:
            return 'mismatch', f'ERROR line: {errors[0]}'
        problem = complete(int(n))
        if problem:
            return 'mismatch', problem
        failed = {ident for _, _, ident, ok in results if not ok}
        if outcome == 'pass':
            return ('match', '') if not failed else ('mismatch', 'not ok: ' + ','.join(sorted(failed)))
        if detail == 'ALL':
            expected = {ident for _, _, ident, _ in results}
            if any(ok for _, _, _, ok in results):
                return 'mismatch', 'expected every assertion not ok'
            return 'match', ''
        expected = set(detail.split(','))
        if failed != expected:
            return 'mismatch', f'not ok {sorted(failed)}, expected {sorted(expected)}'
        return 'match', ''
    # abort
    if status == 0:
        return 'mismatch', 'exit 0, expected an SQL error'
    if not errors:
        return 'mismatch', 'no ERROR line'
    if any(message != detail for message in errors):
        return 'mismatch', f'ERROR {errors}, expected {detail}'
    if any(not ok for _, _, _, ok in results):
        return 'mismatch', 'not ok line before the abort'
    return 'match', ''


def run(stage, log_dir, tsv, tests_dir):
    rows = read_tsv(tsv)
    files = sorted(p.name for p in Path(tests_dir).glob('*.sql'))
    names = {name for (row_stage, name) in rows if row_stage == stage}
    for other_stage in ('red', 'schema'):
        other = {name for (row_stage, name) in rows if row_stage == other_stage}
        if other != set(files):
            raise Harness(f'{other_stage} rows {sorted(other ^ set(files))} differ from the test files')
    for name in files:
        outcome, n, _ = rows[(stage, name)]
        if outcome in ('pass', 'notok') and n != plan_literal(Path(tests_dir) / name):
            raise Harness(f'{name}: {stage} row n {n} differs from its select plan literal')
    verdicts = []
    for name in files:
        log = Path(log_dir) / f'{name}.log'
        status_file = Path(log_dir) / f'{name}.status'
        if not log.exists() or not status_file.exists():
            raise Harness(f'{name}: log or status missing')
        verdict, reason = classify(rows[(stage, name)], log.read_text(), int(status_file.read_text().strip()))
        verdicts.append((name, verdict, reason))
        print(f'{verdict}\t{name}\t{rows[(stage, name)][0]}\t{reason}')
    if any(v == 'harness error' for _, v, _ in verdicts):
        return 2
    if any(v == 'mismatch' for _, v, _ in verdicts):
        return 1
    print(f'PASS pgtap-{stage}')
    return 0


def self_test(work):
    ok = lambda k, d='x': f'ok {k} - {d} description'
    nok = lambda k, d='x': f'not ok {k} - {d} description'
    missing = 'relation "public.seat_requests" does not exist'
    err = f'psql:<stdin>:7: ERROR:  {missing}'
    cases = [
        ('exact notok', ('notok', '3', 'b'), [ '1..3', ok(1, 'a'), nok(2, 'b'), ok(3, 'c')], 0, 'match'),
        ('exact pass', ('pass', '2', '-'), ['1..2', ok(1, 'a'), ok(2, 'b')], 0, 'match'),
        ('exact abort', ('abort', '-', missing), ['1..5', ok(1, 'a'), err, 'LINE 1: insert ...'], 3, 'match'),
        ('extra not ok id', ('notok', '3', 'b'), ['1..3', nok(1, 'a'), nok(2, 'b'), ok(3, 'c')], 0, 'mismatch'),
        ('missing expected not ok id', ('notok', '3', 'a,b'), ['1..3', ok(1, 'a'), nok(2, 'b'), ok(3, 'c')], 0, 'mismatch'),
        ('different ERROR message', ('abort', '-', missing),
         ['1..5', 'psql:<stdin>:7: ERROR:  function public.can_request() does not exist'], 3, 'mismatch'),
        ('unexpected pass', ('notok', '2', 'b'), ['1..2', ok(1, 'a'), ok(2, 'b')], 0, 'mismatch'),
        ('unexpected pass of an abort row', ('abort', '-', missing), ['1..2', ok(1, 'a'), ok(2, 'b')], 0, 'mismatch'),
        ('SKIP in a pass case', ('pass', '2', '-'), ['1..2', ok(1, 'a'), 'ok 2 - x # SKIP'], 0, 'mismatch'),
        ('TODO in a notok case', ('notok', '2', 'x'), ['1..2', ok(1, 'a'), 'not ok 2 - x # TODO'], 0, 'mismatch'),
        ('plan n+1', ('pass', '2', '-'), ['1..3', ok(1, 'a'), ok(2, 'b')], 0, 'mismatch'),
        ('missing result number', ('pass', '3', '-'), ['1..3', ok(1, 'a'), ok(3, 'c')], 0, 'mismatch'),
        ('repeated result number', ('pass', '2', '-'), ['1..2', ok(1, 'a'), ok(1, 'b')], 0, 'mismatch'),
        ('not ok before abort', ('abort', '-', missing), ['1..5', nok(1, 'a'), err], 3, 'mismatch'),
        ('notok with nonzero exit', ('notok', '2', 'b'), ['1..2', ok(1, 'a'), nok(2, 'b')], 1, 'mismatch'),
        ('ALL notok', ('notok', '2', 'ALL'), ['1..2', nok(1, 'a'), nok(2, 'b')], 0, 'match'),
        ('ALL notok with one ok', ('notok', '2', 'ALL'), ['1..2', nok(1, 'a'), ok(2, 'b')], 0, 'mismatch'),
        ('empty log', ('pass', '2', '-'), [], 2, 'harness error'),
        ('bailout in a pass case', ('pass', '2', '-'), ['1..2', ok(1, 'a'), ok(2, 'b'), 'Bail out! stopped'], 0, 'mismatch'),
        ('FATAL in an abort case', ('abort', '-', missing), ['1..5', err, 'FATAL:  terminating connection'], 3, 'mismatch'),
    ]
    failures = []
    for name, row, lines, status, expected in cases:
        verdict, reason = classify(row, '\n'.join(lines) + ('\n' if lines else ''), status)
        if verdict != expected:
            failures.append(f'{name}: {verdict} ({reason}), expected {expected}')
    # End to end: a synthetic tests directory, TSV and logs through run().
    tests = Path(work) / 'tests'
    logs = Path(work) / 'logs'
    tests.mkdir()
    logs.mkdir()
    (tests / 'a.test.sql').write_text('begin;\nselect plan(2);\nrollback;\n')
    (tests / 'b.test.sql').write_text('begin;\nselect plan(1);\nrollback;\n')
    (Path(work) / 'e.tsv').write_text('stage\tfile\toutcome\tn\tdetail\n'
        'red\ta.test.sql\tnotok\t2\tq\n'
        f'red\tb.test.sql\tabort\t-\t{missing}\n'
        'schema\ta.test.sql\tpass\t2\t-\n'
        'schema\tb.test.sql\tpass\t1\t-\n')
    (logs / 'a.test.sql.log').write_text('1..2\nok 1 - p x\nnot ok 2 - q x\n')
    (logs / 'a.test.sql.status').write_text('0\n')
    (logs / 'b.test.sql.log').write_text(f'1..1\n{err}\n')
    (logs / 'b.test.sql.status').write_text('3\n')
    if run('red', logs, Path(work) / 'e.tsv', tests) != 0:
        failures.append('end to end: red stage did not match')
    if run('schema', logs, Path(work) / 'e.tsv', tests) != 1:
        failures.append('end to end: schema stage did not report a mismatch')
    (Path(work) / 'bad.tsv').write_text('stage\tfile\toutcome\tn\tdetail\nred\ta.test.sql\tpass\t2\t-\n')
    try:
        run('red', logs, Path(work) / 'bad.tsv', tests)
        failures.append('end to end: an incomplete TSV was accepted')
    except Harness:
        pass
    (Path(work) / 'unrelated.tsv').write_text('stage\tfile\toutcome\tn\tdetail\n'
        'red\ta.test.sql\tabort\t-\trelation "public.profiles_typo" does not exist\n')
    try:
        read_tsv(Path(work) / 'unrelated.tsv')
        failures.append('TSV load: an abort on an unrelated object was accepted')
    except Harness:
        pass
    if failures:
        print('\n'.join(failures), file=sys.stderr)
        return 1
    print('PASS tap-select self-test')
    return 0


if __name__ == '__main__':
    try:
        if sys.argv[1] == '--self-test':
            sys.exit(self_test(sys.argv[2]))
        sys.exit(run(*sys.argv[1:5]))
    except Harness as error:
        print(f'harness error: {error}', file=sys.stderr)
        sys.exit(2)
PY
)

usage() { echo 'usage: tap-select.sh <red|schema> <log-dir> [<tsv> [<tests-dir>]] | --self-test' >&2; exit 2; }

if [[ ${1:-} == --self-test ]]; then
  [[ $# -eq 1 ]] || usage
  work=$(mktemp -d "${TMPDIR:-/tmp}/taw30-tap-select.XXXXXX")
  trap 'rm -rf "$work"' EXIT
  python3 -c "$classifier" --self-test "$work"
  exit $?
fi
[[ $# -ge 2 && $# -le 4 && ( $1 == red || $1 == schema ) ]] || usage
tsv=${3:-$root/supabase/tests/taw30/expected-red.tsv}
tests_dir=${4:-$root/supabase/tests/database}
[[ -d $2 && -f $tsv && -d $tests_dir ]] || usage
python3 -c "$classifier" "$1" "$2" "$tsv" "$tests_dir"
