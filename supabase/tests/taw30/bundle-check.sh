#!/usr/bin/env bash
# TAW-30 plan section 3 "Bundle check" (P-F13; spec 12): the service credential
# never ships in the app. Fail-closed; prints no value; takes no options.
#   1. Local keys from `supabase status -o env`, read in this process: PK, SK, XK, U
#      (each nonempty; U on a loopback host), else exit 2.
#   2. Fresh exports of both platforms under env -i with EXPO_NO_DOTENV=1 and the
#      five known public inputs; every EXPO_PUBLIC_* name read by the app must be
#      one of those five (else exit 2); both output directories must hold a
#      .js or .hbc bundle (else exit 2).
#   3. The local publishable key is present in each platform's output (grep -rqF: 0
#      passes, 1 fails, other exits 2).
#   4. The secret values and the service-path patterns are absent (1 passes,
#      0 fails, other exits 2). No ! negation is used.
# Prints "bundle check: PASS" only when every step passes.
set -euo pipefail
set +x  # never trace: the local keys below must not reach the terminal or a log
[[ $# -eq 0 ]] || { echo 'usage: bundle-check.sh' >&2; exit 2; }
root=$(git rev-parse --show-toplevel)
app="$root/apps/mobile"
node_env=/Users/sherifehab/Developer/Tawsila/.clh/evidence/TAW-3/node24.env
harness() { echo "bundle check: harness error: $*" >&2; exit 2; }
failed=()

# 1. Local values.
cd "$root"
S=$(supabase status -o env 2>/dev/null) || harness 'supabase status failed'
value_of() {
  local lines
  lines=$(printf '%s\n' "$S" | grep -E "^$1=" || true)
  [[ -n $lines && $(printf '%s\n' "$lines" | wc -l | tr -d ' ') == 1 ]] || return 1
  lines=${lines#*=}; lines=${lines#\"}; lines=${lines%\"}
  [[ -n $lines ]] || return 1
  printf '%s' "$lines"
}
PK=$(value_of PUBLISHABLE_KEY) || harness 'PUBLISHABLE_KEY missing'
SK=$(value_of SERVICE_ROLE_KEY) || harness 'SERVICE_ROLE_KEY missing'
XK=$(value_of SECRET_KEY) || harness 'SECRET_KEY missing'
U=$(value_of API_URL) || harness 'API_URL missing'
unset S
host=${U#*://}; host=${host%%/*}; host=${host%:*}
[[ $host == 127.0.0.1 || $host == localhost ]] || harness 'API_URL is not loopback'

# 2. Inventory of public inputs, then fresh controlled exports.
names=$(grep -rhoE 'process\.env\.EXPO_PUBLIC_[A-Z0-9_]+' "$app/src" "$app/app.config.ts" | sed 's/process\.env\.//' | sort -u)
allowed=$'EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID\nEXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID\nEXPO_PUBLIC_SHARE_LINK_BASE_URL\nEXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY\nEXPO_PUBLIC_SUPABASE_URL'
extra=$(comm -23 <(printf '%s\n' "$names") <(printf '%s\n' "$allowed"))
[[ -z $extra ]] || harness "EXPO_PUBLIC name outside the five known inputs: $extra"
rm -rf "$app/dist"
# shellcheck disable=SC1090
node_path=$( . "$node_env" && printf '%s' "$PATH")
for platform in ios android; do
  (cd "$app" && env -i PATH="$node_path" HOME="$HOME" EXPO_NO_DOTENV=1 \
    EXPO_PUBLIC_SUPABASE_URL="$U" EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY="$PK" \
    EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID=bundle-check-web EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID=bundle-check-ios \
    EXPO_PUBLIC_SHARE_LINK_BASE_URL=https://bundle-check.invalid \
    npx expo export --platform "$platform" --output-dir "dist/$platform" >/dev/null 2>&1) \
    || harness "expo export $platform failed"
done
for platform in ios android; do
  dir="$app/dist/$platform"
  [[ -d $dir && -r $dir ]] || harness "missing $dir"
  [[ -n $(find "$dir" -type f \( -name '*.js' -o -name '*.hbc' \) -print -quit) ]] || harness "no bundle in $dir"
done

# 3. Effective key present.
for platform in ios android; do
  set +e
  printf '%s\n' "$PK" | grep -rqF -f /dev/stdin "$app/dist/$platform"
  ps=("${PIPESTATUS[@]}")
  set -e
  ((ps[0] == 0)) || harness "pattern producer failed (${ps[0]})"
  st=${ps[1]}
  case $st in 0) ;; 1) failed+=("publishable key absent in $platform") ;; *) harness "grep error $st" ;; esac
done

# 4. Absence of secrets and service paths.
# Patterns reach grep through a pipe (-f /dev/stdin, written by the printf builtin):
# never as process arguments and never on disk.
absent() {
  local mode=$1 pattern=$2 label=$3 platform st
  for platform in ios android; do
    set +e
    printf '%s\n' "$pattern" | grep -rq "$mode" -f /dev/stdin "$app/dist/$platform"
    local ps=("${PIPESTATUS[@]}")
    set -e
    ((ps[0] == 0)) || harness "pattern producer failed (${ps[0]})"
    st=${ps[1]}
    case $st in 1) ;; 0) failed+=("$label found in $platform") ;; *) harness "grep error $st" ;; esac
  done
}
absent -F "$SK" 'service role key value'
absent -F "$XK" 'secret key value'
absent -E 'sb_secret_|SUPABASE_SERVICE_ROLE_KEY|SERVICE_ROLE_KEY|ownerSql|execFileSync|psql' 'service-path pattern'
unset PK SK XK U

if ((${#failed[@]})); then
  printf 'bundle check: FAIL: %s\n' "${failed[@]}"
  exit 1
fi
echo 'bundle check: PASS'
