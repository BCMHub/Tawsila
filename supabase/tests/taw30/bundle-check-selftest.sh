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
# each service-path pattern still matches; the regex boundary (16-char body with
# - and _ matches, 15 does not); hbc-strings.awk decodes a dump string by string
# (ASCII, UTF-16, empty, fails closed on a count mismatch); and, with the pinned
# hermesc, a fake key that Metro's minifier would fold away (`"...".length`) is
# kept in real bytecode and found by the decoded-string scan (review R-29 P2).
# Fake values only; needs the app's node_modules (pinned hermesc) but no Supabase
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
uses 'absent -E "$secret_key_re" '"'secret key pattern'"' -strings'
uses 'absent -F "$SK" '"'service role key value'"' -strings'
uses 'absent -F "$XK" '"'secret key value'"' -strings'
uses 'absent -E "$service_path_re" '"'service-path pattern'"' -strings'
[[ $(grep -c 'absent -E "$secret_key_re"' "$script") == 2 ]] || harness 'secret_key_re must be applied only to the plain-JS exports and the decoded string tables'
grep -q -- '--no-bytecode --output-dir "dist/$platform-js"' "$script" || harness 'plain-JS export missing'
grep -qF -- '"$hermesc" -dump-bytecode "$f" 2>/dev/null | awk -f "$strings_awk"' "$script" || harness 'string-table decoding missing'
awkf="$here/hbc-strings.awk"
[[ -r $awkf ]] || harness 'hbc-strings.awk missing'
hermesc="$here/../../../apps/mobile/node_modules/hermes-compiler/hermesc/osx-bin/hermesc"
[[ $(uname -s) == Linux ]] && hermesc="$here/../../../apps/mobile/node_modules/hermes-compiler/hermesc/linux64-bin/hermesc"
[[ -x $hermesc ]] || harness 'pinned hermesc missing (install the app dependencies)'

tmp=$(mktemp -d) || harness 'mktemp failed'
[[ -n $tmp && -d $tmp ]] || harness 'mktemp gave no directory'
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
  mkdir -p "$tmp/$1" || harness "mkdir $1"
  printf '%s\n' "$2" > "$tmp/$1/index.js" || harness "write $1"
  echo "$tmp/$1"
}
hbc() {  # hbc <name> <bytes as printf format> -> dir holding a Hermes-like binary
  mkdir -p "$tmp/$1" || harness "mkdir $1"
  printf "HBC\\0\\0\\001$2\\0\\002" > "$tmp/$1/entry.hbc" || harness "write $1"
  echo "$tmp/$1"
}
decode() {  # decode <name> <dump text> -> dir holding strings.txt; prints the awk status (0 or 3)
  local st ps
  mkdir -p "$tmp/$1" || harness "mkdir $1"
  : > "$tmp/$1/strings.txt" || harness "open $1/strings.txt"
  set +e
  printf '%s\n' "$2" | awk -f "$awkf" 2>/dev/null >> "$tmp/$1/strings.txt"
  ps=("${PIPESTATUS[@]}")
  set -e
  ((ps[0] == 0)) || harness "decode producer failed (${ps[0]})"
  st=${ps[1]}
  [[ $st == 0 || $st == 3 ]] || harness "decode $1: awk status $st"
  echo "$st"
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

# regex boundary (review R-29 P3)
d=$(fixture b16 'x="sb_secret_Ab-_Cd-_Ef-_Gh-_";')
expect 'JS: 16-char body with - and _ is a key'             found  -E "$re_key" "$d"
d=$(fixture b15 'x="sb_secret_Ab-_Cd-_Ef-_Gh-";')
expect 'JS: 15-char body is not a key'                      absent -E "$re_key" "$d"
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

# hbc-strings.awk on synthetic dumps
key_hex=''
for ((i = 0; i < ${#fake_secret}; i++)); do key_hex+=$(printf '\\x%02X\\x00' "'${fake_secret:i:1}"); done
dump=$(printf '%s\n' 'Bytecode File Information:' '  String count: 5' 'Global String Table:' \
  'i0[ASCII, 0..-1] #00000000: ' \
  's1[ASCII, 10..19]: sb_secret_' \
  's2[ASCII, 20..53]: _extendsWithistlebuildShareMessage' \
  "s3[ASCII, 54..$((54 + ${#fake_secret} - 1))]: $fake_secret" \
  "s4[UTF-16, 81..$((81 + 2 * ${#fake_secret} - 1))]: $key_hex" \
  '' 'Literal Value Buffer:')
st=$(decode dec "$dump")
if [[ $st == 0 && $(wc -l < "$tmp/dec/strings.txt" | tr -d ' ') == 5 ]]; then echo 'ok   decode: 5 of 5 strings'; else echo "FAIL decode: status $st"; fails=$((fails + 1)); fi
printf '%s\n' 'sb_secret_' '_extendsWithistlebuildShareMessage' > "$tmp/packed.txt" || harness 'write packed'
mkdir -p "$tmp/dec-lib" && mv "$tmp/packed.txt" "$tmp/dec-lib/strings.txt" || harness 'move packed'
expect 'decoded: separated library literal is not a key'   absent -E "$re_key" "$tmp/dec-lib"
[[ $(grep -cxF "$fake_secret" "$tmp/dec/strings.txt") == 2 ]] && echo 'ok   decode: ASCII and UTF-16 key decoded' || { echo 'FAIL decode: key not decoded twice'; fails=$((fails + 1)); }
dump_bad=$(printf '%s\n' '  String count: 3' 'Global String Table:' 's0[ASCII, 0..3]: abcd' '' 'Literal Value Buffer:')
st=$(decode bad "$dump_bad")
[[ $st == 3 ]] && echo 'ok   decode: count mismatch fails closed' || { echo "FAIL decode: count mismatch gave $st"; fails=$((fails + 1)); }
bad16=$(printf '%s\n' '  String count: 1' 'Global String Table:' 's0[UTF-16, 0..3]: \x41\x00\xZZ\x00' '' 'Literal Value Buffer:')
st=$(decode bad16 "$bad16")
[[ $st == 3 ]] && echo 'ok   decode: malformed UTF-16 fails closed' || { echo "FAIL decode: malformed UTF-16 gave $st"; fails=$((fails + 1)); }
short16=$(printf '%s\n' '  String count: 1' 'Global String Table:' 's0[UTF-16, 0..3]: \x41\x00' '' 'Literal Value Buffer:')
st=$(decode short16 "$short16")
[[ $st == 3 ]] && echo 'ok   decode: truncated UTF-16 fails closed' || { echo "FAIL decode: truncated UTF-16 gave $st"; fails=$((fails + 1)); }
noend=$(printf '%s\n' '  String count: 1' 'Global String Table:' 's0[ASCII, 0..3]: abcd')
st=$(decode noend "$noend")
[[ $st == 3 ]] && echo 'ok   decode: table without blank terminator fails closed' || { echo "FAIL decode: no terminator gave $st"; fails=$((fails + 1)); }
junk=$(printf '%s\n' '  String count: 1' 'Global String Table:' 's0[ASCII, 0..3]: abcd' 'garbage line' '' 'Literal Value Buffer:')
st=$(decode junk "$junk")
[[ $st == 3 ]] && echo 'ok   decode: unexpected line in table fails closed' || { echo "FAIL decode: unexpected line gave $st"; fails=$((fails + 1)); }
reject() {  # reject <name> <description> <dump text>: decoder must exit 3
  local st
  st=$(decode "$1" "$3")
  [[ $st == 3 ]] && echo "ok   decode: $2 fails closed" || { echo "FAIL decode: $2 gave $st"; fails=$((fails + 1)); }
}
reject dupcount 'repeated String count' "$(printf '%s\n' '  String count: 1' '  String count: 2' 'Global String Table:' 's0[ASCII, 0..3]: abcd' '' 'Literal Value Buffer:')"
reject duptable 'second table' "$(printf '%s\n' '  String count: 1' 'Global String Table:' 's0[ASCII, 0..3]: abcd' '' 'Global String Table:' 's1[ASCII, 0..3]: efgh')"
reject early 'table before the count' "$(printf '%s\n' 'Global String Table:' 's0[ASCII, 0..3]: abcd' '' '  String count: 1')"
reject dupid 'repeated entry id' "$(printf '%s\n' '  String count: 2' 'Global String Table:' 's0[ASCII, 0..3]: abcd' 's0[ASCII, 0..3]: abcd' '' 'Literal Value Buffer:')"
reject gapid 'entry id gap' "$(printf '%s\n' '  String count: 2' 'Global String Table:' 's0[ASCII, 0..3]: abcd' 's2[ASCII, 4..7]: efgh' '' 'Literal Value Buffer:')"
reject shortascii 'ASCII payload shorter than declared' "$(printf '%s\n' '  String count: 1' 'Global String Table:' 's0[ASCII, 0..3]: a' '' 'Literal Value Buffer:')"
reject oddascii 'ASCII width not a multiple of 3 from the printed length' "$(printf '%s\n' '  String count: 1' 'Global String Table:' 's0[ASCII, 0..1]: \x00' '' 'Literal Value Buffer:')"
reject twoblank 'second blank line after the table' "$(printf '%s\n' '  String count: 1' 'Global String Table:' 's0[ASCII, 0..3]: abcd' '' '' 'Literal Value Buffer:')"
reject lateentry 'entry row after the table' "$(printf '%s\n' '  String count: 1' 'Global String Table:' 's0[ASCII, 0..3]: abcd' '' 's1[ASCII, 4..7]: efgh' 'Literal Value Buffer:')"
reject longascii 'ASCII payload longer than declared' "$(printf '%s\n' '  String count: 1' 'Global String Table:' 's0[ASCII, 0..1]: abcd' '' 'Literal Value Buffer:')"
st=$(decode litbs "$(printf '%s\n' '  String count: 2' 'Global String Table:' 's0[ASCII, 0..11]: [^\x00-\x7f]' 's1[ASCII, 12..14]: a\x0Ab' '' 'Literal Value Buffer:')")
[[ $st == 0 ]] && echo 'ok   decode: literal backslash text and \xHH escapes accepted' || { echo "FAIL decode: literal backslash case gave $st"; fails=$((fails + 1)); }
st=$(decode none 'no table here')
[[ $st == 3 ]] && echo 'ok   decode: missing table fails closed' || { echo "FAIL decode: missing table gave $st"; fails=$((fails + 1)); }

# real bytecode from the pinned hermesc (review R-29 P2: a key Metro would fold away)
mkdir -p "$tmp/real" || harness 'mkdir real'
printf 'var n = "%s".length; print(n);\n' "$fake_secret" > "$tmp/real/in.js" || harness 'write real js'
"$hermesc" -O -emit-binary -out "$tmp/real/in.hbc" "$tmp/real/in.js" >/dev/null 2>&1 || harness 'hermesc compile failed'
set +e
"$hermesc" -dump-bytecode "$tmp/real/in.hbc" 2>/dev/null | awk -f "$awkf" > "$tmp/real/strings.txt"
ps=("${PIPESTATUS[@]}")
set -e
((ps[0] == 0 && ps[1] == 0)) || harness "real bytecode not decoded (${ps[0]}/${ps[1]})"
rm -f "$tmp/real/in.js" "$tmp/real/in.hbc"
expect 'real hbc: folded-away key is found in decoded strings' found -E "$re_key" "$tmp/real"

if ((fails)); then
  echo "bundle-check self-test: FAIL ($fails)"; exit 1
fi
echo 'bundle-check self-test: PASS'
