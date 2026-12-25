#!/usr/bin/env bash
# Standards exchange end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy with real
# sign-ins: the FDSN event service (QuakeML and text, filters, no data, refused catalogues), the FDSN station service
# at response level, the main catalogue's QuakeML imported into a new external catalogue (planned, applied, planned
# again as unchanged, matched against main by location), and ObsPy reading both services when it is installed.
# The external catalogue is archived at the end.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/events/v1"
FDSN="$BASE/api/fdsnws"
VOLCANO=${E2E_VOLCANO:-volcano1}
W=$(mktemp -d /tmp/kalexchange.XXXX)
EXT="e2e-ext-$RANDOM" ADMIN="" CREATED="" PASSED=0

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 2000 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }
json() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d}))' "$W/body" "$1"; }

call() { # call <token> <method> <url> [body-file] -> status in $CODE, body in $W/body
  local tok=$1 method=$2 url=$3 body=${4:-}
  local args=(-s -o "$W/body" -w '%{http_code}' -X "$method")
  [[ -n $tok ]] && args+=(-H "Authorization: Bearer $tok")
  [[ -n $body ]] && args+=(-H 'Content-Type: application/json' --data-binary "@$body")
  CODE=$(curl "${args[@]}" "$url")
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
  curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" -d "{\"audience\":\"$3\",\"ttl_seconds\":1800}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "token exchange for $1 ($3)"
}
utc() { python3 -c 'import datetime,sys; print((datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=float(sys.argv[1]))).strftime("%Y-%m-%dT%H:%M:%S"))' "$1"; }

cleanup() {
  set +e
  [[ -n $CREATED ]] && curl -s -o /dev/null -X POST -H "Authorization: Bearer $ADMIN" "$API/catalogues/$EXT/archive"
  rm -rf "$W"
}
trap cleanup EXIT

for svc in events fdsnws; do
  [[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/$svc/readyz") == 200 ]] || fail "the $svc service is not ready behind the console"
done
pass "the events and fdsnws services are ready behind the console's proxy"

ADMIN=$(signin admin@kaldera.local dev-admin-password-123 picker)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123 picker)
pass "admin and viewer signed in"

START=$(utc -14) END=$(utc 0.01)

# --- The FDSN event service, forwarded by fdsnws to events
call "" GET "$FDSN/fdsnws/event/1/version"
expect 200 "event service version"
grep -q '^1\.2' "$W/body" || fail "version is not 1.2"
call "" GET "$FDSN/fdsnws/event/1/application.wadl"
expect 200 "application.wadl"
grep -q 'name="includearrivals"' "$W/body" || fail "the WADL lists no includearrivals"
call "" GET "$FDSN/fdsnws/event/1/query?starttime=$START"
expect 401 "an anonymous query"
pass "fdsnws-event answers version and WADL without a token, and refuses an anonymous query"

call "$VIEWER" GET "$FDSN/fdsnws/event/1/query?starttime=$START&endtime=$END&includearrivals=true&includeallorigins=true&includeallmagnitudes=true"
expect 200 "fdsnws-event query (xml)"
cp "$W/body" "$W/main.xml"
N=$(python3 - "$W/main.xml" <<'EOF'
import sys, xml.etree.ElementTree as ET
ns = {"b": "http://quakeml.org/xmlns/bed/1.2"}
root = ET.parse(sys.argv[1]).getroot()
evs = root.findall("b:eventParameters/b:event", ns)
for e in evs:
    assert e.get("publicID").startswith("smi:"), e.get("publicID")
    picks = {p.get("publicID") for p in e.findall("b:pick", ns)}
    for a in e.findall("b:origin/b:arrival", ns):
        assert a.find("b:pickID", ns).text in picks, "an arrival without its pick"
print(len(evs))
EOF
) || fail "the QuakeML is not well-formed or an arrival has no pick"
[[ $N -gt 0 ]] || fail "no events in the main catalogue over the last 14 days; let the demo run longer"
pass "fdsnws-event serves $N main-catalogue events as QuakeML, every arrival referring to a pick"

if [[ -n ${QUAKEML_XSD:-} ]] && command -v xmllint >/dev/null; then
  (cd platform && QUAKEML_XSD=$QUAKEML_XSD go test ./internal/events/ -run TestQuakeMLValidates >/dev/null) || fail "the QuakeML schema test"
  pass "the export validates against the QuakeML 1.2 BED schema (unit test)"
fi

call "$VIEWER" GET "$FDSN/fdsnws/event/1/query?starttime=$START&endtime=$END&format=text&orderby=time-asc&limit=5"
expect 200 "fdsnws-event text"
head -1 "$W/body" | grep -q '^#EventID|Time|Latitude|Longitude|Depth/km|Author|Catalog|Contributor|ContributorID|MagType|Magnitude|MagAuthor|EventLocationName|EventType' ||
  fail "the text header"
[[ $(($(wc -l <"$W/body") - 1)) -le 5 ]] || fail "limit=5 not applied"
call "$VIEWER" GET "$FDSN/fdsnws/event/1/query?starttime=2001-01-01&endtime=2001-01-02"
expect 204 "an empty window"
call "$VIEWER" GET "$FDSN/fdsnws/event/1/query?starttime=2001-01-01&endtime=2001-01-02&nodata=404"
expect 404 "an empty window with nodata=404"
call "$VIEWER" GET "$FDSN/fdsnws/event/1/query?minlatitude=100"
expect 400 "a bad parameter"
call "$VIEWER" GET "$FDSN/fdsnws/event/1/query?bogus=1"
expect 400 "an unknown parameter"
pass "fdsnws-event text format, limit, nodata 204/404 and parameter errors"

# --- The FDSN station service at response level
call "$ADMIN" GET "$FDSN/fdsnws/station/1/query?level=response"
expect 200 "fdsnws-station level=response"
cp "$W/body" "$W/stations.xml"
grep -q '<InstrumentSensitivity>' "$W/stations.xml" || fail "no responses in the StationXML"
command -v xmllint >/dev/null && { xmllint --noout "$W/stations.xml" || fail "the StationXML is not well-formed"; }
if [[ -n ${STATIONXML_XSD:-} ]] && command -v xmllint >/dev/null; then
  xmllint --noout --schema "$STATIONXML_XSD" "$W/stations.xml" 2>"$W/xsd.err" || { cat "$W/xsd.err" >&2; fail "the StationXML does not validate"; }
  pass "the StationXML validates against the FDSN StationXML schema"
fi
pass "fdsnws-station serves StationXML with responses"

# --- Importing the main catalogue's QuakeML into an external catalogue
python3 - "$EXT" >"$W/cat.json" <<'EOF'
import json, sys
print(json.dumps({"id": sys.argv[1], "display_name": "E2E neighbouring agency", "kind": "external", "volcanoes": [],
                  "settings": {"automatic": [], "source": {"agency": "E2E-AGENCY", "description": "e2e"},
                               "match": {"time_s": 5, "distance_km": 10, "magnitude": 0.5}}}))
EOF
call "$ADMIN" POST "$API/catalogues" "$W/cat.json"
expect 201 "create the external catalogue"
CREATED=1
[[ $(json 'd["kind"]') == external ]] || fail "the catalogue is not external"
pass "external catalogue $EXT created with its source agency and tolerances"

TYPE=$(curl -sf -H "Authorization: Bearer $ADMIN" "$API/event-types" | python3 -c 'import json,sys; ts=[t["code"] for t in json.load(sys.stdin)["types"] if t["active"]]; print("TECT" if "TECT" in ts else ts[0])')
mkreq() { # mkreq <dry_run> > request
  python3 - "$W/main.xml" "$VOLCANO" "$TYPE" "$1" <<'EOF'
import json, sys
print(json.dumps({"quakeml": open(sys.argv[1]).read(), "file_name": "main-export.xml", "volcano": sys.argv[2],
                  "type": sys.argv[3], "dry_run": sys.argv[4] == "true"}))
EOF
}
mkreq true >"$W/dry.json"
mkreq false >"$W/apply.json"

call "$VIEWER" POST "$API/catalogues/$EXT/import" "$W/dry.json"
[[ $CODE == 403 || $CODE == 404 ]] || fail "a viewer imports: $CODE"
call "$ADMIN" POST "$API/catalogues/main/import" "$W/dry.json"
expect 400 "importing into main"
pass "importing needs the external catalogue's reviewer role, and never targets main"

call "$ADMIN" POST "$API/catalogues/$EXT/import" "$W/dry.json"
expect 200 "plan the import"
NEW=$(json 'd["counts"]["new"]') SKIP=$(json 'd["counts"]["skipped"]') MATCHED=$(json 'd["counts"]["matched"]')
[[ $(json 'd["applied"]') == False ]] || fail "a dry run applied"
[[ $NEW -gt 0 ]] || fail "no event to import (every one skipped: $SKIP)"
[[ $MATCHED -eq $NEW ]] || fail "every imported event should match its original in main: $MATCHED of $NEW"
pass "the plan: $NEW new, $SKIP skipped (unlocated), each new one matched with its original in main"

call "$ADMIN" GET "$API/events?catalogue=$EXT&volcano=$VOLCANO&start=${START}Z&end=${END}Z"
expect 200 "list the external catalogue"
[[ $(json 'len(d["events"])') == 0 ]] || fail "the dry run stored events"

call "$ADMIN" POST "$API/catalogues/$EXT/import" "$W/apply.json"
expect 200 "apply the import"
[[ $(json 'd["applied"]') == True ]] || fail "not applied"
ID=$(json '[e["id"] for e in d["events"] if e["action"] == "new"][0]')
call "$ADMIN" GET "$API/events/$ID"
expect 200 "read an imported event"
[[ $(json 'd["catalogue"]') == "$EXT" && $(json 'd["source"]["uri"]') == main-export.xml && $(json 'd["source"]["public_id"]') == smi:* ]] ||
  fail "the imported event's catalogue or source"
pass "the import is applied; events carry their source (agency, public id, file)"

call "$ADMIN" POST "$API/catalogues/$EXT/import" "$W/dry.json"
expect 200 "plan the import again"
[[ $(json 'd["counts"]["unchanged"]') == "$NEW" && $(json 'd["counts"]["new"]') == 0 ]] || fail "a second import is not unchanged"
pass "importing the same document again changes nothing"

call "$ADMIN" GET "$API/catalogues/$EXT/match?with=main&volcano=$VOLCANO&start=${START}Z&end=${END}Z"
expect 200 "match with main"
[[ $(json 'd["counts"]["both"]') == "$NEW" ]] || fail "the matching pairs"
[[ $(json 'd["summary"]["median_distance_km"]') == 0.0 || $(json 'd["summary"]["median_distance_km"]') == 0 ]] || fail "matched originals are not at distance 0"
pass "the external catalogue matches main by time, distance and magnitude"

call "$ADMIN" GET "$FDSN/fdsnws/event/1/query?catalog=$EXT&starttime=$START&endtime=$END&format=text"
expect 200 "fdsnws-event on the external catalogue"
grep -q "|E2E-AGENCY|smi:" "$W/body" || fail "the text format does not credit the agency"
call "$VIEWER" GET "$FDSN/fdsnws/event/1/query?catalog=$EXT&starttime=$START&endtime=$END"
expect 400 "a viewer reads an external catalogue it is not a member of"
pass "fdsnws-event serves the external catalogue to its members, crediting the agency"

# --- ObsPy, when installed (SCI_PYTHON, else the demo's scientific Python, else python3)
PY=${SCI_PYTHON:-python3}
[[ -z ${SCI_PYTHON:-} && -x .state/sci/bin/python ]] && PY=.state/sci/bin/python
if "$PY" -c 'import obspy, pytest' 2>/dev/null; then
  EXCHANGE_FDSN_URL=$FDSN EXCHANGE_TOKEN=$VIEWER EXCHANGE_STATION_TOKEN=$ADMIN EXCHANGE_START=$START EXCHANGE_END=$END \
    "$PY" -m pytest -q scripts/test/conformance/test_exchange_obspy.py scripts/test/conformance/test_stationxml_obspy.py || fail "ObsPy"
  pass "ObsPy reads the event and station services and the StationXML export"
else
  echo "SKIP: ObsPy is not installed (pip install obspy pytest)"
fi

echo "OK: $PASSED checks passed"
