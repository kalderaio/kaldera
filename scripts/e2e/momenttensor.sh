#!/usr/bin/env bash
# Moment tensors end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy with real
# sign-ins: who may queue and read runs, an analyst's run on a located event of the volcano (a recent one, or one made
# here with a manual origin under the summit), the run's waveform fits, the moment tensor on the event, and its
# focalMechanism with a momentTensor in the event's QuakeML. An event made here is deleted at the end; the moment
# tensor stays on any existing event it was added to.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/momenttensor/v1"
VOLCANO=${E2E_VOLCANO:-volcano1}
WAIT_S=${E2E_WAIT_S:-600}
W=$(mktemp -d /tmp/kalmt.XXXX)
MADE="" ANALYST="" PASSED=0

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 2000 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }
json() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d}))' "$W/body" "$1"; }

call() { # call <token> <method> <path> [body] -> status in $CODE, body in $W/body
  local tok=$1 method=$2 path=$3 body=${4:-} url
  url=$API$path
  [[ $path == /api/* ]] && url=$BASE$path
  local args=(-s -o "$W/body" -w '%{http_code}' -X "$method")
  [[ -n $tok ]] && args+=(-H "Authorization: Bearer $tok")
  [[ -n $body ]] && args+=(-H 'Content-Type: application/json' --data "$body")
  CODE=$(curl "${args[@]}" "$url")
}
expect() { [[ $CODE == "$1" ]] || fail "$2: got $CODE, want $1"; }

session() {
  scripts/local/mfa-signin.py "$BASE/api/iam" -d "{\"email\":\"$1\",\"password\":\"$2\"}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "sign-in of $1"
}
signin() { # signin <email> <password>: a session token, or one exchanged for the app in E2E_MT_AUDIENCE
  local user
  user=$(session "$1" "$2")
  [[ -z ${E2E_MT_AUDIENCE:-} ]] && { echo "$user"; return; }
  curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" \
    -d "{\"audience\":\"$E2E_MT_AUDIENCE\",\"ttl_seconds\":1800}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "token exchange for $1 ($E2E_MT_AUDIENCE)"
}

cleanup() {
  set +e
  if [[ -n $MADE ]]; then
    call "$ANALYST" GET "/api/events/v1/events/$MADE"
    [[ $CODE == 200 ]] && curl -s -o /dev/null -X DELETE -H "Authorization: Bearer $ANALYST" \
      -H "If-Match: \"$(json 'd["version"]')\"" "$BASE/api/events/v1/events/$MADE"
  fi
  rm -rf "$W"
}
trap cleanup EXIT

for svc in momenttensor events; do
  [[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/$svc/readyz") == 200 ]] || fail "the $svc service is not ready behind the console"
done
pass "the momenttensor and events services are ready behind the console's proxy"

ANALYST=$(signin analyst@kaldera.local dev-analyst-password-123)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123)
pass "analyst and viewer signed in"

# --- A located event: a recent one of the volcano, else one made here with a manual origin under the summit
call "$ANALYST" GET "/api/events/v1/volcanoes"; expect 200 "volcano settings"
cp "$W/body" "$W/volcanoes.json"
START=$(python3 -c 'import datetime as d; print((d.datetime.now(d.timezone.utc) - d.timedelta(hours=6)).strftime("%Y-%m-%dT%H:%M:%SZ"))')
END=$(python3 -c 'import datetime as d; print((d.datetime.now(d.timezone.utc) - d.timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M:%SZ"))')
call "$ANALYST" GET "/api/events/v1/events?volcano=$VOLCANO&start=$START&end=$END&limit=200"; expect 200 "recent events"
EV=$(json 'next((e["id"] for e in d["events"] if e.get("origin") and not e.get("deleted_at")), "")')
if [[ -z $EV ]]; then
  call "$ANALYST" GET "/api/events/v1/event-types"; expect 200 "event types"
  TYPE=$(json '[t["code"] for t in (d if isinstance(d, list) else d.get("types", [])) if t.get("active")][0]')
  read -r T0 LAT LON < <(python3 - "$W/volcanoes.json" "$VOLCANO" <<'PY'
import datetime, json, sys
vs = json.load(open(sys.argv[1]))
vs = vs["volcanoes"] if isinstance(vs, dict) else vs
s = (next(v for v in vs if v["id"] == sys.argv[2]).get("location") or {}).get("summit") or {}
t0 = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0) - datetime.timedelta(minutes=10)
print(t0.strftime("%Y-%m-%dT%H:%M:%SZ"), s.get("lat", s.get("latitude")), s.get("lon", s.get("longitude")))
PY
  )
  call "$ANALYST" POST "/api/events/v1/events" "{\"volcano\":\"$VOLCANO\",\"time\":\"$T0\",\"duration_s\":20,\"type\":\"$TYPE\",\"evaluation_mode\":\"manual\",\"evaluation_status\":\"preliminary\",\"note\":\"e2e-momenttensor\"}"
  expect 201 "analyst makes an event"
  MADE=$(json 'd["id"]') EV=$MADE
  VER=$(json 'd["version"]')
  call "$ANALYST" PUT "/api/events/v1/events/$EV/origin" "{\"based_on_version\":$VER,\"origin\":{\"time\":\"$T0\",\"latitude\":$LAT,\"longitude\":$LON,\"depth_km\":3.0,\"method\":\"manual\",\"evaluation_mode\":\"manual\",\"evaluation_status\":\"preliminary\"},\"arrivals\":[]}"
  expect 200 "a manual origin under the summit"
fi
call "$ANALYST" GET "/api/events/v1/events/$EV"; expect 200 "the event"
ORIGIN=$(json 'd["origin"]["id"]')
pass "event $EV with preferred origin $ORIGIN${MADE:+ (made here)}"

# --- Who may do what
call "" POST /runs "{\"event_id\":\"$EV\"}"; expect 401 "no token"
call "$VIEWER" POST /runs "{\"event_id\":\"$EV\"}"; expect 403 "a viewer queues a run"
call "$VIEWER" GET "/runs?event_id=$EV"; expect 200 "a viewer lists the event's runs"
call "$ANALYST" POST /runs '{"event_id":"no-such-event"}'; expect 404 "an unknown event"
call "$ANALYST" POST /runs "{\"event_id\":\"$EV\",\"band_hz\":[1,0.1]}"; expect 400 "a band upside down"
call "$ANALYST" POST /runs "{\"event_id\":\"$EV\",\"inversion_type\":\"magic\"}"; expect 400 "an unknown inversion type"
pass "viewers read runs; only analysts queue them; bad options are refused"

# --- An analyst's run
call "$ANALYST" POST /runs "{\"event_id\":\"$EV\",\"inversion_type\":\"deviatoric\"}"; expect 202 "analyst queues a run"
RUN=$(json 'd["id"]')
[[ $(json 'd["status"]') == queued && $(json 'd["origin_id"]') == "$ORIGIN" ]] || fail "a queued run of the preferred origin"
deadline=$((SECONDS + WAIT_S))
while :; do
  call "$VIEWER" GET "/runs/$RUN"; expect 200 "the run"
  STATUS=$(json 'd["status"]')
  [[ $STATUS == "done" || $STATUS == "failed" ]] && break
  ((SECONDS < deadline)) || fail "run $RUN still $STATUS after ${WAIT_S}s"
  sleep 5
done
[[ $STATUS == "done" ]] || fail "run $RUN failed: $(json 'd["error"]')"
python3 - "$W/body" <<'PY' || fail "the run's moment tensor and fits"
import json, sys
r = json.load(open(sys.argv[1]))
mt = r["moment_tensor"]
assert r["moment_tensor_id"] and mt["id"] == r["moment_tensor_id"], "moment tensor id"
assert set(mt["tensor"]) == {"mrr", "mtt", "mpp", "mrt", "mrp", "mtp"} and mt["scale"] > 0 and mt["units"] == "N·m"
assert abs(abs(mt["iso"]) + abs(mt["clvd"]) + mt["double_couple"] - 1) < 1e-3, "Vavryčuk fractions"
assert mt["inversion_type"] == "deviatoric" and abs(mt["iso"]) < 1e-6
assert len(mt["stations"]) >= 3 and all(s["sid"].startswith("FDSN:") for s in mt["stations"])
assert r["fits"] and {f["component"] for f in r["fits"]} <= {"Z", "R", "T"}
assert all(len(f["observed"]) == len(f["synthetic"]) > 10 for f in r["fits"])
assert r["benchmark"]["seconds"] > 0
print(f"Mw {mt['mw']}, DC {mt['double_couple']:.2f}, CLVD {mt['clvd']:+.2f}, VR {mt['variance_reduction']}%, "
      f"{len(mt['stations'])} stations, {r['benchmark']['seconds']} s")
PY
pass "run $RUN done with its moment tensor and waveform fits"

# --- On the event
call "$VIEWER" GET "/api/events/v1/events/$EV"; expect 200 "the event"
python3 - "$W/body" "$RUN" "$ORIGIN" <<'PY' || fail "the event's moment tensor"
import json, sys
e, run, origin = json.load(open(sys.argv[1])), sys.argv[2], sys.argv[3]
mine = [m for m in e.get("moment_tensors") or [] if m.get("run_id") == run]
assert len(mine) == 1, "the run's moment tensor on the event"
assert mine[0]["origin_id"] == origin and mine[0]["method"] == "mt-wki-v1"
assert e.get("moment_tensor") and e["moment_tensor"]["id"] == e.get("preferred_moment_tensor_id"), "a preferred one"
PY
pass "the event carries the run's moment tensor"
call "$VIEWER" GET "/api/events/v1/events/$EV/quakeml"; expect 200 "the event's QuakeML"
grep -q "<momentTensor" "$W/body" || fail "QuakeML without a momentTensor"
grep -q "<focalMechanism" "$W/body" || fail "QuakeML without a focalMechanism"
pass "the QuakeML export has the focal mechanism with its moment tensor"

call "$VIEWER" GET "/runs?event_id=$EV"; expect 200 "the event's runs"
[[ $(json "[r['id'] for r in d['runs']][0]") == "$RUN" ]] || fail "the newest run first"
pass "the run is listed for the event"

echo "e2e-momenttensor: $PASSED checks passed"
