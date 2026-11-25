#!/usr/bin/env bash
# TAW-30 plan section 3 "Runbook check" (P-F25; exact strings only).
#   runbook-check.sh [README path]      (default supabase/README.md)
# Rules: (a) legacy verification path absent; (b) legacy direct cancellation
# absent; (c) the release-checklist sentence of AC9 occurs exactly once in the
# release checklist section; (d) each runbook snippet marker occurs exactly once.
# Exit 0 prints PASS runbook check; 1 names every failing rule; 2 on a missing
# file or a grep error. Wording beyond these strings is the owner's T8 review.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
readme=${1:-$root/supabase/README.md}
[[ $# -le 1 ]] || { echo 'usage: runbook-check.sh [README path]' >&2; exit 2; }
[[ -f $readme && -r $readme ]] || { echo "runbook-check: missing $readme" >&2; exit 2; }

failed=()
# count <grep options> <pattern> <file>: sets N to the match count; a grep
# error exits 2 (not called in a subshell, so the exit ends the script).
count() {
  local st
  if N=$(grep "$@"); then st=0; else st=$?; fi
  case $st in
    0|1) N=${N:-0} ;;
    *) echo "runbook-check: grep error ($st)" >&2; exit 2 ;;
  esac
}

# (a)
count -cF 'or service-role SQL, to verify the account' "$readme"; [[ $N == 0 ]] || failed+=(a)
# (b)
count -cF 'Stop a series until TAW-30' "$readme"; b1=$N
count -cF "status = 'cancelled', cancelled_at = now()" "$readme"; b2=$N
[[ $b1 == 0 && $b2 == 0 ]] || failed+=(b)
# (c)
section=$(mktemp "${TMPDIR:-/tmp}/taw30-runbook.XXXXXX")
trap 'rm -f "$section"' EXIT
count -c '^### Pilot release checklist' "$readme"
if [[ $N == 1 ]]; then
  awk 'found && /^#/ { exit } found { sub(/[ \t]+$/, ""); print } /^### Pilot release checklist/ { found = 1 }' \
    "$readme" > "$section"
  sentence='- [ ] Public pilot stays closed until TAW-5 is DONE; until then, manual verification is for internal test accounts only.'
  count -cxF -e "$sentence" "$section"; [[ $N == 1 ]] || failed+=(c)
else
  failed+=(c)
fi
# (d)
count -cF '<!-- taw30-cancel-snippet:start -->' "$readme"; d1=$N
count -cF '<!-- taw30-cancel-snippet:end -->' "$readme"; d2=$N
[[ $d1 == 1 && $d2 == 1 ]] || failed+=(d)

if ((${#failed[@]})); then
  echo "FAIL runbook check: rules ${failed[*]}"
  exit 1
fi
echo 'PASS runbook check'
