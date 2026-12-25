#!/usr/bin/env bash
# Platform releases end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy:
#   - every service answers GET /version with {release, commit, inputs} and the Kaldera-Release header, also on /readyz;
#   - they all run the same release (KALDERA_RELEASE; 0.0.0-dev in the demo), whatever their commits and inputs;
#   - the health report has no release-skew incident.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
W=$(mktemp -d /tmp/kalver.XXXX)
trap 'rm -rf "$W"' EXIT
PASSED=0

fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }

services=(iam registry ingest device data projector fdsnws wavearchive seedlink health qc events fleet logs access
  planner deformation broadcast twin aviation lahar obslog alarms gas similarity momenttensor locator asl infrasound forecast thermal)
for s in "${services[@]}"; do
  code=$(curl -s -D "$W/h" -o "$W/b" -w '%{http_code}' "$BASE/api/$s/version")
  [[ $code == 200 ]] || fail "$s /version: $code"
  v=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert set(d) == {"release", "commit", "inputs"}; print(d["release"])' "$W/b") ||
    fail "$s /version body: $(head -c 300 "$W/b")"
  grep -qi "^kaldera-release: $v" "$W/h" || fail "$s /version has no Kaldera-Release header"
  curl -s -D "$W/h" -o /dev/null "$BASE/api/$s/readyz"
  grep -qi "^kaldera-release: $v" "$W/h" || fail "$s /readyz has no Kaldera-Release header"
  echo "$v $s" >>"$W/versions"
done
pass "${#services[@]} services answer /version and carry the release on /readyz"
[[ $(cut -d' ' -f1 "$W/versions" | sort -u | wc -l) -eq 1 ]] || fail "services run different releases: $(sort "$W/versions" | tr '\n' ' ')"
pass "one platform release: $(cut -d' ' -f1 "$W/versions" | sort -u)"

token=$(scripts/local/mfa-signin.py "$BASE/api/iam" -d '{"email":"admin@kaldera.local","password":"dev-admin-password-123"}' |
  python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') || fail "sign-in"
curl -sf -H "Authorization: Bearer $token" "$BASE/api/health/v1/health" -o "$W/health" || fail "health report"
python3 -c 'import json,sys; sys.exit(any(i["root"]["kind"] == "release" for i in json.load(open(sys.argv[1]))["incidents"]))' "$W/health" ||
  fail "the health report has a release-skew incident"
pass "no release-skew incident"

echo "e2e-version: $PASSED passed"
