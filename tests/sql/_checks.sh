# The harness every gate begins with.
#
#   . "$(dirname "$0")/_checks.sh"
#   check 0 "the invoice reads paid"
#   finish "collection" "one server call collects once"
#
# Why this exists: a gate written as `[ cond ]; check $? "label"` under `set -eu` kills
# the script at the first failure, before printing FAIL and before its summary — a run
# with fewer lines that reads like a pass. Two gates in this repository were red and
# invisible for exactly that reason. So the flag, the summary and the exit live here, a
# new gate inherits them instead of reimplementing them, and the only thing a gate author
# writes is the checks.
fails=0

check() {
  if [ "$1" -eq 0 ]; then
    echo "PASS  $2"
  else
    echo "FAIL  $2"
    fails=$((fails + 1))
  fi
  return 0
}

# always prints the summary, always exits with the verdict
finish() {
  echo
  if [ "$fails" -ne 0 ]; then
    echo "$1: FAILED — $fails check(s) failed" >&2
    exit 1
  fi
  echo "$1: all checks passed${2:+ — $2}"
}
