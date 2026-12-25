#!/usr/bin/env bash
# Lahar & rain end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy with real
# sign-ins and tokens exchanged for the Lahar app, as the console makes them:
#   - who may do what: a viewer reads everything and changes nothing; an analyst acknowledges, reviews detections and
#     records lahars but neither records warnings nor changes settings; readings come only from a writer service;
#   - settings: a river with its channel and catchment, a place and two flow detectors placed by distance, thresholds;
#   - detection: readings posted as the lahar service's own token, picked up by the detection job, which opens a
#     flow event, measures the front speed between the two detectors and estimates the arrival at the place below;
#   - the alarm: flow, acknowledged with a note, a warning drafted in the real Broadcast service and recorded;
#   - review and the record: reject needs a reason, confirm, the lahar recorded from the detection, the season list;
#   - the rules the service enforces, with their status codes and messages.
# E2E_SESSION_TOKENS=1 uses the sign-in tokens without exchanging them for the app.
# Its river belongs to the volcano id e2e-test-volcano, so the console's sample rivers are untouched. Everything it
# creates is removed: the Broadcast draft, the lahar, and the river with its detection history (the API keeps a
# river that has detections, so that history is deleted in the demo database through docker, container
# $E2E_PG_CONTAINER).
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/lahar/v1"
PG=${E2E_PG_CONTAINER:-kaldera-local-postgres-1}
FEEDER_TOKEN_FILE=${LAHAR_SERVICE_TOKEN_FILE:-.state/demo/lahar.token}
VOLCANO=e2e-test-volcano
W=$(mktemp -d /tmp/kallahar.XXXX)
RIVER="" LAHAR="" DRAFT=""
PASSED=0

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 2000 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }
json() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d}))' "$W/body" "$1"; }

call() { # call <token> <method> <path> [body] -> status in $CODE, body in $W/body
  local tok=$1 method=$2 path=$3 body=${4:-} url
  url=$API$path
  [[ $path == /api/* ]] && url=$BASE$path
  local args=(-s -o "$W/body" -w '%{http_code}' -X "$method" -H "Authorization: Bearer $tok")
  [[ -n $body ]] && args+=(-H 'Content-Type: application/json' --data "$body")
  CODE=$(curl "${args[@]}" "$url")
}
expect() { [[ $CODE == "$1" ]] || fail "$2: got $CODE, want $1"; }
refused() { # refused <status> <message part> <what>
  expect "$1" "$3"
  grep -q "$2" "$W/body" || fail "$3: the error does not say \"$2\""
}

session() {
  scripts/local/mfa-signin.py "$BASE/api/iam" -d "{\"email\":\"$1\",\"password\":\"$2\"}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "sign-in of $1"
}
signin() { # signin <email> <password> -> a token exchanged for the Lahar app
  local user
  user=$(session "$1" "$2")
  [[ ${E2E_SESSION_TOKENS:-} == 1 ]] && { echo "$user"; return; }
  curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" -d '{"audience":"lahar","ttl_seconds":900}' |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "token exchange for $1"
}

cleanup() {
  set +e
  [[ -n $DRAFT ]] && call "$BC_ADMIN" DELETE "/api/broadcast/v1/broadcasts/$DRAFT"
  [[ -n $LAHAR ]] && call "$ADMIN" DELETE "/lahars/$LAHAR"
  if [[ -n $RIVER ]]; then
    docker exec "$PG" psql -q -U lahar -d lahar -c "DELETE FROM lahar_flow_events WHERE river_id = '$RIVER'; DELETE FROM lahar_lahars WHERE river_id = '$RIVER';" >/dev/null 2>&1 ||
      echo "note: could not reach $PG; river $RIVER keeps its detection history" >&2
    call "$ADMIN" DELETE "/rivers/$RIVER"
  fi
  rm -rf "$W"
}
trap cleanup EXIT

iso() { python3 -c 'import datetime,sys; print((datetime.datetime.now(datetime.timezone.utc).replace(second=0, microsecond=0) + datetime.timedelta(minutes=float(sys.argv[1]))).strftime("%Y-%m-%dT%H:%M:%SZ"))' "$1"; }

[[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/lahar/readyz") == 200 ]] || fail "the lahar service is not ready behind the console"
pass "the lahar service is ready behind the console's proxy"
[[ -s $FEEDER_TOKEN_FILE ]] || fail "no lahar service token at $FEEDER_TOKEN_FILE"
FEEDER=$(cat "$FEEDER_TOKEN_FILE")

ADMIN=$(signin admin@kaldera.local dev-admin-password-123)
ANALYST=$(signin analyst@kaldera.local dev-analyst-password-123)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123)
BC_ADMIN=$(session admin@kaldera.local dev-admin-password-123)
RUN=$RANDOM
pass "admin, analyst and viewer signed in with tokens for the Lahar app"

# --- Who may read
call "" GET /overview; expect 401 "no token"
call "$VIEWER" GET "/overview?volcano=volcano1"; expect 200 "viewer reads the overview"
[[ $(json 'len(d["rivers"])') -ge 1 ]] || fail "the demo has sample rivers"
pass "viewer reads the overview: $(json 'len(d["rivers"])') rivers, $(json 'len(d["gauges"])') gauges, $(json 'len(d["detectors"])') detectors"
GAUGE=$(json 'd["gauges"][0]["gauge_id"]')
call "$VIEWER" GET "/rain/series?gauge=$GAUGE&from=$(iso -360)&to=$(iso 0)&step=600"; expect 200 "viewer reads a gauge's rain"
call "$VIEWER" GET "/rain/series?gauge=$GAUGE&from=$(iso -360)&to=$(iso 0)&step=900"; refused 400 "step must be 600 or 3600" "rain series step"
call "$VIEWER" GET "/rain/series?from=$(iso -360)&to=$(iso 0)"; refused 400 "give either gauge or river" "rain series target"
call "$VIEWER" GET "/rain/history?river=$(curl -s -H "Authorization: Bearer $VIEWER" "$API/rivers?volcano=volcano1" | python3 -c 'import json,sys; print(json.load(sys.stdin)["rivers"][0]["id"])')&days=30"; expect 200 "viewer reads a catchment's rain history"
pass "viewer reads rain series and history; bad steps and targets are refused"
call "$VIEWER" GET /lahars; expect 200 "viewer lists lahars"
[[ $(json 'len(d["seasons"])') -ge 1 ]] || fail "the lahar list names its seasons"
call "$VIEWER" GET /flow-events; expect 200 "viewer lists flow events"
pass "viewer lists lahars by season and flow events"

# --- Who may change
call "$VIEWER" POST /rivers '{}'; expect 403 "viewer adds a river"
call "$ANALYST" POST /rivers '{}'; expect 403 "analyst adds a river"
call "$VIEWER" POST /lahars '{}'; expect 403 "viewer records a lahar"
call "$ADMIN" POST /readings '{"readings":[]}'; expect 403 "a person posts readings"
pass "viewer and analyst cannot change settings; readings come only from a writer service"

# --- Settings: a river, a place and two detectors
LINE='[[100.10,-7.50],[100.10,-7.545],[100.10,-7.59],[100.10,-7.635]]'
RING='[[100.08,-7.49],[100.12,-7.49],[100.12,-7.64],[100.08,-7.64],[100.08,-7.49]]'
call "$ADMIN" POST /rivers "{\"display_name\":\"E2E river $RUN\",\"volcano_id\":\"$VOLCANO\",\"channel\":$LINE}"; refused 400 "catchment is required" "river without a catchment"
call "$ADMIN" POST /rivers "{\"display_name\":\"E2E river $RUN\",\"volcano_id\":\"$VOLCANO\",\"channel\":$LINE,\"catchment\":[[100.08,-7.49],[100.12,-7.49],[100.12,-7.64],[100.08,-7.64]]}"; refused 400 "end where it starts" "open catchment ring"
call "$ADMIN" POST /rivers "{\"display_name\":\"E2E river $RUN\",\"volcano_id\":\"$VOLCANO\",\"sector\":\"S\",\"channel\":$LINE,\"catchment\":$RING}"; expect 201 "admin adds a river"
RIVER=$(json 'd["id"]')
call "$ADMIN" POST /rivers "{\"display_name\":\"E2E river $RUN\",\"volcano_id\":\"$VOLCANO\",\"channel\":$LINE,\"catchment\":$RING}"; refused 409 "already exists" "a second river of the same name"
pass "admin adds river $RIVER; a missing catchment, an open ring and a duplicate are refused"
call "$ADMIN" POST /points "{\"river_id\":\"$RIVER\",\"display_name\":\"E2E bridge\",\"kind\":\"bridge\",\"distance_km\":12}"; expect 201 "a place by distance"
POINT=$(json 'd["id"]')
call "$ADMIN" POST /points "{\"river_id\":\"$RIVER\",\"display_name\":\"x\",\"kind\":\"castle\",\"distance_km\":1}"; refused 400 "kind must be one of" "a place of unknown kind"
call "$ADMIN" POST /detectors "{\"river_id\":\"$RIVER\",\"display_name\":\"E2E AFM upper\",\"kind\":\"afm\",\"distance_km\":3}"; expect 201 "upper detector"
UP=$(json 'd["id"]')
call "$ADMIN" POST /detectors "{\"river_id\":\"$RIVER\",\"display_name\":\"E2E AFM lower\",\"kind\":\"afm\",\"distance_km\":6}"; expect 201 "lower detector"
LOW=$(json 'd["id"]')
pass "a bridge at 12 km and detectors at 3 and 6 km are placed along the channel"
call "$ADMIN" GET "/rivers/$RIVER"; expect 200 "read the river"
TH=$(python3 -c 'import json,sys; t=json.load(open(sys.argv[1]))["thresholds"]; t["flow"]={"watch":300,"detection":600,"min_duration_s":120}; print(json.dumps(t))' "$W/body")
BAD=$(python3 -c 'import json,sys; t=json.loads(sys.argv[1]); t["flow"]={"watch":700,"detection":600,"min_duration_s":120}; print(json.dumps(t))' "$TH")
call "$ANALYST" PUT "/rivers/$RIVER/thresholds" "$TH"; expect 403 "analyst changes thresholds"
call "$ADMIN" PUT "/rivers/$RIVER/thresholds" "$BAD"; refused 400 "flow: watch must be below detection" "watch above detection"
call "$ADMIN" PUT "/rivers/$RIVER/thresholds" "$TH"; expect 200 "flow thresholds"
pass "flow thresholds set (detection 600 for 120 s); an inverted pair is refused"

# --- Readings and detection
READINGS=$(python3 - "$UP" "$LOW" <<'EOF'
import datetime, json, sys
up, low = sys.argv[1:]
now = datetime.datetime.now(datetime.timezone.utc).replace(second=0, microsecond=0)
rs = []
for m in range(-12, 0):
    t = now + datetime.timedelta(minutes=m)
    at = t.strftime("%Y-%m-%dT%H:%M:%SZ")
    rs.append({"detector_id": up, "at": at, "value": 950 if -7 <= m <= -3 else 120})
    rs.append({"detector_id": low, "at": at, "value": 900 if -5 <= m <= -1 else 110})
print(json.dumps({"readings": rs}))
EOF
)
call "$FEEDER" POST /readings '{"readings":[{"detector_id":"nope","at":"2026-01-01T00:00:00Z","value":1}]}'; refused 400 "unknown detector:nope" "a reading for an unknown detector"
call "$FEEDER" POST /readings "{\"readings\":[{\"detector_id\":\"$UP\",\"at\":\"$(iso 30)\",\"value\":1}]}"; refused 400 "future" "a reading from the future"
call "$FEEDER" POST /readings "$READINGS"; expect 202 "readings"
[[ $(json 'd["accepted"]') == 24 ]] || fail "24 readings accepted"
pass "the lahar service's token posts 24 detector readings; unknown sources and future times are refused"
call "$VIEWER" GET "/flow/series?detector=$UP&from=$(iso -15)&to=$(iso 0)"; expect 200 "amplitude series"
[[ $(json 'max(v for v in d["values"] if v is not None)') == 950 ]] || fail "the series has the posted peak"
pass "the amplitude series shows the posted peak"

EVENT=""
for _ in $(seq 1 30); do
  call "$VIEWER" GET "/flow-events?river=$RIVER"; expect 200 "flow events of the river"
  EVENT=$(json '(d["events"] or [{}])[0].get("id", "")')
  [[ -n $EVENT && $(json 'len(d["events"][0]["stations"])') == 2 ]] && break
  sleep 3
done
[[ -n $EVENT ]] || fail "the detection job opened no flow event within 90 s"
call "$VIEWER" GET "/flow-events/$EVENT"; expect 200 "the flow event"
[[ $(json 'd["status"]') == pending ]] || fail "a new detection waits for review"
[[ $(json 'len(d["stations"])') == 2 ]] || fail "both detectors saw the flow"
SPEED=$(json 'd["front_speed_ms"]')
[[ $SPEED == 25.0 || $SPEED == 25 ]] || fail "front speed 3 km in 2 min = 25 m/s, got $SPEED"
[[ $(json "[a['point_id'] for a in d['arrivals']]") == "['$POINT']" ]] || fail "an arrival estimate at the bridge"
pass "the detection job opened $EVENT: two detectors, front 25 m/s, arrival at the bridge estimated"

# --- The alarm
call "$VIEWER" GET "/alarms/$RIVER"; expect 200 "the river's alarm"
[[ $(json 'd["state"]') == flow ]] || fail "the river is at flow"
pass "the river's alarm is at flow because of $(json 'd["reasons"][0]["kind"]')"
call "$VIEWER" POST "/alarms/$RIVER/acknowledge" '{"note":"x"}'; expect 403 "viewer acknowledges"
call "$ANALYST" POST "/alarms/$RIVER/acknowledge" '{}'; refused 400 "note is required" "acknowledging without a note"
call "$ANALYST" POST "/alarms/$RIVER/acknowledge" '{"note":"Posts informed, watching the cameras"}'; expect 200 "analyst acknowledges"
[[ $(json 'd["acknowledged"]["by"]') == analyst@kaldera.local ]] || fail "the acknowledgement names the analyst"
call "$ADMIN" POST "/alarms/$RIVER/acknowledge" '{"note":"again"}'; refused 409 "already acknowledged" "acknowledging twice"
pass "analyst acknowledges with a note; without one, by a viewer and a second time are refused"

call "$BC_ADMIN" GET /api/broadcast/v1/templates; expect 200 "Broadcast templates"
call "$BC_ADMIN" POST /api/broadcast/v1/broadcasts "{\"title\":\"Lahar flow: E2E river $RUN\",\"priority\":\"emergency\",\"channels\":[\"whatsapp\"],\"content\":[{\"language\":\"id\",\"whatsapp_body\":\"Uji peringatan lahar, abaikan.\"}]}"; expect 201 "a Broadcast draft"
DRAFT=$(json 'd["id"]')
call "$ANALYST" POST "/alarms/$RIVER/warnings" "{\"broadcast_id\":\"$DRAFT\",\"title\":\"t\"}"; expect 403 "analyst records a warning"
call "$ADMIN" POST "/alarms/$RIVER/warnings" "{\"broadcast_id\":\"$DRAFT\"}"; refused 400 "title is required" "a warning without a title"
call "$ADMIN" POST "/alarms/$RIVER/warnings" "{\"broadcast_id\":\"$DRAFT\",\"title\":\"Lahar flow: E2E river $RUN\"}"; expect 201 "admin records the warning"
call "$VIEWER" GET "/alarms/$RIVER"; expect 200 "the alarm after the warning"
[[ $(json 'd["warnings"][0]["broadcast_id"]') == "$DRAFT" ]] || fail "the alarm lists the warning"
pass "a warning drafted in Broadcast ($DRAFT) is recorded on the alarm; an analyst cannot record one"

# --- Review and the lahar record
call "$VIEWER" POST "/flow-events/$EVENT/confirm" '{}'; expect 403 "viewer confirms"
call "$ANALYST" POST "/flow-events/$EVENT/reject" '{}'; refused 400 "note is required" "rejecting without a reason"
call "$ANALYST" POST "/flow-events/$EVENT/confirm" '{"note":"seen on the camera at the bridge"}'; expect 200 "analyst confirms"
call "$ANALYST" POST "/flow-events/$EVENT/reject" '{"note":"x"}'; refused 409 "already confirmed" "reviewing twice"
pass "analyst confirms the detection; rejecting without a reason and reviewing twice are refused"

STARTED=$(iso -8)
call "$ANALYST" POST /lahars "{\"river_id\":\"$RIVER\",\"started_at\":\"$(iso 90)\"}"; refused 400 "cannot be in the future" "a lahar in the future"
call "$ANALYST" POST /lahars "{\"river_id\":\"$RIVER\",\"started_at\":\"$STARTED\",\"impact\":{\"severity\":\"minor\",\"kinds\":[\"cars\"]}}"; refused 400 "impact.kinds: unknown kind" "an unknown impact"
call "$VIEWER" GET "/flow-events/$EVENT"; expect 200 "the detection to record"
DETECTED=$(json 'd["detected_at"]')
call "$VIEWER" GET "/alarms/$RIVER"; expect 200 "the warnings to record"
WARNINGS=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(json.dumps([{"at": w["at"], "summary": w["title"], "broadcast_id": w["broadcast_id"]} for w in d["warnings"]]))' "$W/body")
call "$ANALYST" POST /lahars "{\"river_id\":\"$RIVER\",\"started_at\":\"$STARTED\",\"flow_event_id\":\"$EVENT\",\"detected_at\":\"$DETECTED\",\"warnings\":$WARNINGS,\"furthest_km\":9,\"impact\":{\"severity\":\"minor\",\"kinds\":[\"sand_mining\"],\"summary\":\"Sand trucks moved out in time.\"}}"; expect 201 "analyst records the lahar"
LAHAR=$(json 'd["id"]')
SEASON=$(json 'd["season"]')
[[ $(json 'd["detected_at"] is not None and d["warnings"][0]["broadcast_id"]') == "$DRAFT" ]] || fail "the lahar keeps the detection time and the warning"
call "$ANALYST" POST /lahars "{\"river_id\":\"$RIVER\",\"started_at\":\"$STARTED\",\"flow_event_id\":\"$EVENT\"}"; refused 409 "already recorded" "recording the detection twice"
call "$VIEWER" GET "/lahars?season=$SEASON&river=$RIVER"; expect 200 "lahars of the season"
[[ $(json 'len(d["lahars"])') == 1 ]] || fail "the season lists the lahar"
pass "lahar $LAHAR recorded from the detection in season $SEASON with its warning; duplicates and bad input refused"
call "$VIEWER" DELETE "/lahars/$LAHAR"; expect 403 "viewer deletes a lahar"
call "$ANALYST" DELETE "/lahars/$LAHAR"; expect 204 "analyst deletes the lahar"
LAHAR=""
call "$ADMIN" DELETE "/rivers/$RIVER"; refused 409 "cannot be deleted" "deleting a river with detections"
call "$ADMIN" DELETE "/detectors/$UP"; refused 409 "set it inactive instead" "deleting a detector that saw a flow"
pass "the river and its detector keep their detection history: deleting them is refused"

echo "e2e-lahar: $PASSED checks passed"
