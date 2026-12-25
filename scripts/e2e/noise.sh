#!/usr/bin/env bash
# Station noise end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy with real
# sign-ins exchanged for the Stations and Stream health apps: the noise overview lists the demo's seismic channels with
# the response the registry holds, /v1/qc/streams carries each one's noise state, a channel's PPSD has the grid, the
# histogram and the time of day, the open hour's PSD appears once QC has taken its first window (about 11 minutes after
# it starts reading a 100 Hz channel), and the tuning refuses invalid noise thresholds.
# A stored hour appears only an hour after QC starts; set E2E_NOISE_SEGMENT=1 to wait for it too (up to 95 minutes).
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
QC="$BASE/api/qc/v1"
SID=${E2E_NOISE_SID:-FDSN:XX_ST01_00_H_H_Z}
WAIT_LIVE=${E2E_NOISE_WAIT_S:-900}
W=$(mktemp -d /tmp/kalnoise.XXXX)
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
utc() { python3 -c 'import datetime,sys; print((datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=float(sys.argv[1]))).strftime("%Y-%m-%dT%H:%M:%SZ"))' "$1"; }

[[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/qc/readyz") == 200 ]] || fail "the qc service is not ready behind the console"
pass "the qc service is ready behind the console's proxy"

VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123 stations)
ADMIN=$(signin admin@kaldera.local dev-admin-password-123 stream-health)

call "" GET "$QC/qc/noise"; expect 401 "the overview without a token"
call "$VIEWER" GET "$QC/qc/noise?hours=0"; expect 400 "hours=0"
call "$VIEWER" GET "$QC/qc/noise/ppsd?sid=nope"; expect 400 "a malformed sid"
call "$VIEWER" GET "$QC/qc/noise/ppsd?sid=$SID&from=$(utc -2400)&to=$(utc 0)"; expect 400 "a period over 92 days"
pass "the noise endpoints refuse no token, bad hours, a bad sid and a long period"

# QC lists a channel once its records arrive; give it a minute after a fresh start.
for _ in $(seq 1 30); do
  call "$VIEWER" GET "$QC/qc/noise?hours=24"
  [[ $CODE == 200 && $(json 'len([c for c in d["channels"] if c["sid"] == "'"$SID"'"])') == 1 ]] && break
  sleep 2
done
expect 200 "the noise overview"
[[ $(json 'len(d["periods"])') == 125 && $(json 'len(d["nlnm"])') == 125 ]] || fail "the grid should have 125 periods with the NLNM"
[[ $(json 'round(d["nlnm"][d["periods"].index(1.0)], 1)') == -166.4 ]] || fail "the NLNM at 1 s should be Peterson's -166.4 dB"
[[ $(json '[c["response"] for c in d["channels"] if c["sid"] == "'"$SID"'"][0]') == full ]] || fail "$SID should be corrected with its full response"
[[ $(json 'all(c["response"] in ("full","sensitivity","none") for c in d["channels"])') == True ]] || fail "every channel is marked with what it is corrected with"
[[ $(json 'any("_RS_" in c["sid"] or "_L_O_G" in c["sid"] for c in d["channels"])') == False ]] || fail "derived and log streams are not seismic channels"
pass "the overview lists $(json 'len(d["channels"])') seismic channels, $SID with its full response"

call "$VIEWER" GET "$QC/qc/streams"; expect 200 "the QC streams"
[[ $(json '[s.get("noise",{}).get("response") for s in d["streams"] if s["sid"] == "'"$SID"'"][0]') == full ]] || fail "/v1/qc/streams should carry $SID's noise state"
pass "/v1/qc/streams carries the noise state that health and the twin read"

call "$VIEWER" GET "$QC/qc/noise/ppsd?sid=$SID"; expect 200 "the PPSD"
[[ $(json 'len(d["histogram"])') == 125 && $(json 'len(d["time_of_day"])') == 48 ]] || fail "the PPSD needs a histogram per period and 48 half hours"
[[ $(json '[b["name"] for b in d["bands"]]') == "['cultural', 'microseism-secondary', 'microseism-primary']" ]] || fail "the default bands"
pass "the PPSD has the histogram, time of day and bands ($(json 'd["summary"]["segments"]') stored hours)"

echo "waiting up to ${WAIT_LIVE}s for the open hour's PSD of $SID"
deadline=$((SECONDS + WAIT_LIVE))
until call "$VIEWER" GET "$QC/qc/noise/ppsd?sid=$SID" && [[ $CODE == 200 ]] && [[ $(json '(d["live"] or {}).get("windows", 0) > 0 or d["summary"]["segments"] > 0') == True ]]; do
  ((SECONDS < deadline)) || fail "no PSD for $SID within ${WAIT_LIVE}s"
  sleep 20
done
if [[ $(json 'd["live"] is not None') == True ]]; then
  level=$(json '[v for v, p in zip(d["live"]["db"], d["periods"]) if v is not None and abs(p - 1) < 0.05][0]')
  python3 -c 'import sys; v=float(sys.argv[1]); sys.exit(0 if -220 < v < -40 else 1)' "$level" || fail "the open hour reads $level dB at 1 s, outside any seismic range"
  pass "the open hour's PSD of $SID: $(json 'd["live"]["windows"]') windows, $level dB at 1 s"
else
  pass "$SID already has stored hours"
fi

if [[ ${E2E_NOISE_SEGMENT:-} == 1 ]]; then
  deadline=$((SECONDS + 95 * 60))
  until call "$VIEWER" GET "$QC/qc/noise/ppsd?sid=$SID" && [[ $(json 'd["summary"]["segments"]') -gt 0 ]]; do
    ((SECONDS < deadline)) || fail "no stored hour for $SID within 95 minutes"
    sleep 60
  done
  [[ $(json 'd["summary"]["nlnm_distance_db"] is not None') == True ]] || fail "a stored hour gives a distance from the NLNM"
  pass "a stored hour: $(json 'd["summary"]["nlnm_distance_db"]') dB above the NLNM"
fi

call "$ADMIN" GET "$QC/settings"; expect 200 "the QC tuning"
VERSION=$(json '([s["version"] for s in d["scopes"] if s["scope"] == "default"] or [0])[0]')
call "$ADMIN" PUT "$QC/settings/default" "{\"version\":$VERSION,\"doc\":{\"noise\":{\"dead_below_nlnm_pct\":150}},\"note\":\"e2e\"}"
expect 400 "a dead threshold over 100%"
grep -q "dead_below_nlnm_pct" "$W/body" || fail "the refusal should name noise.dead_below_nlnm_pct"
pass "the tuning refuses a noise threshold over 100%"

echo "all $PASSED checks passed"
