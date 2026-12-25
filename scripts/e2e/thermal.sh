#!/usr/bin/env bash
# Thermal end to end, against the running demo (scripts/local/demo.sh up, whose camera simulator sends thermal stills),
# through the console's proxy with real sign-ins exchanged for the Thermal app: who may do what, the demo's thermal
# camera processed into region temperatures, a region drawn with a threshold below the scene raising an alarm that
# reaches the alarm board and clears there when the region is removed, a FIRMS CSV checked, imported and deduplicated
# with its hotspot alarm and VRP, a synthetic InSAR time series imported, profiled, read at a point and deleted, and a
# volcano's settings changed on a version. Camera and volcano settings are restored at the end; the imported hotspots
# are removed through docker (container $E2E_PG_CONTAINER), as the API keeps hotspots.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/thermal/v1"
PG=${E2E_PG_CONTAINER:-kaldera-local-postgres-1}
PY=${E2E_PYTHON:-.state/sci/bin/python}
VOLCANO=${E2E_VOLCANO:-volcano1}
WAIT_S=${E2E_WAIT_S:-300}
W=$(mktemp -d /tmp/kalthermal.XXXX)
SID="" CAM_BACKUP="" VOL_BACKUP="" DATASET="" IMPORT_ID="" IMPORT_AGAIN="" PASSED=0

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 2000 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }
json() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d}))' "$W/body" "$1"; }
enc() { python3 -c 'import sys,urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$1"; }

call() { # call <token> <method> <path> [body] -> status in $CODE, body in $W/body
  local tok=$1 method=$2 path=$3 body=${4:-} url
  url=$API$path
  [[ $path == /api/* ]] && url=$BASE$path
  local args=(-s -o "$W/body" -w '%{http_code}' -X "$method")
  [[ -n $tok ]] && args+=(-H "Authorization: Bearer $tok")
  [[ -n $body ]] && args+=(-H 'Content-Type: application/json' --data "$body")
  CODE=$(curl "${args[@]}" "$url")
}
upload() { # upload <token> <path> <file> -> status in $CODE, body in $W/body
  CODE=$(curl -s -o "$W/body" -w '%{http_code}' -X POST -H "Authorization: Bearer $1" -H 'Content-Type: application/octet-stream' --data-binary "@$3" "$API$2")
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
  curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" -d "{\"audience\":\"$3\",\"ttl_seconds\":1800}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "token exchange for $1 ($3)"
}
put_doc() { # put_doc <token> <settings path> <doc JSON or null> <note>: on the current version
  call "$1" GET "$2"
  local v
  v=$(json 'd["version"]')
  call "$1" PUT "$2" "$(python3 -c 'import json,sys; print(json.dumps({"version": int(sys.argv[1]), "doc": json.loads(sys.argv[2]), "note": sys.argv[3]}))' "$v" "$3" "$4")"
}

cleanup() {
  set +e
  [[ -n $CAM_BACKUP ]] && put_doc "$ADMIN" "/cameras/$(enc "$SID")/settings" "$CAM_BACKUP" "e2e-thermal: restore"
  [[ -n $VOL_BACKUP ]] && put_doc "$ADMIN" "/volcanoes/$VOLCANO/settings" "$VOL_BACKUP" "e2e-thermal: restore"
  [[ -n $DATASET ]] && call "$ADMIN" DELETE "/insar/datasets/$DATASET"
  if [[ -n $IMPORT_ID ]]; then
    docker exec "$PG" psql -q -U thermal -d thermal -c "DELETE FROM hotspots WHERE import_id = '$IMPORT_ID'; DELETE FROM hotspot_imports WHERE id IN ('$IMPORT_ID', '$IMPORT_AGAIN');" >/dev/null 2>&1 ||
      echo "note: could not reach $PG; the e2e hotspots of import $IMPORT_ID stay" >&2
  fi
  rm -rf "$W"
}
trap cleanup EXIT

board() { # board <subject id part> -> the newest thermal alarm on the board about it, as JSON in $W/body
  call "$BOARD" GET "/api/alarms/v1/alarms?state=all&source=thermal&limit=500"
  [[ $CODE == 200 ]] || echo '{"alarms":[]}' >"$W/body"
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); a=[x for x in d["alarms"] if sys.argv[2] in json.dumps(x)]; json.dump(a[0] if a else {}, open(sys.argv[1],"w"))' "$W/body" "$1"
}

for svc in thermal alarms; do
  [[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/$svc/readyz") == 200 ]] || fail "the $svc service is not ready behind the console"
done
pass "the thermal and alarms services are ready behind the console's proxy"

ADMIN=$(signin admin@kaldera.local dev-admin-password-123 thermal)
ANALYST=$(signin analyst@kaldera.local dev-analyst-password-123 thermal)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123 thermal)
BOARD=$(signin viewer@kaldera.local dev-viewer-password-123 alarms)
pass "admin, analyst and viewer signed in with tokens for the Thermal app"

# --- Who may do what
call "" GET "/volcanoes"; expect 401 "no token"
call "$VIEWER" GET "/volcanoes"; expect 200 "viewer lists volcanoes"
LON=$(json "[v['lon'] for v in d['volcanoes'] if v['id'] == '$VOLCANO'][0]")
LAT=$(json "[v['lat'] for v in d['volcanoes'] if v['id'] == '$VOLCANO'][0]")
call "$VIEWER" POST "/hotspots/import" 'x'; expect 403 "viewer imports hotspots"
call "$VIEWER" POST "/insar/import?volcano=$VOLCANO" 'x'; expect 403 "viewer imports InSAR"
call "$ANALYST" PUT "/volcanoes/$VOLCANO/settings" '{"version":0,"doc":{}}'; expect 403 "analyst changes volcano settings"
call "$ANALYST" GET "/overview"; refused 400 "volcano" "an overview without a volcano"
pass "viewers read; analysts draw regions and import; only reviewers change a volcano's settings"

# --- The demo's thermal camera, processed into region temperatures
SECONDS=0
while :; do
  call "$VIEWER" GET "/cameras?volcano=$VOLCANO"; expect 200 "cameras"
  [[ $(json 'any(c["latest_frame"] and c["latest_frame"]["status"] == "ok" for c in d["cameras"])') == True ]] && break
  (( SECONDS < WAIT_S )) || fail "no thermal frame processed for $VOLCANO within ${WAIT_S}s"
  sleep 10
done
SID=$(json '[c["sid"] for c in d["cameras"] if c["latest_frame"] and c["latest_frame"]["status"] == "ok"][0]')
[[ $(json "[c for c in d['cameras'] if c['sid'] == '$SID'][0]['latest_frame']['source']") == palette ]] || fail "the simulator's still is read through its palette"
call "$VIEWER" GET "/cameras/$(enc "$SID")/series"; expect 200 "the camera's series"
[[ $(json 'all(s["count"] > 0 for s in d["series"])') == True ]] || fail "every region of $SID has readings"
call "$VIEWER" GET "/cameras/$(enc "$SID")/frames?limit=5"; expect 200 "frames"
[[ $(json 'len(d["frames"])') -ge 1 ]] || fail "the frames the service looked at"
pass "camera $SID: palette stills read as temperatures, every region measured ($(json 'len(d["frames"])') recent frames)"

# --- A region over its threshold raises an alarm that reaches the board, and clears when removed
call "$ADMIN" GET "/cameras/$(enc "$SID")/settings"; expect 200 "camera settings"
# Without a region left by an interrupted run, so the restore also removes it.
CAM_BACKUP=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1]))["doc"] or {}; d["rois"]=[r for r in d.get("rois") or [] if r.get("id")!="e2e"]; print(json.dumps(d))' "$W/body")
DOC=$(python3 -c 'import json,sys; d=json.loads(sys.argv[1]) or {}; d.setdefault("rois", []).append({"id":"e2e","label":"E2E","kind":"other","polygon":[[0.2,0.2],[0.8,0.2],[0.8,0.8],[0.2,0.8]],"metric":"max","threshold_c":-40}); print(json.dumps(d))' "$CAM_BACKUP")
call "$VIEWER" PUT "/cameras/$(enc "$SID")/settings" "{\"version\":0,\"doc\":$DOC}"; expect 403 "viewer draws a region"
call "$ANALYST" PUT "/cameras/$(enc "$SID")/settings" '{"version":999,"doc":{}}'; expect 409 "a change on a stale version"
call "$ANALYST" PUT "/cameras/$(enc "$SID")/settings" '{"version":0,"doc":{"rois":[{"id":"frame","polygon":[[0,0],[1,0],[1,1]]}]}}'; refused 400 "frame" "a region named frame"
put_doc "$ANALYST" "/cameras/$(enc "$SID")/settings" "$DOC" "e2e-thermal: a region below the scene"; expect 200 "analyst draws region e2e"
SECONDS=0
while :; do
  call "$VIEWER" GET "/alarms?volcano=$VOLCANO"; expect 200 "alarms"
  [[ $(json "any(a['kind'] == 'roi_threshold' and a['roi'] == 'e2e' and a['camera'] == '$SID' for a in d['alarms'])") == True ]] && break
  (( SECONDS < WAIT_S )) || fail "region e2e raised no threshold alarm within ${WAIT_S}s"
  sleep 5
done
pass "region e2e at or above -40 °C stands as a warning in the thermal service"
SECONDS=0
while :; do
  board "$SID"
  [[ $(json 'd.get("state", "")') == raised ]] && break
  (( SECONDS < 120 )) || fail "the board shows no raised thermal alarm about $SID"
  sleep 3
done
[[ $(json 'd["source"]') == thermal && $(json 'd["severity"]') == high ]] || fail "the board's alarm is from thermal, severity high"
pass "the alarm board shows it: \"$(json 'd["title"]')\" ($(json 'd["severity"]'))"
put_doc "$ANALYST" "/cameras/$(enc "$SID")/settings" "$CAM_BACKUP" "e2e-thermal: restore"; expect 200 "region e2e removed"
CAM_BACKUP=""
SECONDS=0
while :; do
  board "$SID"
  [[ $(json 'd.get("state", "")') == cleared ]] && break
  (( SECONDS < 180 )) || fail "the board's thermal alarm did not clear when the region went"
  sleep 3
done
pass "the region removed: the board's alarm cleared by itself"

# --- Satellite hotspots from a FIRMS file
"$PY" services/thermal/app.py samples --lon "$LON" --lat "$LAT" --out "$W/samples" >/dev/null || fail "writing sample files with $PY"
upload "$ANALYST" "/hotspots/import?filename=e2e-firms.csv&dry_run=true" "$W/samples/hotspots.csv"; expect 200 "a dry run"
ROWS=$(json 'd["rows"]') MATCHED=$(json 'd["matched"]')
[[ $(json 'd["inserted"]') == 0 && $MATCHED -ge 1 && $MATCHED -lt $ROWS ]] || fail "the dry run matches the near rows (not the far one) and stores nothing"
upload "$ANALYST" "/hotspots/import?filename=e2e-firms.csv" "$W/samples/hotspots.csv"; expect 201 "importing the file"
IMPORT_ID=$(json 'd["id"]')
[[ $(json 'd["inserted"] + d["duplicates"]') == "$MATCHED" ]] || fail "every matched row stored or already known"
upload "$ANALYST" "/hotspots/import?filename=e2e-firms.csv" "$W/samples/hotspots.csv"; expect 201 "importing it again"
IMPORT_AGAIN=$(json 'd["id"]')
[[ $(json 'd["inserted"]') == 0 && $(json 'd["duplicates"]') == "$MATCHED" ]] || fail "a second import adds nothing"
printf 'not,a,firms,file\n1,2,3,4\n' >"$W/bad.csv"
upload "$ANALYST" "/hotspots/import?filename=bad.csv" "$W/bad.csv"; expect 400 "a file without FIRMS columns"
pass "FIRMS file: $ROWS rows, $MATCHED within $VOLCANO's radius stored once; a second import is all duplicates; a wrong file refused"
call "$VIEWER" GET "/hotspots?volcano=$VOLCANO&from=$(python3 -c 'import datetime; print((datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(days=12)).strftime("%Y-%m-%dT%H:%M:%SZ"))')"; expect 200 "hotspots"
[[ $(json 'len(d["hotspots"])') -ge $MATCHED ]] || fail "the imported hotspots are listed"
call "$VIEWER" GET "/hotspots/vrp?volcano=$VOLCANO"; expect 200 "VRP"
[[ $(json 'max((p["vrp_mw"] or 0) for p in d["overpasses"])') != 0 ]] || fail "overpasses with radiative power"
call "$VIEWER" GET "/alarms?volcano=$VOLCANO"; expect 200 "alarms"
[[ $(json 'any(a["kind"] == "hotspot" for a in d["alarms"])') == True ]] || fail "new hotspots near the summit raise an alarm"
pass "hotspots listed with VRP per overpass; new ones near the summit stand as a $(json '[a["level"] for a in d["alarms"] if a["kind"] == "hotspot"][0]')"

# --- InSAR: a synthetic LiCSBAS-style series
upload "$ANALYST" "/insar/import?volcano=$VOLCANO&title=E2E+uplift&direction=descending&heading_deg=-169&incidence_deg=39&filename=insar.zip" "$W/samples/insar.zip"; expect 201 "importing the series"
DATASET=$(json 'd["id"]') EPOCHS=$(json 'len(d["epochs"])')
[[ $EPOCHS == 8 && $(json 'd["epochs"][0]["date"] < d["epochs"][-1]["date"]') == True ]] || fail "eight dated epochs in order"
GW=$(json 'd["grid_width"]') GH=$(json 'd["grid_height"]')
printf 'not a tiff' >"$W/bad.tif"
upload "$ANALYST" "/insar/import?volcano=$VOLCANO&filename=bad.tif" "$W/bad.tif"; expect 400 "a file that is not a GeoTIFF"
call "$VIEWER" GET "/insar/datasets/$DATASET/epochs/$((EPOCHS - 1))/grid"; expect 200 "the last grid"
[[ $(json 'len(d["values"])') == $((GW * GH)) ]] || fail "the grid has width × height values"
call "$VIEWER" GET "/insar/datasets/$DATASET/profile?from=$(python3 -c "print(f'{$LON-0.05},{$LAT}')")&to=$(python3 -c "print(f'{$LON+0.05},{$LAT}')")&n=50"; expect 200 "a profile"
[[ $(json 'max(v for v in d["values"][-1] if v is not None) > 15') == True ]] || fail "the profile crosses the uplift (over 15 mm on the last date)"
call "$VIEWER" GET "/insar/datasets/$DATASET/point?lon=$LON&lat=$LAT"; expect 200 "a point"
[[ $(json 'd["inside"] and d["points"][-1]["value"] > d["points"][0]["value"] + 10') == True ]] || fail "the summit rises over the series"
call "$ADMIN" DELETE "/insar/datasets/$DATASET"; expect 204 "deleting the dataset"
call "$VIEWER" GET "/insar/datasets/$DATASET"; expect 404 "the deleted dataset"
DATASET=""
pass "InSAR: $EPOCHS epochs on a ${GW}×${GH} grid, the uplift seen in a profile and at the summit, then deleted with its rasters"

# --- A volcano's settings on a version
call "$ADMIN" GET "/volcanoes/$VOLCANO/settings"; expect 200 "volcano settings"
VOL_BACKUP=$(python3 -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1]))["doc"]))' "$W/body")
V=$(json 'd["version"]')
call "$ADMIN" PUT "/volcanoes/$VOLCANO/settings" "{\"version\":$V,\"doc\":{\"hotspots\":{\"radius_km\":500}},\"note\":\"x\"}"; refused 400 "radius_km" "a radius out of range"
call "$ADMIN" PUT "/volcanoes/$VOLCANO/settings" "{\"version\":$V,\"doc\":{\"hotspots\":{\"radius_km\":12}},\"note\":\"e2e-thermal\"}"; expect 200 "a wider radius"
[[ $(json 'd["version"]') == $((V + 1)) ]] || fail "the change is version $((V + 1))"
call "$ADMIN" PUT "/volcanoes/$VOLCANO/settings" "{\"version\":$V,\"doc\":{}}"; expect 409 "a change on the old version"
call "$VIEWER" GET "/volcanoes"; expect 200 "volcanoes"
[[ $(json "[v['tuning']['radius_km'] for v in d['volcanoes'] if v['id'] == '$VOLCANO'][0]") == 12.0 ]] || fail "the new radius applies"
pass "volcano settings: out-of-range refused, a change made on its version applies, a stale one is refused"

echo "thermal end to end: $PASSED checks passed"
