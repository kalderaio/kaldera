#!/usr/bin/env bash
# Alarms & on-call end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy with real
# sign-ins and tokens exchanged for the Alarms app, as the console makes them:
#   - who may do what: a viewer reads alarms and the rota but neither responds nor changes settings;
#   - a team with a rotation (analyst on duty, admin as duty head) and a ladder that escalates after 30 s, and a
#     routing rule for one river;
#   - a real condition: a river in the lahar service sees a flow (readings posted as the lahar service's own
#     token), lahar raises its alarm, and the alarms service picks it up from lahar, routes it to the analyst and
#     pages them through the real Broadcast service;
#   - nobody acknowledges, so the ladder pages the duty head; the analyst then acknowledges, which stops it;
#   - shelving with a reason and expiry, unshelving and resolving with a note on an alarm raised by hand;
#   - the river is removed in lahar and the alarm clears by itself.
# E2E_SESSION_TOKENS=1 uses the sign-in tokens without exchanging them for the app. The demo runs the alarms service
# with a 5 s tick and a 15 s poll. Its river belongs to the volcano id e2e-test-volcano; the team, the rule, the river
# and its detection history are removed at the end (the history through docker, container $E2E_PG_CONTAINER).
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/alarms/v1"
LAHAR="$BASE/api/lahar/v1"
PG=${E2E_PG_CONTAINER:-kaldera-local-postgres-1}
FEEDER_TOKEN_FILE=${LAHAR_SERVICE_TOKEN_FILE:-.state/demo/lahar.token}
VOLCANO=e2e-test-volcano
W=$(mktemp -d /tmp/kalalarms.XXXX)
TEAM="" RULE="" RIVER="" MANUAL=""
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
  for try in 1 2 3; do # the authorization check can time out on a loaded demo: try again rather than fail
    CODE=$(curl "${args[@]}" "$url")
    [[ $CODE == 503 ]] && grep -q "authorization unavailable" "$W/body" && { sleep 2; continue; }
    break
  done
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
signin() { # signin <email> <password> <audience>
  local user
  user=$(session "$1" "$2")
  [[ ${E2E_SESSION_TOKENS:-} == 1 ]] && { echo "$user"; return; }
  curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" -d "{\"audience\":\"$3\",\"ttl_seconds\":900}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "token exchange for $1"
}

cleanup() {
  set +e
  [[ -n $MANUAL ]] && call "$ADMIN" POST "/alarms/$MANUAL/resolve" '{"note":"end to end test cleanup"}'
  if [[ -n $RIVER && -z ${RIVER_DELETED:-} ]]; then
    docker exec "$PG" psql -q -U lahar -d lahar -c "DELETE FROM lahar_flow_events WHERE river_id = '$RIVER'; DELETE FROM lahar_lahars WHERE river_id = '$RIVER';" >/dev/null 2>&1 ||
      echo "note: could not reach $PG; river $RIVER keeps its detection history" >&2
    call "$LAHAR_ADMIN" DELETE "/api/lahar/v1/rivers/$RIVER"
  fi
  [[ -n $RULE ]] && call "$ADMIN" DELETE "/rules/$RULE"
  [[ -n $TEAM ]] && call "$ADMIN" DELETE "/teams/$TEAM"
  rm -rf "$W"
}
trap cleanup EXIT

iso() { python3 -c 'import datetime,sys; print((datetime.datetime.now(datetime.timezone.utc).replace(second=0, microsecond=0) + datetime.timedelta(minutes=float(sys.argv[1]))).strftime("%Y-%m-%dT%H:%M:%SZ"))' "$1"; }
alarm_of_river() { # the river's alarm, from every alarm of the lahar source -> its JSON in $W/body, id in $ALARM
  call "$VIEWER" GET "/alarms?state=all&source=lahar&limit=500"
  [[ $CODE == 200 ]] || { echo '{"alarms":[]}' >"$W/body"; }
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); a=[x for x in d["alarms"] if x["subject"]["id"]==sys.argv[2]]; json.dump(a[0] if a else {}, open(sys.argv[1],"w"))' "$W/body" "$RIVER"
  ALARM=$(json 'd.get("id", "")')
}

for svc in alarms lahar broadcast; do
  [[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/$svc/readyz") == 200 ]] || fail "the $svc service is not ready behind the console"
done
pass "the alarms, lahar and broadcast services are ready behind the console's proxy"
[[ -s $FEEDER_TOKEN_FILE ]] || fail "no lahar service token at $FEEDER_TOKEN_FILE"
FEEDER=$(cat "$FEEDER_TOKEN_FILE")

ADMIN=$(signin admin@kaldera.local dev-admin-password-123 alarms)
ANALYST=$(signin analyst@kaldera.local dev-analyst-password-123 alarms)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123 alarms)
LAHAR_ADMIN=$(signin admin@kaldera.local dev-admin-password-123 lahar)
BC_ADMIN=$(session admin@kaldera.local dev-admin-password-123)
RUN=$RANDOM
pass "admin, analyst and viewer signed in with tokens for the Alarms app"

# --- Who may read and change
call "" GET /summary; expect 401 "no token"
call "$VIEWER" GET /summary; expect 200 "viewer reads the summary"
call "$VIEWER" GET /teams; expect 200 "viewer reads the teams"
call "$VIEWER" GET /rota; expect 200 "viewer reads the rota"
call "$VIEWER" GET "/analytics?days=7"; expect 200 "viewer reads the analytics"
call "$VIEWER" POST /alarms '{"title":"x","severity":"low"}'; expect 403 "viewer raises an alarm"
call "$VIEWER" POST /teams '{}'; expect 403 "viewer adds a team"
call "$ANALYST" POST /teams '{}'; expect 403 "analyst adds a team"
call "$ANALYST" POST /signals '{}'; expect 403 "a person posts a service signal"
pass "viewer reads the summary, rota and analytics; viewer and analyst cannot change settings; signals come only from services"

# --- A team on duty and a rule that routes one river to it
ANCHOR=$(iso -60)
TEAM_BODY="{\"display_name\":\"E2E team $RUN\",\"description\":\"end to end test\",\"members\":[{\"email\":\"analyst@kaldera.local\",\"display_name\":\"Ana Analyst\"},{\"email\":\"admin@kaldera.local\",\"display_name\":\"Administrator\"}],\"head\":\"admin@kaldera.local\",\"rotation\":{\"anchor\":\"$ANCHOR\",\"shift_hours\":4,\"order\":[\"analyst@kaldera.local\",\"admin@kaldera.local\"]},\"escalation\":[{\"after_minutes\":0,\"target\":\"primary\"},{\"after_minutes\":0.5,\"target\":\"head\"}],\"channels\":[\"email\"]}"
BAD=${TEAM_BODY/\"shift_hours\":4/\"shift_hours\":5}
call "$ADMIN" POST /teams "$BAD"; refused 400 "shift_hours" "a shift of 5 hours"
BAD=${TEAM_BODY/\{\"after_minutes\":0.5,\"target\":\"head\"\}/\{\"after_minutes\":0,\"target\":\"head\"\}}
call "$ADMIN" POST /teams "$BAD"; refused 400 "escalation" "two levels at the same time"
call "$ADMIN" POST /teams "$TEAM_BODY"; expect 201 "admin adds a team"
TEAM=$(json 'd["id"]')
[[ $(json 'd["on_duty"]["primary"]') == analyst@kaldera.local ]] || fail "the analyst is on duty in the first shift"
[[ $(json 'd["on_duty"]["head"]') == admin@kaldera.local ]] || fail "the admin is duty head"
[[ $(json 'd["next_handover"]["to"]') == admin@kaldera.local ]] || fail "the next handover goes to the admin"
pass "team $TEAM: analyst on duty now, admin as duty head and next on shift; a bad shift length and a flat ladder are refused"

# --- A river in lahar that sees a flow
LINE='[[100.10,-7.50],[100.10,-7.545],[100.10,-7.59],[100.10,-7.635]]'
RING='[[100.08,-7.49],[100.12,-7.49],[100.12,-7.64],[100.08,-7.64],[100.08,-7.49]]'
call "$LAHAR_ADMIN" POST /api/lahar/v1/rivers "{\"display_name\":\"E2E alarm river $RUN\",\"volcano_id\":\"$VOLCANO\",\"sector\":\"S\",\"channel\":$LINE,\"catchment\":$RING}"; expect 201 "a river in lahar"
RIVER=$(json 'd["id"]')
call "$ADMIN" POST /rules "{\"display_name\":\"E2E river $RUN\",\"order\":1,\"sources\":[\"lahar\"],\"subject_kinds\":[],\"subject_ids\":[\"$RIVER\"],\"min_severity\":\"low\",\"team_id\":\"nope\",\"notify\":true}"; refused 400 "does not exist" "a rule to an unknown team"
call "$ADMIN" POST /rules "{\"display_name\":\"E2E river $RUN\",\"order\":1,\"sources\":[\"lahar\"],\"subject_kinds\":[],\"subject_ids\":[\"$RIVER\"],\"min_severity\":\"low\",\"team_id\":\"$TEAM\",\"notify\":true}"; expect 201 "a rule for the river"
RULE=$(json 'd["id"]')
call "$ADMIN" DELETE "/teams/$TEAM"; refused 409 "rule" "deleting a team a rule routes to"
pass "river $RIVER added in lahar; rule $RULE routes its alarms to the team; the team cannot be deleted while routed to"

call "$LAHAR_ADMIN" POST /api/lahar/v1/detectors "{\"river_id\":\"$RIVER\",\"display_name\":\"E2E AFM upper\",\"kind\":\"afm\",\"distance_km\":3}"; expect 201 "upper detector"
UP=$(json 'd["id"]')
call "$LAHAR_ADMIN" POST /api/lahar/v1/detectors "{\"river_id\":\"$RIVER\",\"display_name\":\"E2E AFM lower\",\"kind\":\"afm\",\"distance_km\":6}"; expect 201 "lower detector"
LOW=$(json 'd["id"]')
call "$LAHAR_ADMIN" GET "/api/lahar/v1/rivers/$RIVER"; expect 200 "read the river"
TH=$(python3 -c 'import json,sys; t=json.load(open(sys.argv[1]))["thresholds"]; t["flow"]={"watch":300,"detection":600,"min_duration_s":120}; print(json.dumps(t))' "$W/body")
call "$LAHAR_ADMIN" PUT "/api/lahar/v1/rivers/$RIVER/thresholds" "$TH"; expect 200 "flow thresholds"
READINGS=$(python3 - "$UP" "$LOW" <<'EOF'
import datetime, json, sys
up, low = sys.argv[1:]
now = datetime.datetime.now(datetime.timezone.utc).replace(second=0, microsecond=0)
rs = []
for m in range(-12, 0):
    at = (now + datetime.timedelta(minutes=m)).strftime("%Y-%m-%dT%H:%M:%SZ")
    rs.append({"detector_id": up, "at": at, "value": 950 if -7 <= m <= -3 else 120})
    rs.append({"detector_id": low, "at": at, "value": 900 if -5 <= m <= -1 else 110})
print(json.dumps({"readings": rs}))
EOF
)
call "$FEEDER" POST /api/lahar/v1/readings "$READINGS"; expect 202 "detector readings"
for _ in $(seq 1 40); do
  call "$LAHAR_ADMIN" GET "/api/lahar/v1/alarms/$RIVER"
  [[ $CODE == 200 && $(json 'd["state"]') == flow ]] && break
  sleep 3
done
[[ $(json 'd["state"]') == flow ]] || fail "lahar did not raise flow on the river within 120 s"
pass "two detectors saw a flow; lahar's own alarm for the river is at flow (lahar keeps its thresholds)"

# --- The alarm arrives, is routed and paged
ALARM=""
for _ in $(seq 1 30); do
  alarm_of_river
  [[ -n $ALARM && $(json 'len(d["steps"])') -ge 1 && $(json 'd["steps"][0]["status"]') != sending ]] && break
  sleep 2
done
[[ -n $ALARM ]] || fail "the alarms service did not pick up the river's flow within 60 s"
[[ $(json 'd["severity"]') == critical ]] || fail "a flow is critical, got $(json 'd["severity"]')"
[[ $(json 'd["state"]') == raised ]] || fail "the alarm is raised"
[[ $(json 'd["team_id"]') == "$TEAM" && $(json 'd["rule_id"]') == "$RULE" ]] || fail "routed by the e2e rule to the e2e team"
[[ $(json 'd["assignee"]') == analyst@kaldera.local ]] || fail "assigned to the analyst on duty"
[[ $(json 'd["steps"][0]["email"]') == analyst@kaldera.local ]] || fail "the first page goes to the analyst"
[[ $(json 'd["steps"][0]["status"]') == sent ]] || fail "the first page was sent, got $(json 'd["steps"][0]["status"]'): $(json 'd["steps"][0]["detail"]')"
PAGE=$(json 'd["steps"][0]["broadcast_id"]')
NAME=$(json 'd["name"]')
pass "alarm $ALARM: critical, raised from lahar, routed to the team and assigned to the analyst on duty, paged ($PAGE)"

call "$BC_ADMIN" GET "/api/broadcast/v1/broadcasts/$PAGE"; expect 200 "the page in Broadcast"
[[ $(json 'd["page"]["ref"]') == "$NAME" ]] || fail "the Broadcast page refers to the alarm"
[[ $(json 'd["status"]') =~ ^(sending|sent)$ && $(json 'd["submitted_at"]') == None && $(json 'd["recipient_count"]') == 1 ]] || fail "a page is sent at once to one person without approval, got $(json 'd["status"]')"
grep -q "Acknowledge" "$W/body" || fail "the page says where to acknowledge"
pass "Broadcast sent the page to the analyst at once, without approval, referring to the alarm"

call "$VIEWER" POST "/alarms/$ALARM/acknowledge" '{"note":"x"}'; expect 403 "viewer acknowledges"
call "$ANALYST" GET "/alarms?state=active&mine=true"; expect 200 "the analyst's alarms"
[[ $(json "any(a['id']=='$ALARM' for a in d['alarms'])") == True ]] || fail "the alarm is among the analyst's (the bell's list)"
pass "the alarm is in the analyst's own list, which the bell shows; a viewer cannot acknowledge"

# --- Nobody acknowledges: the ladder pages the duty head
for _ in $(seq 1 30); do
  alarm_of_river
  [[ $(json 'len(d["steps"])') -ge 2 && $(json 'd["steps"][1]["status"]') != sending ]] && break
  sleep 2
done
[[ $(json 'len(d["steps"])') -ge 2 ]] || fail "the ladder did not escalate within 60 s"
[[ $(json 'd["steps"][1]["email"]') == admin@kaldera.local && $(json 'd["steps"][1]["target"]') == head ]] || fail "level 2 pages the duty head"
[[ $(json 'd["steps"][1]["status"]') == sent ]] || fail "the escalation page was sent, got $(json 'd["steps"][1]["status"]')"
[[ $(json 'd["assignee"]') == admin@kaldera.local ]] || fail "the escalated alarm is assigned to the duty head"
[[ $(json '[e["kind"] for e in d["timeline"]].count("escalated")') == 1 ]] || fail "the timeline records the escalation"
pass "not acknowledged after 30 s: the ladder escalated to the duty head and paged them"

# --- Acknowledged: the ladder stops
call "$ANALYST" POST "/alarms/$ALARM/acknowledge" '{"note":"On it: watching the river cameras"}'; expect 200 "analyst acknowledges"
[[ $(json 'd["state"]') == acknowledged && $(json 'd["acknowledged_by"]') == analyst@kaldera.local ]] || fail "acknowledged by the analyst"
[[ $(json '[r["state"] for r in d["ladder"]]') == "['reached', 'reached']" ]] || fail "both rungs reached, none waiting"
call "$ADMIN" POST "/alarms/$ALARM/acknowledge" '{}'; expect 409 "acknowledging twice"
pass "the analyst acknowledges; a second acknowledgement is refused"

# --- An alarm raised by hand: shelve, unshelve, resolve
call "$ANALYST" POST /alarms '{"title":"E2E vault door open","severity":"low","detail":"end to end test"}'; expect 201 "analyst raises an alarm"
MANUAL=$(json 'd["id"]')
call "$ANALYST" POST "/alarms/$MANUAL/shelve" '{"minutes":30}'; refused 400 "reason" "shelving without a reason"
call "$ANALYST" POST "/alarms/$MANUAL/shelve" '{"minutes":2,"reason":"x"}'; refused 400 "minutes" "shelving for 2 minutes"
call "$ANALYST" POST "/alarms/$MANUAL/shelve" '{"minutes":30,"reason":"Field team on the way"}'; expect 200 "shelve for 30 minutes"
[[ $(json 'd["shelved"]') == True && -n $(json 'd["shelf"]["until"]') ]] || fail "shelved with an expiry"
call "$VIEWER" GET "/alarms?state=shelved"; expect 200 "shelved alarms"
[[ $(json "any(a['id']=='$MANUAL' for a in d['alarms'])") == True ]] || fail "the shelved list has it"
call "$ANALYST" POST "/alarms/$MANUAL/unshelve" '{"note":"back"}'; expect 200 "unshelve"
call "$ANALYST" POST "/alarms/$MANUAL/resolve" '{}'; refused 400 "note" "resolving without a note"
call "$ANALYST" POST "/alarms/$MANUAL/resolve" '{"note":"Door closed by the field team"}'; expect 200 "resolve"
[[ $(json 'd["state"]') == resolved ]] || fail "resolved"
[[ $(json '[k for k in [e["kind"] for e in d["timeline"]] if k in ("shelved", "unshelved", "resolved")]') == "['shelved', 'unshelved', 'resolved']" ]] || fail "the timeline records shelve, unshelve and resolve"
MANUAL=""
pass "an alarm raised by hand is shelved with a reason and an expiry, unshelved and resolved with a note"

# --- The condition goes away: the alarm clears by itself
docker exec "$PG" psql -q -U lahar -d lahar -c "DELETE FROM lahar_flow_events WHERE river_id = '$RIVER'; DELETE FROM lahar_lahars WHERE river_id = '$RIVER';" >/dev/null 2>&1 || fail "could not reach $PG to clear the river's detections"
call "$LAHAR_ADMIN" DELETE "/api/lahar/v1/rivers/$RIVER"; expect 204 "remove the river from lahar"
RIVER_DELETED=1
for _ in $(seq 1 30); do
  alarm_of_river
  [[ $(json 'd["state"]') == cleared ]] && break
  sleep 2
done
[[ $(json 'd["state"]') == cleared && $(json 'd["active"]') == False ]] || fail "the alarm did not clear when lahar stopped reporting the river"
pass "lahar no longer reports the river: the alarm cleared by itself"

call "$VIEWER" GET "/analytics?days=1"; expect 200 "analytics"
[[ $(json 'd["total"]') -ge 1 ]] || fail "the analytics count today's alarms"
pass "analytics count today's alarms ($(json 'd["total"]'))"

echo "e2e-alarms: $PASSED checks passed"
