#!/usr/bin/env bash
# Runs the browser checks in e2e/ against a local server (see e2e/README.md).
#
#   scripts/e2e.sh quick [base]   smoke checks + the checks for files changed
#                                 since base (default origin/main), counting
#                                 uncommitted and new files. For small changes.
#   scripts/e2e.sh full [-j N]    every check. Ones that change workspace-wide
#                                 settings run one at a time first, the rest
#                                 N at a time (default 3). For big changes.
#   scripts/e2e.sh <suite>...     just these checks.
#
# Needs EMAIL, PASSWORD and PLAYWRIGHT_CORE in the environment (or a file of
# them named by E2E_ENV). Logs: e2e/.state/logs/<suite>.log. Exits 1 if any
# check fails.
set -uo pipefail
cd "$(dirname "$0")/.."
if [ -n "${E2E_ENV:-}" ]; then set -a; . "$E2E_ENV"; set +a; fi
: "${EMAIL:?set EMAIL (the owner) or E2E_ENV}" "${PASSWORD:?set PASSWORD or E2E_ENV}"
LOGS=e2e/.state/logs
mkdir -p "$LOGS"

# Run on every quick run: sign-in, the ticket list, a new ticket, wording.
SMOKE="signin ticketlist newticket wording"
# These change settings the whole workspace sees (date format, required
# fields, rules, SLA, availability, sessions, Trash) or need an empty or
# quiet workspace, so nothing runs beside them.
ALONE="signin security account org dates settings teams scopes collision notices automation statuses fields sla clients empty reports trash export"

all_suites() { ls e2e/*.cjs | xargs -n1 basename | sed 's/\.cjs$//' | grep -vx lib; }
is_alone() { case " $ALONE " in *" $1 "*) return 0;; esac; return 1; }

FAILED=()
one() { # suite -> runs it, prints PASS/FAIL with seconds
  local s=$1 t0=$SECONDS
  if [ ! -f "e2e/$s.cjs" ]; then echo "SKIP $s (no such check)"; return 0; fi
  if node "e2e/$s.cjs" > "$LOGS/$s.log" 2>&1 && grep -q '^ALL OK' "$LOGS/$s.log"; then
    echo "PASS $s ($((SECONDS - t0))s)"
  else
    echo "FAIL $s ($((SECONDS - t0))s): $(grep -m1 '^FAIL' "$LOGS/$s.log" | cut -c1-200)"
    return 1
  fi
}

run_list() { # jobs suite... ; alone ones first one by one, then the rest in parallel
  local jobs=$1; shift
  local serial=() par=()
  for s in "$@"; do if is_alone "$s" || [ "$jobs" -le 1 ]; then serial+=("$s"); else par+=("$s"); fi; done
  for s in "${serial[@]}"; do one "$s" || FAILED+=("$s"); done
  for s in "${par[@]}"; do
    while [ "$(jobs -rp | wc -l)" -ge "$jobs" ]; do wait -n 2>/dev/null || true; done
    one "$s" &
  done
  wait
  # A background check's result is read back from its log.
  for s in "${par[@]}"; do grep -q '^ALL OK' "$LOGS/$s.log" 2>/dev/null || FAILED+=("$s"); done
}

changed_suites() { # base -> suites for the changed files; warns about unmapped ones
  local base=$1 f line re suites hit unmapped=()
  local files
  files=$( { git diff --name-only "$base"...HEAD; git diff --name-only HEAD; git ls-files --others --exclude-standard; } | sort -u)
  local out=()
  while read -r f; do
    [ -z "$f" ] && continue
    if [[ $f =~ ^e2e/([a-z0-9]+)\.cjs$ ]]; then
      [ "${BASH_REMATCH[1]}" = lib ] && out+=($(all_suites)) || out+=("${BASH_REMATCH[1]}")
      continue
    fi
    hit=0
    while read -r re suites; do
      [[ -z $re || $re == \#* ]] && continue
      if [[ $f =~ $re ]]; then hit=1; out+=($suites); fi
    done < e2e/areas.txt
    [ $hit = 0 ] && unmapped+=("$f")
  done <<< "$files"
  if [ ${#unmapped[@]} -gt 0 ]; then
    echo "No check is mapped to: ${unmapped[*]}" >&2
    echo "  (add them to e2e/areas.txt, or run: scripts/e2e.sh full)" >&2
  fi
  printf '%s\n' "${out[@]}"
}

mode=${1:-quick}
t0=$SECONDS
case "$mode" in
  quick)
    base=${2:-origin/main}
    list=$( { printf '%s\n' $SMOKE; changed_suites "$base"; } | awk 'NF && !seen[$0]++')
    echo "quick: $(echo $list | wc -w) checks: $(echo $list)"
    run_list "${E2E_JOBS:-2}" $list ;;
  full)
    jobs=3
    [ "${2:-}" = -j ] && jobs=${3:-3}
    echo "full: $(all_suites | wc -l) checks, $jobs at a time"
    run_list "$jobs" $(all_suites) ;;
  *)
    run_list 1 "$@" ;;
esac
# Mail the suites sent to the support mailbox comes back as tickets after they
# finish; this run removes the ones earlier runs left.
node scripts/e2e-cleanup.cjs local || echo "e2e cleanup failed" >&2
echo "---- $(( (SECONDS - t0) / 60 ))m $(( (SECONDS - t0) % 60 ))s; failed: ${#FAILED[@]}${FAILED[*]:+ (${FAILED[*]})}"
[ ${#FAILED[@]} -eq 0 ]
