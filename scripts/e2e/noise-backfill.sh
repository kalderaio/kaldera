#!/usr/bin/env bash
# Noise PSD bands and archive backfill end to end, against the running demo (scripts/local/demo.sh up), through the console's
# proxy with a real sign-in exchanged for the Stream health app: the tuning refuses invalid bands and applies a custom
# one to the noise endpoints; the backfill refuses days outside 1..max and a viewer, runs one day as QC's leader to the
# end (service:qc reads FDSN dataselect), refuses a second while one is active, and an operator can cancel one.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
QC="$BASE/api/qc/v1"
SID=${E2E_NOISE_SID:-FDSN:XX_ST01_00_H_H_Z}
WAIT=${E2E_BACKFILL_WAIT_S:-600}
W=$(mktemp -d /tmp/kalbfill.XXXX)
PASSED=0
trap 'rm -rf "$W"' EXIT

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 1500 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }
json() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d}))' "$W/body" "$1"; }
call() { # call <token> <method> <url> [body] -> status in $CODE, body in $W/body
  local args=(-s -o "$W/body" -w '%{http_code}' -X "$2")
  [[ -n $1 ]] && args+=(-H "Authorization: Bearer $1")
  [[ -n ${4:-} ]] && args+=(-H 'Content-Type: application/json' --data "$4")
  CODE=$(curl "${args[@]}" "$3")
}
expect() { [[ $CODE == "$1" ]] || fail "$2: got $CODE, want $1"; }
session() {
  scripts/local/mfa-signin.py "$BASE/api/iam" -d "{\"email\":\"$1\",\"password\":\"$2\"}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "sign-in of $1"
}
signin() { # signin <email> <password> <audience>
  local user
  user=$(session "$1" "$2")
  [[ ${E2E_SESSION_TOKENS:-} == 1 ]] && { echo "$user"; return; }
  curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" -d "{\"audience\":\"$3\",\"ttl_seconds\":3600}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "token exchange for $1 ($3)"
}

[[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/qc/readyz") == 200 ]] || fail "the qc service is not ready behind the console"
ADMIN=$(signin admin@kaldera.local dev-admin-password-123 stream-health)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123 stream-health)

# Bands
call "$ADMIN" GET "$QC/settings"; expect 200 "the QC tuning"
VERSION=$(json '([s["version"] for s in d["scopes"] if s["scope"] == "default"] or [0])[0]')
ORIGINAL=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(json.dumps(([s["doc"] for s in d["scopes"] if s["scope"] == "default"] or [{}])[0]))' "$W/body")
dup='{"name":"a","min_period_s":1,"max_period_s":2}'
call "$ADMIN" PUT "$QC/settings/default" "{\"version\":$VERSION,\"doc\":{\"noise\":{\"bands\":[$dup,$dup]}},\"note\":\"e2e\"}"
expect 400 "two bands with one name"
call "$ADMIN" PUT "$QC/settings/default" "{\"version\":$VERSION,\"doc\":{\"noise\":{\"bands\":[{\"name\":\"long\",\"min_period_s\":100,\"max_period_s\":300}]}},\"note\":\"e2e\"}"
expect 400 "a band past 256 s"
pass "the tuning refuses duplicate band names and bands off the period grid"

DOC=$(python3 -c 'import json,sys; d=json.loads(sys.argv[1]); d.setdefault("noise", {})["bands"]=[{"name":"e2e-tremor","min_period_s":0.5,"max_period_s":2}]; print(json.dumps(d))' "$ORIGINAL")
call "$ADMIN" PUT "$QC/settings/default" "{\"version\":$VERSION,\"doc\":$DOC,\"note\":\"e2e bands\"}"
expect 200 "a custom band"
NEW=$(json 'd["version"]')
for _ in $(seq 1 15); do
  call "$VIEWER" GET "$QC/qc/noise?hours=1"
  [[ $CODE == 200 && $(json '[b["name"] for b in d["bands"]]') == "['e2e-tremor']" ]] && break
  sleep 2
done
[[ $(json '[b["name"] for b in d["bands"]]') == "['e2e-tremor']" ]] || fail "the noise overview should report the custom band"
pass "a custom band is applied to the noise overview within seconds"
call "$ADMIN" PUT "$QC/settings/default" "{\"version\":$NEW,\"doc\":$ORIGINAL,\"note\":\"e2e restore\"}"
expect 200 "restoring the tuning"

# Backfill
call "" GET "$QC/qc/noise/backfill"; expect 401 "the backfill status without a token"
call "$ADMIN" GET "$QC/qc/noise/backfill"; expect 200 "the backfill status"
[[ $(json 'd["enabled"]') == True ]] || fail "the demo's QC should have the archive configured (QC_FDSNWS_URL, QC_SERVICE_TOKEN_FILE)"
MAX=$(json 'd["max_days"]')
for id in $(json '" ".join(str(j["id"]) for j in d["jobs"] if j["state"] in ("queued","running"))'); do
  call "$ADMIN" POST "$QC/qc/noise/backfill/$id/cancel"
done
call "$VIEWER" POST "$QC/qc/noise/backfill" '{"days":1}'; expect 403 "a viewer starting a backfill"
call "$ADMIN" POST "$QC/qc/noise/backfill" '{"days":0}'; expect 400 "zero days"
call "$ADMIN" POST "$QC/qc/noise/backfill" "{\"days\":$((MAX + 1))}"; expect 400 "more days than the cap"
pass "the backfill refuses a viewer, zero days and more than $MAX days"

call "$ADMIN" POST "$QC/qc/noise/backfill" '{"days":1}'; expect 202 "a one-day backfill"
JOB=$(json 'd["id"]')
[[ $(json 'd["state"]') == queued ]] || fail "a new backfill is queued"
call "$ADMIN" POST "$QC/qc/noise/backfill" '{"days":1}'; expect 409 "a second backfill while one is active"
pass "backfill $JOB queued; a second one is refused while it is active"

deadline=$((SECONDS + WAIT))
while :; do
  call "$ADMIN" GET "$QC/qc/noise/backfill"; expect 200 "the backfill status"
  state=$(json '[j["state"] for j in d["jobs"] if j["id"] == '"$JOB"'][0]')
  [[ $state == done || $state == failed ]] && break
  ((SECONDS < deadline)) || fail "backfill $JOB still $state after ${WAIT}s"
  sleep 10
done
[[ $state == done ]] || fail "backfill $JOB failed: $(json '[j.get("error") for j in d["jobs"] if j["id"] == '"$JOB"'][0]')"
CHANNELS=$(json '[j["channels"] for j in d["jobs"] if j["id"] == '"$JOB"'][0]')
SEGS=$(json '[j["segments"] for j in d["jobs"] if j["id"] == '"$JOB"'][0]')
((CHANNELS > 0)) || fail "the backfill found no seismic channels"
pass "backfill $JOB done: $CHANNELS channels, $SEGS segments stored"

if ((SEGS > 0)); then
  call "$VIEWER" GET "$QC/qc/noise/ppsd?sid=$SID"; expect 200 "the PPSD"
  [[ $(json 'd["summary"]["segments"]') -gt 0 ]] || fail "$SID should have stored hours after the backfill"
  pass "$SID's PPSD reads $(json 'd["summary"]["segments"]') stored hours"
fi

# An operator cancels a queued backfill.
call "$ADMIN" POST "$QC/qc/noise/backfill" '{"days":1}'; expect 202 "a repeated backfill"
AGAIN=$(json 'd["id"]')
call "$ADMIN" POST "$QC/qc/noise/backfill/$AGAIN/cancel"; expect 204 "cancelling a backfill"
call "$ADMIN" POST "$QC/qc/noise/backfill/$AGAIN/cancel"; expect 404 "cancelling it twice"
call "$ADMIN" GET "$QC/qc/noise/backfill"
[[ $(json '[j["state"] for j in d["jobs"] if j["id"] == '"$AGAIN"'][0]') == cancelled ]] || fail "backfill $AGAIN should be cancelled"
pass "an operator cancels a backfill; it stays cancelled"

echo "all $PASSED checks passed"
