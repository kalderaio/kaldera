#!/usr/bin/env bash
# The deformation service end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy with
# real sign-ins and tokens exchanged for the Deformation app, as the console makes them:
#   - who may do what: a viewer reads every product and changes nothing, an analyst annotates, records EDM
#     measurements and runs models, only a reviewer (here the admin) chooses the preferred model; no token is refused;
#   - the products: stations, a series with its quality and fit, velocities, baselines, tilt, EDM lines, the summary;
#   - the rules: windows, references, a step event that changes every fit at once and the clash it refuses, the EDM
#     checks (0.5 m, one per minute), a model run, its protection while preferred;
#   - provenance: the demo's solutions say they are simulated;
#   - each volcano's own events, model runs and tiltmeters (?volcano=).
# Everything it creates is removed at the end.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/deformation/v1"
W=$(mktemp -d /tmp/kaldeformation.XXXX)
EVENTS=() MEASUREMENTS=() MODELS=() PREFERRED=""
PASSED=0

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 2000 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }
json() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d}))' "$W/body" "$1"; }

call() { # call <token> <method> <path> [body] -> status in $CODE, body in $W/body
  local tok=$1 method=$2 path=$3 body=${4:-}
  local args=(-s -o "$W/body" -w '%{http_code}' -X "$method")
  [[ -n $tok ]] && args+=(-H "Authorization: Bearer $tok")
  [[ -n $body ]] && args+=(-H 'Content-Type: application/json' --data "$body")
  CODE=$(curl "${args[@]}" "$API$path")
}
expect() { [[ $CODE == "$1" ]] || fail "$2: got $CODE, want $1"; }

signin() { # signin <email> <password> -> a token exchanged for the Deformation app
  local user app
  user=$(scripts/local/mfa-signin.py "$BASE/api/iam" -d "{\"email\":\"$1\",\"password\":\"$2\"}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') || fail "sign-in of $1"
  app=$(curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" \
    -d '{"audience":"deformation","ttl_seconds":900}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') ||
    fail "token exchange for $1"
  echo "$app"
}

cleanup() {
  set +e
  [[ -n $PREFERRED ]] && call "$ADMIN" POST "/models/$PREFERRED/prefer"
  for id in ${MODELS[@]+"${MODELS[@]}"}; do call "$ADMIN" DELETE "/models/$id"; done
  for m in ${MEASUREMENTS[@]+"${MEASUREMENTS[@]}"}; do call "$ADMIN" DELETE "/edm/lines/$m"; done
  for id in ${EVENTS[@]+"${EVENTS[@]}"}; do call "$ADMIN" DELETE "/events/$id"; done
  rm -rf "$W"
}
trap cleanup EXIT

[[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/deformation/readyz") == 200 ]] || fail "the service is not ready behind the console"
pass "the deformation service is ready behind the console's proxy"

ADMIN=$(signin admin@kaldera.local dev-admin-password-123)
ANALYST=$(signin analyst@kaldera.local dev-analyst-password-123)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123)
TO=$(date -u +%Y-%m-%dT%H:%M:%SZ)
FROM=$(python3 -c 'import datetime as d; print((d.datetime.now(d.timezone.utc)-d.timedelta(days=180)).strftime("%Y-%m-%dT%H:%M:%SZ"))')
WIN="from=$FROM&to=$TO"

# --- Who may do what
call "" GET /stations; expect 401 "no token"
call "not-a-token" GET /stations; expect 401 "a forged token"
pass "no token and a forged token are refused (401)"
call "$VIEWER" GET /stations; expect 200 "viewer reads the network"
[[ $(json 'len(d["stations"])') -ge 3 ]] || fail "too few stations"
[[ $(json 'd["stations"][0]["name"].startswith("//deformation.openkaldera.org/stations/")') == True ]] || fail "resource names"
pass "a viewer reads the network; every station carries its resource name"
call "$VIEWER" POST /events '{"kind":"other","at":"2026-01-01T00:00:00Z","title":"viewer"}'; expect 403 "viewer annotates"
call "$VIEWER" POST /edm/lines/cha-rf1/measurements '{"measured_at":"2026-01-01T00:00:00Z","distance_m":1}'; expect 403 "viewer records"
call "$VIEWER" POST /models "{\"from\":\"$FROM\",\"to\":\"$TO\"}"; expect 403 "viewer runs a model"
pass "a viewer may not annotate, record or run models (403)"

# --- Products
call "$VIEWER" GET "/solutions?station=ST01&$WIN"; expect 200 "a series"
[[ $(json 'len(d["t"]) == len(d["e"]) == len(d["fitted_u"]) == len(d["fix_rate"]) > 100') == True ]] || fail "parallel arrays"
[[ $(json 'd["processing"]["simulated"] and d["processing"]["engine"] == "simulation"') == True ]] || fail "provenance"
[[ $(json 'd["product"][-1] == "rapid" and d["product"][0] == "final"') == True ]] || fail "rapid then final"
pass "ST01's series: positions, sigmas, quality and fitted trajectory, rapid then final, flagged as simulated"
call "$VIEWER" GET "/solutions?station=ST01&$WIN&reference=IGS20&remove=trend,seasonal"; expect 200 "global frame, detrended"
[[ $(json 'd["removed"]') == "['trend', 'seasonal']" ]] || fail "removed parts"
call "$VIEWER" GET "/solutions?station=ST01&reference=NOPE"; expect 400 "unknown reference"
call "$VIEWER" GET "/solutions?station=ST99"; expect 404 "unknown station"
call "$VIEWER" GET "/solutions?station=ST01&from=2020-01-01T00:00:00Z&to=$TO"; expect 400 "a window too long"
pass "references, removal and windows: IGS20 and parts taken out; unknown reference 400, unknown station 404, long window 400"
call "$VIEWER" GET "/velocities?$WIN"; expect 200 "velocities"
[[ $(json '{"station": "REF1", "reason": "reference_station"} in d["skipped"] and len(d["velocities"]) >= 3') == True ]] || fail "velocities"
call "$VIEWER" GET "/baselines?$WIN"; expect 200 "baselines"
BL=$(json 'd["baselines"][0]["id"]')
call "$VIEWER" GET "/baselines/$BL/series?$WIN"; expect 200 "a baseline series"
[[ $(json 'd["dl"][0] == 0') == True ]] || fail "baseline series starts at zero"
pass "velocities (the reference skipped), baselines and the $BL series"
call "$VIEWER" GET /tilt/stations; expect 200 "tiltmeters"
[[ $(json 'd["stations"][0]["temperature_coefficient"] > 0') == True ]] || fail "temperature coefficient"
call "$VIEWER" GET "/tilt/series?station=ST01&$WIN"; expect 200 "tilt"
call "$VIEWER" GET "/edm/lines?$WIN"; expect 200 "EDM lines"
call "$VIEWER" GET "/summary?$WIN"; expect 200 "summary"
STATE=$(json 'd["state"]')
pass "tilt with its fitted temperature coefficient, EDM lines, and the summary: the volcano is $STATE"

# --- Events change every fit at once
call "$VIEWER" GET "/solutions?station=ST02&$WIN"
STEPS_BEFORE=$(json 'len(d["steps"])')
AT=$(python3 -c 'import datetime as d; print((d.datetime.now(d.timezone.utc)-d.timedelta(days=50)).strftime("%Y-%m-%dT06:00:00Z"))')
call "$ANALYST" POST /events "{\"kind\":\"antenna_change\",\"at\":\"$AT\",\"title\":\"e2e radome $RANDOM\",\"stations\":[\"ST02\"],\"step\":true}"
expect 201 "analyst records a step event"
EV=$(json 'd["id"]'); EVENTS+=("$EV")
[[ $(json 'd["created_by"]') == analyst@kaldera.local ]] || fail "created_by is the caller"
call "$VIEWER" GET "/solutions?station=ST02&$WIN"
[[ $(json "len(d['steps'])") -gt $STEPS_BEFORE ]] || fail "the new offset is not in the fit"
pass "an analyst's step event is in ST02's fit at once (created_by is the caller)"
call "$ANALYST" POST /events "{\"kind\":\"maintenance\",\"at\":\"${AT/06:00/09:00}\",\"title\":\"e2e clash\",\"stations\":[\"ST02\"],\"step\":true}"
expect 409 "a second step on the same day"
call "$ANALYST" POST /events '{"kind":"other","at":"2999-01-01T00:00:00Z","title":"future"}'; expect 400 "future"
call "$ANALYST" PATCH "/events/$EV" '{"notes":"checked by e2e"}'; expect 200 "patch"
call "$ANALYST" DELETE "/events/$EV"; expect 204 "delete"; EVENTS=()
call "$VIEWER" GET "/solutions?station=ST02&$WIN"
[[ $(json "len(d['steps'])") -eq $STEPS_BEFORE ]] || fail "the deleted offset is still in the fit"
pass "a second offset on the same day is refused (409), a future one too (400); edit and delete take the offset out"

# --- EDM
LONG=$(python3 -c 'import datetime as d; print((d.datetime.now(d.timezone.utc)-d.timedelta(days=1000)).strftime("%Y-%m-%dT%H:%M:%SZ"))')
call "$VIEWER" GET "/edm/lines/cha-rf1/measurements?from=$LONG&to=$TO"; expect 200 "measurements"
LAST=$(json 'd["measurements"][-1]["distance_m"]')
NOW=$(date -u +%Y-%m-%dT%H:%M:00Z)
call "$ANALYST" POST /edm/lines/cha-rf1/measurements "{\"measured_at\":\"$NOW\",\"distance_m\":$(python3 -c "print($LAST+0.7)")}"
expect 422 "a distance 0.7 m off"
call "$ANALYST" POST /edm/lines/cha-rf1/measurements "{\"measured_at\":\"$NOW\",\"distance_m\":$(python3 -c "print(round($LAST-0.003,4))"),\"notes\":\"e2e\"}"
expect 201 "a measurement"
MID=$(json 'd["id"]'); MEASUREMENTS+=("cha-rf1/measurements/$MID")
[[ $(json 'd["recorded_by"] == "analyst@kaldera.local" and d["source"] == "manual"') == True ]] || fail "recorded_by"
call "$ANALYST" POST /edm/lines/cha-rf1/measurements "{\"measured_at\":\"$NOW\",\"distance_m\":$LAST}"; expect 409 "same minute"
call "$ANALYST" DELETE "/edm/lines/cha-rf1/measurements/$MID"; expect 204 "delete measurement"; MEASUREMENTS=()
pass "EDM: 0.5 m from the last length refused (422), one per minute (409), recorded by the caller, deleted"

# --- Models
call "$ANALYST" GET /models; expect 200 "models"
PREFERRED=$(json 'next((m["id"] for m in d["models"] if m["preferred"]), "")')
call "$ANALYST" POST /models "{\"from\":\"$FROM\",\"to\":\"$TO\",\"title\":\"e2e run\",\"depth_min_km\":0.5,\"depth_max_km\":8}"
expect 201 "a model run"
RUN=$(json 'd["id"]'); MODELS+=("$RUN")
[[ $(json 'd["kind"] == "mogi" and len(d["residuals"]) >= 3 and 0.5 <= d["source"]["depth_km"] <= 8') == True ]] || fail "run"
pass "an analyst runs a Mogi model: $(json '"%.2f km deep, %.2g m3/yr, VR %.2f" % (d["source"]["depth_km"], d["source"]["dv_m3_per_yr"], d["fit"]["variance_reduction"])')"
call "$ANALYST" POST /models '{"from":"2026-01-01T00:00:00Z","to":"2026-01-10T00:00:00Z"}'; expect 400 "window under 30 days"
call "$ANALYST" POST /models "{\"from\":\"$FROM\",\"to\":\"$TO\",\"stations\":[\"ST01\",\"ST02\"]}"; expect 422 "two stations"
call "$ANALYST" POST "/models/$RUN/prefer"; expect 403 "an analyst prefers"
call "$ADMIN" POST "/models/$RUN/prefer"; expect 200 "the admin prefers"
call "$ANALYST" DELETE "/models/$RUN"; expect 409 "deleting the preferred run"
pass "a short window 400, two stations 422; only a reviewer prefers (403 for the analyst), the preferred run is kept (409)"
if [[ -n $PREFERRED ]]; then call "$ADMIN" POST "/models/$PREFERRED/prefer"; expect 200 "restore the preferred run"; PREFERRED=""; fi
call "$ANALYST" DELETE "/models/$RUN"; expect 204 "delete the run"; MODELS=()
pass "the previous preferred run is restored and the test run deleted"

# --- Each volcano's own events and models
call "$VIEWER" GET /stations; expect 200 "stations"
VOLC=$(json 'd["volcano"]["id"]')
OTHER=$(json 'next((v for v in d["volcanoes"] if v != d["volcano"]["id"]), "")')
call "$VIEWER" GET "/events?volcano=$VOLC"; expect 200 "events of $VOLC"
[[ $(json 'all(e["volcano"] == "'"$VOLC"'" for e in d["events"])') == True ]] || fail "an event of another volcano"
call "$VIEWER" GET "/models?volcano=$VOLC"; expect 200 "models of $VOLC"
[[ $(json 'all(m["volcano"] == "'"$VOLC"'" for m in d["models"]) and sum(m["preferred"] for m in d["models"]) <= 1') == True ]] || fail "models of $VOLC"
call "$VIEWER" GET "/events?volcano=nowhere"; expect 404 "events of an unknown volcano"
call "$ANALYST" POST "/events?volcano=$VOLC" "{\"kind\":\"other\",\"at\":\"$AT\",\"title\":\"e2e per volcano\"}"
expect 201 "an event on $VOLC"
EV=$(json 'd["id"]'); EVENTS+=("$EV")
[[ $(json 'd["volcano"]') == "$VOLC" ]] || fail "the event's volcano"
if [[ -n $OTHER ]]; then
  call "$VIEWER" GET "/events?volcano=$OTHER"; expect 200 "events of $OTHER"
  [[ $(json 'any(e["id"] == "'"$EV"'" for e in d["events"])') == False ]] || fail "$VOLC's event shows on $OTHER"
  call "$ANALYST" PATCH "/events/$EV?volcano=$OTHER" '{"notes":"x"}'; expect 404 "$VOLC's event changed through $OTHER"
fi
call "$ANALYST" DELETE "/events/$EV?volcano=$VOLC"; expect 204 "delete the event"; EVENTS=()
call "$VIEWER" GET "/tilt/stations?volcano=$VOLC"; expect 200 "tiltmeters of $VOLC"
TILT=$(json 'd["stations"][0]["station"] if d["stations"] else ""')
if [[ -n $TILT ]]; then
  call "$VIEWER" GET "/tilt/series?volcano=$VOLC&station=$TILT&$WIN"; expect 200 "$TILT of $VOLC"
  if [[ -n ${OTHER:-} ]]; then
    call "$VIEWER" GET "/tilt/series?volcano=$OTHER&station=$TILT&$WIN"; expect 404 "$VOLC's tiltmeter read through $OTHER"
  fi
fi
call "$VIEWER" GET "/tilt/stations?volcano=nowhere"; expect 404 "tiltmeters of an unknown volcano"
pass "tiltmeters per volcano (?volcano=); another volcano's tiltmeter and an unknown volcano are 404"
pass "events and model runs belong to their volcano ($VOLC${OTHER:+, not $OTHER}); an unknown volcano is 404"

echo "deformation e2e: $PASSED passed"
