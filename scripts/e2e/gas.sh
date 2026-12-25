#!/usr/bin/env bash
# Gas geochemistry end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy with real
# sign-ins exchanged for the Gas app: who may do what, an instrument and thresholds, scans posted as the gas service's
# own token raising a gas alarm that reaches the alarm board and clears there when the condition goes, review, a CSV
# import, and a sample's custody to lab results. Its data belongs to the volcano id e2e-gas and is removed at the end
# (scans cannot be deleted through the API, so through docker, container $E2E_PG_CONTAINER).
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/gas/v1"
PG=${E2E_PG_CONTAINER:-kaldera-local-postgres-1}
FEEDER_TOKEN_FILE=${GAS_SERVICE_TOKEN_FILE:-.state/demo/gas.token}
VOLCANO=e2e-gas
W=$(mktemp -d /tmp/kalgas.XXXX)
INST="" PASSED=0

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
signin() { # signin <email> <password> <audience>
  local user
  user=$(session "$1" "$2")
  [[ ${E2E_SESSION_TOKENS:-} == 1 ]] && { echo "$user"; return; }
  curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" -d "{\"audience\":\"$3\",\"ttl_seconds\":900}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "token exchange for $1 ($3)"
}

wipe() {
  docker exec "$PG" psql -q -U gas -d gas -c "
    DELETE FROM gas_scan_profiles WHERE id IN (SELECT id FROM gas_scans WHERE volcano_id = '$VOLCANO');
    DELETE FROM gas_scans WHERE volcano_id = '$VOLCANO';
    DELETE FROM gas_readings WHERE volcano_id = '$VOLCANO';
    DELETE FROM gas_traverses WHERE volcano_id = '$VOLCANO';
    DELETE FROM gas_samples WHERE campaign_id IN (SELECT id FROM gas_campaigns WHERE volcano_id = '$VOLCANO');
    DELETE FROM gas_campaigns WHERE volcano_id = '$VOLCANO';
    DELETE FROM gas_fumaroles WHERE volcano_id = '$VOLCANO';
    DELETE FROM gas_instruments WHERE volcano_id = '$VOLCANO';
    DELETE FROM gas_alarms WHERE volcano_id = '$VOLCANO';
    DELETE FROM gas_thresholds WHERE id = '$VOLCANO';" >/dev/null 2>&1
}
cleanup() {
  set +e
  [[ -z ${WIPED:-} ]] && { wipe || echo "note: could not reach $PG; volcano $VOLCANO keeps its gas data" >&2; }
  rm -rf "$W"
}
trap cleanup EXIT

iso() { python3 -c 'import datetime,sys; print((datetime.datetime.now(datetime.timezone.utc).replace(second=0, microsecond=0) + datetime.timedelta(minutes=float(sys.argv[1]))).strftime("%Y-%m-%dT%H:%M:%SZ"))' "$1"; }
board_alarm() { # the e2e volcano's gas alarm on the alarm board -> its JSON in $W/body
  call "$BOARD" GET "/api/alarms/v1/alarms?state=all&source=gas&limit=500"
  [[ $CODE == 200 ]] || echo '{"alarms":[]}' >"$W/body"
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); a=[x for x in d["alarms"] if x["subject"]["id"]==sys.argv[2]]; json.dump(a[0] if a else {}, open(sys.argv[1],"w"))' "$W/body" "$VOLCANO"
}

for svc in gas alarms; do
  [[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/$svc/readyz") == 200 ]] || fail "the $svc service is not ready behind the console"
done
pass "the gas and alarms services are ready behind the console's proxy"
[[ -s $FEEDER_TOKEN_FILE ]] || fail "no gas service token at $FEEDER_TOKEN_FILE"
FEEDER=$(cat "$FEEDER_TOKEN_FILE")
wipe || true

ADMIN=$(signin admin@kaldera.local dev-admin-password-123 gas)
ANALYST=$(signin analyst@kaldera.local dev-analyst-password-123 gas)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123 gas)
BOARD=$(signin viewer@kaldera.local dev-viewer-password-123 alarms)
pass "admin, analyst and viewer signed in with tokens for the Gas app"

# --- Who may read
call "" GET "/overview?volcano=volcano1"; expect 401 "no token"
call "$VIEWER" GET "/overview?volcano=volcano1"; expect 200 "viewer reads the overview"
[[ $(json 'len(d["instruments"])') -ge 1 ]] || fail "the demo has sample instruments"
pass "viewer reads volcano1's overview: $(json 'len(d["instruments"])') instruments, plume $(json '"none" if d["plume"] is None else str(round(d["plume"]["flux_t_d"]))+" t/d"')"
call "$VIEWER" GET "/trends?volcano=volcano1&days=30"; expect 200 "viewer reads trends"
pass "trends beside seismicity: seismicity $(json 'd["seismicity"]["state"]'), RSAM $(json 'd["rsam"]["state"]'), tilt $(json 'd["tilt"]["state"]')"
call "$VIEWER" GET "/campaigns?volcano=volcano1"; expect 200 "viewer lists campaigns"
call "$VIEWER" GET "/flux/daily?volcano=volcano1&days=14"; expect 200 "viewer reads daily flux"
pass "viewer lists campaigns and daily flux"

# --- Who may change
call "$VIEWER" POST /instruments '{}'; expect 403 "viewer adds an instrument"
call "$ANALYST" POST /instruments '{}'; expect 403 "analyst adds an instrument"
call "$ANALYST" PUT "/thresholds/$VOLCANO" '{}'; expect 403 "analyst changes thresholds"
call "$VIEWER" POST /campaigns '{}'; expect 403 "viewer starts a campaign"
call "$ADMIN" POST /scans '{}'; expect 403 "a person posts scans"
call "$ADMIN" POST /multigas '{"readings":[]}'; expect 403 "a person posts MultiGAS readings"
pass "viewer and analyst cannot change settings; scans and readings come only from a writer service"

# --- An instrument and thresholds
RUN=$RANDOM
INST="e2e-doas-$RUN"
GEO='{"plane_bearing_deg":340,"cone_deg":90,"min_angle_deg":-70,"max_angle_deg":70,"step_deg":3.5}'
call "$ADMIN" POST /instruments "{\"id\":\"$INST\",\"kind\":\"scanning_doas\",\"volcano_id\":\"$VOLCANO\",\"display_name\":\"E2E DOAS\",\"lon\":100.40,\"lat\":-7.56}"; refused 400 "needs its scan geometry" "a scanning DOAS without geometry"
call "$ADMIN" POST /instruments "{\"id\":\"$INST\",\"kind\":\"scanning_doas\",\"volcano_id\":\"$VOLCANO\",\"display_name\":\"E2E DOAS\",\"lon\":100.40,\"lat\":-7.56,\"scan\":{\"plane_bearing_deg\":340,\"cone_deg\":90,\"min_angle_deg\":-5,\"max_angle_deg\":5,\"step_deg\":1}}"; refused 400 "at least 20 degrees" "a narrow scan"
call "$ADMIN" POST /instruments "{\"id\":\"$INST\",\"kind\":\"scanning_doas\",\"volcano_id\":\"$VOLCANO\",\"display_name\":\"E2E DOAS\",\"lon\":100.40,\"lat\":-7.56,\"scan\":$GEO}"; expect 201 "admin adds a scanning DOAS"
call "$ADMIN" POST /instruments "{\"id\":\"$INST\",\"kind\":\"scanning_doas\",\"volcano_id\":\"$VOLCANO\",\"display_name\":\"E2E DOAS\",\"lon\":100.40,\"lat\":-7.56,\"scan\":$GEO}"; refused 409 "exists" "the same id twice"
pass "admin adds scanning DOAS $INST; missing and narrow geometry and a duplicate are refused"
TH='"flux_window_h":1,"ratio_window_h":6,"baseline_days":7,"co2_so2_jump":2,"co2_so2_warning":null,"h2s_so2_jump":null,"min_good_scans":2'
call "$ADMIN" PUT "/thresholds/$VOLCANO" "{\"flux_watch_t_d\":300,\"flux_warning_t_d\":200,$TH}"; refused 400 "must be above flux_watch_t_d" "warning below watch"
call "$ADMIN" PUT "/thresholds/$VOLCANO" "{\"flux_watch_t_d\":200,\"flux_warning_t_d\":600,$TH}"; expect 200 "thresholds"
[[ $(json 'd["defaults_in_use"]') == False ]] || fail "the volcano has its own thresholds"
pass "thresholds set (watch 200, warning 600 t/d over 1 h, 2 good scans); an inverted pair is refused"

# --- Scans from the service raise a gas alarm
call "$FEEDER" POST /scans "{\"instrument_id\":\"$INST\",\"started_at\":\"$(iso -20)\",\"plume_height_m\":1900,\"plume_speed_ms\":6,\"plume_direction_deg\":250,\"speed_source\":\"wind_model\",\"angles\":[1,2]}"; refused 400 "give either columns" "angles without columns"
ANGLES=$(python3 -c 'print([round(-70 + 3.5*i, 1) for i in range(41)])')
COLS=$(python3 -c 'import math; print([round(20 + 900*math.exp(-((-70+3.5*i-5)/18)**2), 1) for i in range(41)])')
for m in -25 -15 -5; do
  call "$FEEDER" POST /scans "{\"instrument_id\":\"$INST\",\"started_at\":\"$(iso $m)\",\"duration_s\":300,\"plume_height_m\":1900,\"plume_speed_ms\":7,\"plume_direction_deg\":250,\"speed_source\":\"correlation\",\"angles\":$ANGLES,\"columns\":$COLS}"
  expect 201 "scan at $m min"
done
SCAN=$(json 'd["id"]')
FLUX=$(json 'round(d["flux_t_d"])')
[[ $(json 'd["quality"]') == good ]] || fail "a full plume crossing is rated good (got $(json 'd["quality"]'))"
[[ $(json 'd["origin"]') == instrument ]] || fail "a scan from the service is marked as from the instrument"
pass "three scans posted with the gas service's token: $FLUX t/d each, rated good"
call "$VIEWER" GET "/scans/$SCAN"; expect 200 "viewer reads the scan with its profile"
[[ $(json 'len(d["profile"]["columns"])') == 41 ]] || fail "the scan keeps its 41-angle profile"
pass "the scan keeps its column profile and the instrument's geometry"
call "$VIEWER" GET "/alarms?volcano=$VOLCANO"; expect 200 "gas alarms"
LEVEL=$(json '[a["level"] for a in d["alarms"] if a["kind"]=="so2_flux"]')
[[ $LEVEL == "['warning']" ]] || fail "the median flux $FLUX t/d is above warning: got $LEVEL"
pass "gas raises an SO2 flux warning for $VOLCANO"

for _ in $(seq 1 45); do
  board_alarm
  [[ $(json 'd.get("state", "")') == raised ]] && break
  sleep 2
done
[[ $(json 'd.get("state", "")') == raised ]] || fail "no gas alarm for $VOLCANO on the alarm board within 90 s"
[[ $(json 'd["source"]') == gas && $(json 'd["severity"]') == high ]] || fail "the board's alarm is from gas, severity high"
pass "the alarm board shows it: \"$(json 'd["title"]')\" ($(json 'd["severity"]'))"

# --- Review
call "$VIEWER" PUT "/scans/$SCAN/review" '{"quality":"poor","note":"x"}'; expect 403 "viewer reviews a scan"
call "$ANALYST" PUT "/scans/$SCAN/review" '{"quality":"meh"}'; refused 400 "quality must be one of" "an unknown quality"
call "$ANALYST" PUT "/scans/$SCAN/review" '{"quality":"poor","note":"cloud in the field of view"}'; expect 200 "analyst rates a scan poor"
[[ $(json 'd["quality"]') == poor && $(json 'd["review"]["by"]') == analyst@kaldera.local ]] || fail "the review is kept with its reviewer"
call "$FEEDER" POST /scans "{\"instrument_id\":\"$INST\",\"started_at\":\"$(iso -5)\",\"duration_s\":300,\"plume_height_m\":1900,\"plume_speed_ms\":7,\"plume_direction_deg\":250,\"speed_source\":\"correlation\",\"angles\":$ANGLES,\"columns\":$COLS}"; expect 201 "the instrument resends the scan"
[[ $(json 'd["quality"]') == poor ]] || fail "a resent scan keeps its review"
pass "analyst rates a scan poor with a note; a resent scan keeps the review"

# --- Import
CSV='StartTime,Flux_[kg/s],FluxError_[kg/s],WindSpeed,WindDirection,PlumeHeight,PlumeCompleteness\n'"$(iso -180)"',4.1,0.9,6.5,252,1900,0.93\nnot-a-time,4,1,6,250,1900,0.9'
call "$VIEWER" POST /import "{\"kind\":\"flux\",\"instrument_id\":\"$INST\",\"csv\":\"$CSV\",\"dry_run\":true}"; expect 403 "viewer imports"
call "$ANALYST" POST /import "{\"kind\":\"flux\",\"instrument_id\":\"$INST\",\"csv\":\"$CSV\",\"dry_run\":true}"; expect 200 "a dry run"
[[ $(json 'd["valid"]') == 1 && $(json 'len(d["errors"])') == 1 && $(json 'd["written"]') == 0 ]] || fail "the dry run finds one good row and one bad, writes nothing"
call "$ANALYST" POST /import "{\"kind\":\"flux\",\"instrument_id\":\"$INST\",\"csv\":\"$CSV\",\"dry_run\":false}"; refused 409 "have errors" "importing a file with errors"
GOOD='StartTime,Flux_[kg/s],FluxError_[kg/s],WindSpeed,WindDirection,PlumeHeight,PlumeCompleteness\n'"$(iso -180)"',4.1,0.9,6.5,252,1900,0.93'
call "$ANALYST" POST /import "{\"kind\":\"flux\",\"instrument_id\":\"$INST\",\"csv\":\"$GOOD\",\"dry_run\":false}"; expect 200 "importing a clean file"
[[ $(json 'd["written"]') == 1 ]] || fail "one row written"
pass "a NOVAC-style flux file is checked first; a file with errors is refused whole; a clean one is written"

# --- A sample from the field to the lab
call "$ADMIN" POST /fumaroles "{\"volcano_id\":\"$VOLCANO\",\"display_name\":\"E2E vent\",\"field\":\"E2E field\",\"lon\":100.446,\"lat\":-7.541}"; expect 201 "a fumarole"
FUM=$(json 'd["id"]')
call "$ANALYST" POST /campaigns "{\"volcano_id\":\"$VOLCANO\",\"title\":\"E2E campaign $RUN\",\"started_on\":\"$(iso 0 | cut -c1-10)\",\"team\":[\"E2E\"]}"; expect 201 "analyst starts a campaign"
CAMP=$(json 'd["id"]')
call "$ANALYST" POST /samples "{\"campaign_id\":\"$CAMP\",\"fumarole_id\":\"$FUM\",\"code\":\"E2E-$RUN\",\"collected_at\":\"$(iso -60)\",\"collected_by\":\"E2E\",\"temperature_c\":412,\"method\":\"giggenbach\"}"; expect 201 "a sample"
SAMPLE=$(json 'd["id"]')
[[ $(json 'd["status"]') == collected ]] || fail "a new sample is collected"
MOL='{"lab":"E2E lab","analysed_on":"'"$(iso 0 | cut -c1-10)"'","analyst":"E2E","mol_pct":{"H2O":92,"CO2":5,"SO2":2,"H2S":1}}'
call "$ANALYST" PUT "/samples/$SAMPLE/results" "$MOL"; refused 409 "once the lab has received" "results before the lab has it"
call "$ANALYST" POST "/samples/$SAMPLE/custody" '{"action":"shipped"}'; refused 400 "holder is required" "shipping without a holder"
call "$ANALYST" POST "/samples/$SAMPLE/custody" '{"action":"shipped","holder":"Courier"}'; expect 200 "shipped"
call "$ANALYST" POST "/samples/$SAMPLE/custody" '{"action":"received","holder":"E2E lab"}'; expect 200 "received at the lab"
[[ $(json 'd["status"]') == at_lab && $(json 'd["holder"]') == "E2E lab" ]] || fail "the sample is at the lab"
call "$ANALYST" PUT "/samples/$SAMPLE/results" '{"lab":"E2E lab","analysed_on":"2026-01-01","analyst":"E2E","mol_pct":{"CO2":5,"SO2":2}}'; refused 400 "90 to 110" "an incomplete analysis"
call "$ANALYST" PUT "/samples/$SAMPLE/results" "$MOL"; expect 200 "results"
[[ $(json 'd["status"]') == analysed && $(json 'd["ratios"]["co2_so2"]') == 2.5 ]] || fail "analysed, CO2/SO2 2.5"
call "$ANALYST" PUT "/samples/$SAMPLE/results" "$MOL"; refused 409 "give a correction" "replacing results without a reason"
call "$ANALYST" DELETE "/samples/$SAMPLE"; refused 409 "stays on record" "deleting an analysed sample"
pass "sample E2E-$RUN shipped, received and analysed (CO2/SO2 2.5); early, incomplete and silent changes are refused"
call "$VIEWER" GET "/campaigns/$CAMP"; expect 200 "the campaign"
[[ $(json 'd["campaign"]["stats"]["analysed"]') == 1 && $(json '[c["action"] for c in d["samples"][0]["custody"]]') == "['collected', 'shipped', 'received', 'analysed']" ]] || fail "the custody chain is complete"
pass "the campaign counts it analysed, with the full custody chain"

# --- The condition goes: the board's alarm clears by itself
wipe || fail "could not reach $PG to remove the e2e gas data"
WIPED=1
for _ in $(seq 1 45); do
  board_alarm
  [[ $(json 'd.get("state", "")') == cleared ]] && break
  sleep 2
done
[[ $(json 'd.get("state", "")') == cleared ]] || fail "the board's gas alarm did not clear when gas stopped reporting it"
pass "gas no longer reports the condition: the board's alarm cleared by itself"

echo "gas end to end: $PASSED checks passed"
