#!/usr/bin/env bash
# TAW-30 R-29: self-test for bundle-check.sh's absence checks (step 4).
# Reads both patterns (service_path_re, secret_key_re) from bundle-check.sh (not
# copies), checks how the script applies them, and runs the same probe construct
# as its `absent` function (pattern through a pipe into
# `grep -rq <mode> -f /dev/stdin <dir>`) against planted fixtures in a temp dir.
# Proves: planted fake key values are caught on the -F path (text and Hermes-like
# binary) and by the key-value pattern in plain JS; the bare supabase-js prefix
# literal is not flagged in plain JS; the packed-string bytecode case that made
# the key-value pattern unusable on .hbc is not flagged by the bytecode patterns;
# each service-path pattern still matches. Fake values only; needs no Supabase
# stack and no export. Exit 0 = PASS, 1 = a case failed, 2 = harness error.
# Takes no options.
set -euo pipefail
[[ $# -eq 0 ]] || { echo 'usage: bundle-check-selftest.sh' >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
script="$here/bundle-check.sh"
harness() { echo "bundle-check self-test: harness error: $*" >&2; exit 2; }

read_re() {  # read_re <name> -> the single-quoted literal assigned to <name>
  local line
  line=$(grep -E "^$1='[^']+'$" "$script" || true)
  [[ -n $line && $(printf '%s\n' "$line" | wc -l | tr -d ' ') == 1 ]] || harness "$1 assignment not found exactly once"
  line=${line#"$1"=\'}; printf '%s' "${line%\'}"
}
re_svc=$(read_re service_path_re)
re_key=$(read_re secret_key_re)
uses() {  # the script must contain this exact call line once
  [[ $(grep -cxF "$1" "$script") == 1 ]] || harness "bundle-check.sh lacks: $1"
}
uses 'absent -E "$service_path_re" '"'service-path pattern'"
uses 'absent -E "$secret_key_re" '"'secret key pattern'"' -js'
uses 'absent -E "$service_path_re" '"'service-path pattern'"' -js'
[[ $(grep -c 'absent -E "$secret_key_re"' "$script") == 1 ]] || harness 'secret_key_re must be applied only to the plain-JS exports'
grep -q -- '--no-bytecode --output-dir "dist/$platform-js"' "$script" || harness 'plain-JS export missing'

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fails=0

probe() {  # probe <mode> <pattern> <dir> -> grep status (0 match, 1 none); else harness error
  local st ps
  set +e
  printf '%s\n' "$2" | grep -rq "$1" -f /dev/stdin "$3"
  ps=("${PIPESTATUS[@]}")
  set -e
  ((ps[0] == 0)) || harness "pattern producer failed (${ps[0]})"
  st=${ps[1]}
  [[ $st == 0 || $st == 1 ]] || harness "grep error $st"
  echo "$st"
}
expect() {  # expect <name> <found|absent> <mode> <pattern> <dir>
  local got
  got=$(probe "$3" "$4" "$5")
  if [[ ($2 == found && $got == 0) || ($2 == absent && $got == 1) ]]; then
    echo "ok   $1"
  else
    echo "FAIL $1 (want $2)"; fails=$((fails + 1))
  fi
}
fixture() {  # fixture <name> <content> -> dir holding index.js with that content
  mkdir -p "$tmp/$1"; printf '%s\n' "$2" > "$tmp/$1/index.js"; echo "$tmp/$1"
}
hbc() {  # hbc <name> <bytes as printf format> -> dir holding a Hermes-like binary
  mkdir -p "$tmp/$1"; printf "HBC\\0\\0\\001$2\\0\\002" > "$tmp/$1/entry.hbc"; echo "$tmp/$1"
}

fake_secret='sb_secret_FAKEselftestFAKEselftest_0123-xyz'
fake_service='eyJFAKE.selftest-service-role-value.NOTAKEY'
lib='const isNewApiKey = (key) => key.startsWith("sb_publishable_") || key.startsWith("sb_secret_");'

d_lib=$(fixture lib "$lib")
d_key=$(fixture key "x=\"$fake_secret\";")
d_short=$(fixture short 'x="sb_secret_abc";')
d_val=$(fixture val "y=\"$fake_service\";")
d_clean=$(fixture clean 'console.log("hello");')
d_packed=$(hbc packed 'currentLegalVersionsb_secret__extendsWithistlebuildShareMessage')
d_hkey=$(hbc hkey "$fake_secret")

# key-value pattern, plain JS
expect 'JS: library prefix literal is not a key'            absent -E "$re_key" "$d_lib"
expect 'JS: planted quoted secret key is caught'            found  -E "$re_key" "$d_key"
expect 'JS: short sb_secret_ fragment is not a key'         absent -E "$re_key" "$d_short"
expect 'JS: clean bundle has no key'                        absent -E "$re_key" "$d_clean"
# why the key-value pattern is not applied to bytecode (documents the R-29 finding)
expect 'HBC: packed library literal looks key-shaped'       found  -E "$re_key" "$d_packed"
expect 'HBC: packed library literal is not a service path'  absent -E "$re_svc" "$d_packed"
# exact-value checks, both forms
expect 'JS: planted secret value is caught (-F)'            found  -F "$fake_secret" "$d_key"
expect 'HBC: planted secret value is caught (-F)'           found  -F "$fake_secret" "$d_hkey"
expect 'JS: planted service-role value is caught (-F)'      found  -F "$fake_service" "$d_val"
expect 'JS: absent value reports absent (-F)'               absent -F "$fake_service" "$d_clean"
# service-path patterns
expect 'JS: library literal is not a service path'          absent -E "$re_svc" "$d_lib"
for tok in SUPABASE_SERVICE_ROLE_KEY SERVICE_ROLE_KEY ownerSql execFileSync psql; do
  d=$(fixture "tok-$tok" "z.$tok;")
  expect "JS: pattern $tok still matches" found -E "$re_svc" "$d"
  d=$(hbc "htok-$tok" "abc${tok}def")
  expect "HBC: pattern $tok still matches" found -E "$re_svc" "$d"
done

if ((fails)); then
  echo "bundle-check self-test: FAIL ($fails)"; exit 1
fi
echo 'bundle-check self-test: PASS'
