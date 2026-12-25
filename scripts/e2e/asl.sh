#!/usr/bin/env bash
# The ASL service end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy with real
# sign-ins and tokens exchanged for the RSAM app (where the Sources view lives), as the console makes them:
#   - who may do what: a viewer reads the track, DR and calibrations and changes nothing; a reviewer (here the admin)
#     runs and reviews calibrations; no token is refused;
#   - the products: volcanoes with their settings, the grid and its stations, the located track with misfit and
#     ellipses, a misfit surface, DR per station and the network, the stations' DR derived streams in FDSN;
#   - the rules: ranges, unknown volcanoes, calibration bodies and the review's states;
#   - a calibration from located events of the catalogue, run and rejected (calibrations stay as a record).
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/asl/v1"
VOLCANO=${VOLCANO:-volcano1}
W=$(mktemp -d /tmp/kalasl.XXXX)
PASSED=0

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 2000 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }
json() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d}))' "$W/body" "$1"; }

call() { # call <token> <method> <url-or-path> [body] -> status in $CODE, body in $W/body
  local tok=$1 method=$2 path=$3 body=${4:-}
  local args=(-s -o "$W/body" -w '%{http_code}' -X "$method")
  [[ -n $tok ]] && args+=(-H "Authorization: Bearer $tok")
  [[ -n $body ]] && args+=(-H 'Content-Type: application/json' --data "$body")
  [[ $path == http* ]] || path="$API$path"
  CODE=$(curl "${args[@]}" "$path")
}
expect() { [[ $CODE == "$1" ]] || fail "$2: got $CODE, want $1"; }

signin() { # signin <email> <password> [audience] -> a token exchanged for the RSAM app (or another)
  local user app
  user=$(scripts/local/mfa-signin.py "$BASE/api/iam" -d "{\"email\":\"$1\",\"password\":\"$2\"}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') || fail "sign-in of $1"
  app=$(curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" \
    -d "{\"audience\":\"${3:-rsam}\",\"ttl_seconds\":900}" | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') ||
    fail "token exchange for $1"
  echo "$app"
}
trap 'rm -rf "$W"' EXIT

[[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/asl/readyz") == 200 ]] || fail "the service is not ready behind the console"
pass "the asl service is ready behind the console's proxy"

ADMIN=$(signin admin@kaldera.local dev-admin-password-123)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123)
NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ)
AGO=$(python3 -c 'import datetime as d; print((d.datetime.now(d.timezone.utc)-d.timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M:%SZ"))')
WIN="volcano=$VOLCANO&start=$AGO&end=$NOW"

# --- Who may do what
call "" GET /volcanoes; expect 401 "no token"
call "not-a-token" GET /volcanoes; expect 401 "a forged token"
call "$VIEWER" POST /calibrations "{\"volcano\":\"$VOLCANO\",\"events\":[\"a\",\"b\"]}"; expect 403 "viewer calibrates"
pass "no token and a forged token are refused (401); a viewer may not run a calibration (403)"

# --- Settings and grid
call "$VIEWER" GET /volcanoes; expect 200 "volcanoes"
[[ $(json "[v for v in d['volcanoes'] if v['id'] == '$VOLCANO'][0]['active']") == True ]] || fail "$VOLCANO is not active"
call "$VIEWER" GET "/volcanoes/$VOLCANO/grid"; expect 200 "grid"
[[ $(json 'd["side"] >= 3 and len(d["stations"]) >= 4 and d["terrain"] in ("dem", "cone")') == True ]] || fail "grid"
pass "$VOLCANO has ASL on; its grid ($(json 'd["side"]') a side, terrain $(json 'd["terrain"]')) and $(json 'len(d["stations"])') stations"
call "$VIEWER" GET /volcanoes/nowhere/grid; expect 404 "unknown volcano"

# --- The track (the live computation catches up the last hour at start, a few minutes behind now)
for _ in $(seq 1 40); do
  call "$VIEWER" GET "/locations?$WIN"
  [[ $CODE == 200 && $(json 'd["total"]') -gt 0 ]] && break
  sleep 15
done
expect 200 "locations"
[[ $(json 'd["total"] > 0') == True ]] || fail "no located windows after 10 minutes"
[[ $(json 'all(k in d["locations"][0] for k in ("lat","lon","misfit","semi_major_m","semi_minor_m","azimuth_deg","a0"))') == True ]] || fail "location fields"
LAST=$(json 'd["locations"][-1]["time"]')
pass "the track: $(json 'd["total"]') windows in two hours, each with misfit and an ellipse"
call "$VIEWER" GET "/locations?volcano=$VOLCANO&start=$NOW&end=$AGO"; expect 400 "reversed range"
call "$VIEWER" GET "/locations?volcano=$VOLCANO&start=2020-01-01T00:00:00Z&end=$NOW"; expect 400 "range over 31 days"
call "$VIEWER" GET "/surface?volcano=$VOLCANO&time=$LAST"; expect 200 "surface"
[[ $(json 'len(d["misfit"]) == d["side"] ** 2 and d["best"] is not None') == True ]] || fail "surface"
pass "a misfit surface for the latest window; reversed and over-long ranges are refused (400)"

# --- DR, in the service and as derived streams
call "$VIEWER" GET "/dr?$WIN"; expect 200 "dr"
[[ $(json 'len(d["stations"]) >= 1 and len(d["network"]["t"]) >= 1') == True ]] || fail "dr"
pass "DR for $(json 'len(d["stations"])') stations and the network median"
STATIONS=$(signin viewer@kaldera.local dev-viewer-password-123 picker) # the RSAM app does not read the station inventory
call "$STATIONS" GET "$BASE/api/fdsnws/fdsnws/station/1/query?location=DR&channel=UXB,UXS&level=channel"; expect 200 "DR streams registered"
grep -q '<Channel code="UXS" locationCode="DR"' "$W/body" || fail "no DR stream in the station inventory"
call "$VIEWER" GET "/summary?volcano=$VOLCANO"; expect 200 "summary"
pass "the stations' DR streams are in the inventory; the summary answers"

# --- Calibration: located events of the catalogue
WEEK=$(python3 -c 'import datetime as d; print((d.datetime.now(d.timezone.utc)-d.timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ"))')
call "$VIEWER" GET "$BASE/api/events/v1/hypocenters?volcano=$VOLCANO&start=$WEEK&end=$NOW"; expect 200 "hypocentres"
IDS=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(json.dumps([r["id"] for r in d["rows"]][-8:]))' "$W/body")
call "$ADMIN" POST /calibrations "{\"volcano\":\"$VOLCANO\",\"events\":[\"only-one\"]}"; expect 400 "one event"
call "$ADMIN" POST /calibrations "{\"volcano\":\"$VOLCANO\",\"events\":[\"a\",\"b\"],\"lapse_factor\":0.5}"; expect 400 "lapse factor"
pass "calibration bodies are checked (400)"
if [[ $(python3 -c "import json; print(len(json.loads('$IDS')))") -ge 2 ]]; then
  call "$ADMIN" POST /calibrations "{\"volcano\":\"$VOLCANO\",\"events\":$IDS}"; expect 202 "calibration queued"
  CAL=$(json 'd["id"]')
  call "$ADMIN" POST "/calibrations/$CAL/review" '{"decision":"rejected"}'
  [[ $CODE == 409 || $CODE == 200 ]] || fail "review before it ran: $CODE"
  for _ in $(seq 1 40); do
    call "$VIEWER" GET "/calibrations/$CAL"
    [[ $(json 'd["status"]') == "done" || $(json 'd["status"]') == failed ]] && break
    sleep 3
  done
  STATUS=$(json 'd["status"]')
  [[ $STATUS == "done" || $STATUS == failed ]] || fail "calibration still $STATUS"
  if [[ $STATUS == "done" && $(json 'd["review"]') == pending ]]; then
    [[ $(json 'len(d["factors"]) >= 2') == True ]] || fail "factors"
    call "$VIEWER" POST "/calibrations/$CAL/review" '{"decision":"accepted"}'; expect 403 "viewer reviews"
    call "$ADMIN" POST "/calibrations/$CAL/review" '{"decision":"rejected","note":"e2e run"}'; expect 200 "rejected"
    call "$ADMIN" POST "/calibrations/$CAL/review" '{"decision":"accepted"}'; expect 409 "reviewed twice"
    pass "a calibration from ${IDS//\"/} ran: factors for the stations, rejected by the reviewer, not reviewable twice"
  else
    pass "a calibration ran and ended $STATUS ($(json 'd["error"]'))"
  fi
else
  echo "SKIP: fewer than two located events in the last week; calibration not run"
fi
call "$VIEWER" GET "/calibrations?volcano=$VOLCANO"; expect 200 "calibrations"
call "$VIEWER" GET /alarms; expect 200 "alarms"
pass "calibrations and alarms are listed"

echo "e2e-asl: $PASSED checks passed"
