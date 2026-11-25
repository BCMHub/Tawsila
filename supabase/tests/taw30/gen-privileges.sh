#!/usr/bin/env bash
# Generate and validate the routed TAP assertions without a database connection.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
python3 - "$root" "$@" <<'PY'
import csv
import re
import sys
from collections import defaultdict
from pathlib import Path

base = Path(sys.argv[1]) / 'supabase/tests'
database = base / 'database'
args = sys.argv[2:] or ['--check']
schema = 'taw30_schema.test.sql'
privileges = 'taw30_privileges.test.sql'
start = '-- BEGIN GENERATED PRIVILEGES\n'
end = '-- END GENERATED PRIVILEGES'
filename_pattern = r'taw30_[a-z0-9_]+\.test\.sql'
id_pattern = r'[a-z][a-z0-9_-]*(?::[A-Za-z0-9_-]+)+'
new_tables = {'seat_requests', 'seat_holds', 'cancellations'}


def fail(message):
    print(message, file=sys.stderr)
    raise SystemExit(2)


def read_csv(name, fields):
    with (base / 'taw30' / name).open(newline='') as stream:
        reader = csv.DictReader(stream)
        if reader.fieldnames != fields:
            fail(f'{name}: invalid header')
        rows = list(reader)
    if not rows or any(None in row or None in row.values() for row in rows):
        fail(f'{name}: empty file or malformed row')
    return rows


def test_file(name):
    if not re.fullmatch(filename_pattern, name):
        fail(f'invalid TAW-30 test file: {name}')
    return name


def inventory(source):
    source = re.sub(r'(?m)^\s*--[^\n]*', '', source)
    return re.findall(rf"'({id_pattern}) [^'\n]*'", source)


def expected_ids(field, context):
    ids = field.split('|')
    if len(set(ids)) != len(ids) or any(not re.fullmatch(id_pattern, x) for x in ids):
        fail(f'{context}: invalid or repeated expected id')
    return ids


def literal(value):
    return "'" + value.replace("'", "''") + "'"


if len(args) == 2 and args[0] == '--ids':
    path = Path(args[1])
    test_file(path.name)
    if not path.is_file() and path == Path(path.name):
        path = database / path
    if not path.is_file():
        fail(f'test file missing: {path}')
    print('\n'.join(inventory(path.read_text())))
    sys.exit(0)
if args not in (['--check'], ['--write']):
    fail('usage: gen-privileges.sh [--check|--write|--ids <file>]')

cells = defaultdict(list)
probes = []
rls = set()
seen = set()
routes = []
rows = read_csv('expected-privileges.csv',
                ['object', 'kind', 'role', 'privilege', 'allowed', 'expected_ids', 'test_file'])
for number, row in enumerate(rows, 2):
    obj, kind, role, privilege, allowed, expected, name = row.values()
    test_file(name)
    column = re.fullmatch(r'(SELECT|INSERT|UPDATE|REFERENCES)\(([a-z_][a-z0-9_]*)\)', privilege)
    relation = re.fullmatch(r'[a-z][a-z0-9_]*', obj)
    function = re.fullmatch(r'[a-z][a-z0-9_]*\([a-z0-9_,\[\]]*\)', obj)
    valid = (
        kind == 'table' and relation and privilege in
        ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN')
        or kind == 'column' and relation and column
        or kind == 'sequence' and relation and privilege in ('SELECT', 'USAGE', 'UPDATE')
        or kind == 'function' and function and privilege == 'EXECUTE'
    )
    if not valid or role not in ('PUBLIC', 'anon', 'authenticated', 'service_role', 'owner'):
        fail(f'register row {number}: invalid object, kind, role or privilege')
    target = privileges if kind == 'function' and obj != 'taw30_no_future_cancel()' else schema
    if name != target:
        fail(f'register row {number}: {obj} must be routed to {target}')
    key = (obj, kind, role, privilege)
    if key in seen:
        fail(f'register row {number}: duplicate cell')
    seen.add(key)
    if allowed not in ('true', 'false') or bool(expected) != (allowed == 'false'):
        fail(f'register row {number}: expected_ids required exactly for forbidden cells')
    verb, attribute = column.groups() if column else (privilege, None)
    label = obj.split('(')[0]
    if attribute:
        label += ':' + attribute
    prefix = 'schema:' if name == schema else ''
    cell = f'{prefix}cell:{label}:{role}:{verb}'
    values = [f'{cell} expected {allowed}', obj, kind, role, verb]
    col_sql = literal(attribute) if attribute else 'null'
    cells[name].append(f"  ({', '.join(map(literal, values))}, {col_sql}, {allowed})")
    if kind == 'table' and obj in new_tables:
        rls.add(obj)
    if not expected:
        continue
    ids = expected_ids(expected, cell)
    if cell not in ids:
        fail(f'{cell}: expected_ids omits the catalogue assertion')
    routes.append((cell, [name], ids))
    if name != schema:
        continue
    # The RLS-on bypass checks are separate from the isolated grant checks.
    # A PUBLIC sequence grant must be observable independently by both API roles.
    probe_roles = ('anon', 'authenticated') if kind == 'sequence' and role == 'PUBLIC' else (role,)
    has_probe = kind != 'column' or verb != 'REFERENCES' or (
        attribute == ('user_id' if obj == 'accounts' else 'id')
        or (obj, attribute) == ('seat_holds', 'request_id')
    )
    for probe_role in probe_roles if has_probe else ():
        suffix = f':{probe_role}' if probe_role != role else ''
        assertion = f'schema:grant:{label}:{role}:{verb.lower()}{suffix}'
        if assertion not in ids:
            fail(f'{cell}: expected_ids omits {assertion}')
        probe = [f'{assertion} isolated grant is denied', obj, kind, probe_role, verb]
        probes.append(f"  ({', '.join(map(literal, probe))}, {col_sql}, true)")

structural = read_csv('structural-mutations.csv', ['name', 'sql', 'expected_ids', 'test_files'])
names = set()
for row in structural:
    name, sql, ids, files = row.values()
    if not re.fullmatch(r'[a-z][a-z0-9-]*', name) or name in names:
        fail(f'invalid or duplicate structural mutation name: {name}')
    if not sql or any(c in sql for c in '\t\r\n'):
        fail(f'{name}: structural SQL must be nonempty and on one line')
    names.add(name)
    declared = [test_file(file) for file in files.split(';')]
    if len(set(declared)) != len(declared):
        fail(f'{name}: repeated test file')
    routes.append((name, declared, expected_ids(ids, name)))


def block_for(name):
    block = ("select pg_temp.privilege_cell(description, object_name, kind, role_name, privilege, column_name, allowed)\n"
             "from (values\n" + ',\n'.join(cells[name]) +
             "\n) v(description, object_name, kind, role_name, privilege, column_name, allowed);\n")
    if name == schema:
        block += ("\nselect pg_temp.grant_probe(description, object_name, kind, role_name, privilege, column_name, isolate)\n"
                  "from (values\n" + ',\n'.join(probes) +
                  "\n) v(description, object_name, kind, role_name, privilege, column_name, isolate);\n")
        for table in sorted(rls):
            block += (
                f"\nselect ok((select relrowsecurity from pg_class where oid = 'public.{table}'::regclass),\n"
                f"  'schema:struct:{table}:rls RLS is enabled');\n"
                f"select is((select count(*) from pg_policies where schemaname = 'public' and tablename = '{table}'),\n"
                f"  0::bigint, 'schema:struct:{table}:policies no RLS policies');\n"
            )
    return block


sources = {path.name: path.read_text() for path in sorted(database.glob('taw30_*.test.sql'))}
for name in (schema, privileges):
    if name not in sources:
        fail(f'test file missing: {name}')
for name in sorted(cells):
    source = sources[name]
    if source.count(start) != 1 or source.count(end) != 1:
        fail(f'{name}: expected exactly one generated region')
    before, remainder = source.split(start)
    old, after = remainder.split(end)
    block = block_for(name)
    if args == ['--check'] and old != block:
        fail(f'{name}: generated assertions are stale; run gen-privileges.sh --write')
    sources[name] = before + start + block + end + after

inventories = {name: inventory(source) for name, source in sources.items()}
producer = {}
for name, ids in inventories.items():
    for assertion in ids:
        if assertion in producer:
            fail(f'duplicate assertion id {assertion} in {producer[assertion]} and {name}')
        producer[assertion] = name
for context, declared, ids in routes:
    for name in declared:
        if name not in inventories:
            fail(f'{context}: test file missing: {name}')
        if not any(producer.get(assertion) == name for assertion in ids):
            fail(f'{context}: no expected assertion in {name}')
    for assertion in ids:
        if producer.get(assertion) not in declared:
            fail(f'{context}: {assertion} absent from declared file(s): {", ".join(declared)}')

for name in cells.keys() & sources.keys():
    source = sources[name]
    count = len(inventories[name])
    pattern = r'^select plan\(\d+\);$'
    if len(re.findall(pattern, source, re.M)) != 1:
        fail(f'{name}: expected exactly one literal TAP plan')
    planned = f'select plan({count});'
    if args == ['--check'] and planned not in source.splitlines():
        fail(f'{name}: TAP plan differs from the {count} assertion ids')
    if args == ['--write']:
        (database / name).write_text(re.sub(pattern, planned, source, flags=re.M))

print(f'OK {len(rows)} privilege cells; {len(producer)} assertion ids; {len(structural)} structural mutations')
PY
