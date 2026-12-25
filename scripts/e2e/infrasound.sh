#!/usr/bin/env bash
# Infrasound and dome tracking end to end, against the running demo (scripts/local/demo.sh up, which runs the service on
# simulated array data and the camera simulator's stills), through the console's proxy with real sign-ins: who may do
# what, the volcano's array settings (versioned, 409 on a stale write, rollback), array geometry and its vent bearing,
# the PMCC window series, explosion detections near the vent reported to the catalogue, the alarm endpoint and the
# alarm board's infrasound source, and per-camera dome profiles, rockfall counts beside the seismic count, and camera
# settings changes. Every settings change is undone at the end.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/infrasound/v1"
VOLCANO=${E2E_VOLCANO:-volcano1}
WAIT_S=${E2E_WAIT_S:-1500}
W=$(mktemp -d /tmp/kalifs.XXXX)
ADMIN="" SETTINGS_V="" CAM_NEW="" CAM_OLD="" CAM_SID="" PASSED=0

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
signin() { # signin <email> <password> <audience>
  local user
  user=$(session "$1" "$2")
  [[ ${E2E_SESSION_TOKENS:-} == 1 ]] && { echo "$user"; return; }
  curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" -d "{\"audience\":\"$3\",\"ttl_seconds\":1800}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "token exchange for $1 ($3)"
}

cleanup() {
  set +e
  if [[ -n $SETTINGS_V ]]; then
    call "$ADMIN" GET "/settings/$VOLCANO"
    local cur
    cur=$(json 'd["version"]')
    [[ $cur != "$SETTINGS_V" ]] && call "$ADMIN" POST "/settings/$VOLCANO/rollback" "{\"to\":$SETTINGS_V,\"version\":$cur}"
  fi
  if [[ -n $CAM_NEW ]]; then
    call "$CADMIN" GET /cameras
    local v
    v=$(json '[c["version"] for c in d["cameras"] if c["sid"] == "'"$CAM_NEW"'"][0]')
    call "$CADMIN" DELETE "/cameras/$CAM_NEW?version=$v"
  fi
  if [[ -n $CAM_OLD ]]; then
    call "$CADMIN" GET /cameras
    local v
    v=$(json '[c["version"] for c in d["cameras"] if c["sid"] == "'"$CAM_SID"'"][0]')
    call "$CADMIN" PUT "/cameras/$CAM_SID" "$(python3 -c 'import json,sys; b=json.loads(sys.argv[1]); b["version"]=int(sys.argv[2]); print(json.dumps(b))' "$CAM_OLD" "$v")"
  fi
  rm -rf "$W"
}
trap cleanup EXIT

for svc in infrasound events alarms; do
  [[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/$svc/readyz") == 200 ]] || fail "the $svc service is not ready behind the console"
done
pass "the infrasound, events and alarms services are ready behind the console's proxy"

ADMIN=$(signin admin@kaldera.local dev-admin-password-123 infrasound)
ANALYST=$(signin analyst@kaldera.local dev-analyst-password-123 infrasound)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123 infrasound)
CAT=$(signin admin@kaldera.local dev-admin-password-123 picker)
BOARD=$(signin viewer@kaldera.local dev-viewer-password-123 alarms)
# Dome tracking is the Cameras app's view of the infrasound service.
CADMIN=$(signin admin@kaldera.local dev-admin-password-123 cameras)
CVIEWER=$(signin viewer@kaldera.local dev-viewer-password-123 cameras)
pass "admin, analyst and viewer signed in with tokens for the Infrasound app"

# --- Who may do what
call "" GET /arrays; expect 401 "no token"
call "$VIEWER" GET /arrays; expect 200 "viewer lists arrays"
call "$CVIEWER" GET /cameras; expect 200 "viewer lists cameras"
call "$VIEWER" GET /settings; expect 200 "viewer reads settings"
call "$VIEWER" PUT "/settings/$VOLCANO" '{}'; expect 403 "viewer writes settings"
call "$ANALYST" PUT "/settings/$VOLCANO" '{}'; expect 403 "analyst writes settings"
call "$CVIEWER" PUT "/cameras/FDSN:XX_ST01_CM_Y_I_V" '{}'; expect 403 "viewer changes a camera"
call "$VIEWER" POST /settings/import '{}'; expect 403 "viewer imports settings"
pass "viewers and analysts read; only reviewers change array and camera settings"

# --- Settings: versioned, validated, conflict on a stale version, rollback
call "$ADMIN" GET "/settings/$VOLCANO"; expect 200 "the volcano's array settings"
SETTINGS_V=$(json 'd["version"]')
ARRAY=$(json 'd["doc"]["arrays"][0]["id"]')
BAD=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); d["doc"]["arrays"][0]["elements"]=d["doc"]["arrays"][0]["elements"][:2]; print(json.dumps({"version": d["version"], "doc": d["doc"]}))' "$W/body")
GOOD=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); d["doc"]["detection"]["baz_tolerance_deg"]=12; print(json.dumps({"version": d["version"], "doc": d["doc"], "note": "e2e-infrasound"}))' "$W/body")
call "$ADMIN" PUT "/settings/$VOLCANO" "$BAD"; expect 400 "an array of two elements"
call "$ADMIN" PUT "/settings/$VOLCANO" "$GOOD"; expect 200 "a tolerance change"
[[ $(json 'd["version"]') == $((SETTINGS_V + 1)) ]] || fail "the version goes up by one"
call "$ADMIN" PUT "/settings/$VOLCANO" "$GOOD"; expect 409 "a write on a stale version"
call "$ADMIN" GET "/settings/$VOLCANO/history"; expect 200 "history"
[[ $(json 'd["versions"][0]["note"]') == e2e-infrasound ]] || fail "history lists the change first"
call "$ADMIN" POST "/settings/$VOLCANO/rollback" "{\"to\":$SETTINGS_V,\"version\":$((SETTINGS_V + 1))}"; expect 200 "rollback"
[[ $(json 'd["doc"]["detection"]["baz_tolerance_deg"]') != 12 ]] || fail "rollback restores the tolerance"
call "$ADMIN" GET /settings/export; expect 200 "export"
EXPORT=$(cat "$W/body")
call "$ADMIN" POST "/settings/import?dry_run=true" "$EXPORT"; expect 200 "a dry-run import of the export"
[[ $(json 'd["applied"]') == False ]] || fail "a dry run applies nothing"
pass "settings v$SETTINGS_V: a 2-element array is refused, a change and its 409, history, rollback, export and dry-run import"

# --- Arrays and the PMCC series
call "$VIEWER" GET "/arrays?volcano=$VOLCANO"; expect 200 "arrays"
python3 - "$W/body" "$ARRAY" <<'PY' || fail "array geometry"
import json, sys
d, aid = json.load(open(sys.argv[1])), sys.argv[2]
a = next(a for a in d["arrays"] if a["id"] == aid)
assert a["name"] == f"//infrasound.openkaldera.org/arrays/{aid}", a["name"]
assert len(a["elements"]) >= 3 and a["aperture_m"] > 0 and a["vent"] is not None
assert 0 <= a["vent"]["azimuth_deg"] < 360 and a["vent"]["distance_km"] > 0
PY
pass "array $ARRAY: $(json 'len(d["arrays"][0]["elements"])') elements, aperture $(json 'd["arrays"][0]["aperture_m"]') m, vent at $(json 'd["arrays"][0]["vent"]["azimuth_deg"]')° $(json 'd["arrays"][0]["vent"]["distance_km"]') km"
VENT_BAZ=$(json '[a for a in d["arrays"] if a["id"] == "'"$ARRAY"'"][0]["vent"]["azimuth_deg"]')

deadline=$((SECONDS + 600))
until call "$VIEWER" GET "/arrays/$ARRAY/windows" && [[ $CODE == 200 && $(json 'len(d["t"])') -ge 10 ]]; do
  ((SECONDS < deadline)) || fail "no processed windows within 10 minutes"
  sleep 15
done
python3 - "$W/body" <<'PY' || fail "window series"
import json, sys
d = json.load(open(sys.argv[1]))
n = len(d["t"])
assert all(len(d[k]) == n for k in ("baz_deg", "velocity_m_s", "correlation", "rms_pa"))
assert d["t"] == sorted(d["t"]) and all(b - a == d["step_s"] * 1000 for a, b in zip(d["t"], d["t"][1:]) if b - a <= d["step_s"] * 1000)
assert all(c is None or -1 <= c <= 1 for c in d["correlation"])
PY
call "$VIEWER" GET "/arrays/$ARRAY/windows?from=2026-01-01T00:00:00Z&to=2026-02-01T00:00:00Z"; expect 400 "a window span over 7 days"
call "$VIEWER" GET "/arrays/nope/windows"; expect 404 "an unknown array"
pass "PMCC windows on a ${VENT_BAZ}° vent bearing: columnar, sorted, on the step grid; long spans and unknown arrays refused"

# --- Detections near the vent, reported to the catalogue
deadline=$((SECONDS + WAIT_S))
until call "$VIEWER" GET "/detections?volcano=$VOLCANO&kind=explosion" && [[ $CODE == 200 && $(json 'len([x for x in d["detections"] if x["event_id"] and x["catalogue"] != "matched"])') -ge 1 ]]; do
  ((SECONDS < deadline)) || fail "no explosion reported to the catalogue within $WAIT_S s"
  sleep 20
done
python3 - "$W/body" <<'PY' || fail "detection shape"
import json, sys
for x in json.load(open(sys.argv[1]))["detections"]:
    assert x["kind"] == "explosion" and abs(x["baz_dev_deg"]) <= 15, x
    assert 250 <= x["velocity_m_s"] <= 500 and x["correlation"] >= 0.5 and x["reduced_pa"] > 0, x
    assert x["origin"] < x["onset"], x
PY
DET=$(json '[x for x in d["detections"] if x["event_id"] and x["catalogue"] != "matched"][0]["id"]')
EV=$(json '[x for x in d["detections"] if x["event_id"] and x["catalogue"] != "matched"][0]["event_id"]')
call "$VIEWER" GET "/detections/$DET"; expect 200 "one detection"
[[ $(json 'd["asr"] is None or d["asr"] > 0') == True ]] || fail "acoustic-seismic ratio"
pass "explosion $DET: baz $(json 'd["baz_deg"]')° ($(json 'd["baz_dev_deg"]')° off the vent), $(json 'd["velocity_m_s"]') m/s, CC $(json 'd["correlation"]'), $(json 'd["reduced_pa"]') Pa·km, ASR $(json 'd["asr"]')"
call "$CAT" GET "/api/events/v1/events/$EV"; expect 200 "catalogue event $EV"
[[ $(json 'd["evaluation_mode"]') == automatic ]] || fail "event $EV stays automatic"
[[ $(json '"infrasound" in (d.get("method") or "") or "infrasound" in (d.get("note") or "")') == True ]] || fail "event $EV names the infrasound method"
pass "catalogue event $EV is automatic and names the infrasound array method"
call "$VIEWER" GET "/detections?volcano=$VOLCANO&kind=degassing"; expect 200 "degassing"
[[ $(json 'all(x["event_id"] is None for x in d["detections"])') == True ]] || fail "degassing stays out of the catalogue"
pass "$(json 'len(d["detections"])') degassing detections, none in the catalogue"

# --- Alarms
call "$VIEWER" GET "/alarms?volcano=$VOLCANO"; expect 200 "alarms"
[[ $(json 'all(a["level"] in ("watch", "warning") and a["value"] >= a["threshold"] for a in d["alarms"])') == True ]] || fail "alarm shape"
FIRING=$(json 'len(d["alarms"])')
call "$BOARD" GET "/api/alarms/v1/alarms?state=all&source=infrasound&limit=100"; expect 200 "the alarm board's infrasound source"
pass "$FIRING explosion alarms stand; the alarm board lists the infrasound source ($(json 'len(d["alarms"])') alarms there)"

# --- Dome and rockfall tracking
call "$CVIEWER" GET /cameras; expect 200 "cameras"
CAM=$(json '[c["sid"] for c in d["cameras"] if c["volcano"] == "'"$VOLCANO"'" and c["kind"] == "visible"][0]')
NEW=$(json '([s["sid"] for s in (d["streams"] or []) if not s["configured"]] or [""])[0]')
deadline=$((SECONDS + 900))
until call "$CVIEWER" GET "/cameras/$CAM/profiles?points=all" && [[ $CODE == 200 && $(json 'len(d["profiles"])') -ge 1 ]]; do
  ((SECONDS < deadline)) || fail "no dome profile of $CAM within 15 minutes"
  sleep 20
done
python3 - "$W/body" <<'PY' || fail "profiles"
import json, sys
d = json.load(open(sys.argv[1]))
p = d["profiles"][0]
assert d["reference"] == p["time"] and p["volume_change_m3"] == 0
assert len(p["x_m"]) == len(p["h_m"]) >= 10 and p["height_m"] > 0 and 0 <= p["quality"] <= 1
PY
pass "$CAM: $(json 'len(d["profiles"])') dome profiles, latest $(json 'd["profiles"][-1]["height_m"]') m high, ΔV $(json 'd["profiles"][-1]["volume_change_m3"]') m³"
call "$CVIEWER" GET "/cameras/$CAM/counts"; expect 200 "hourly counts"
[[ $(json 'len(d["t"]) == len(d["rockfall"]) == len(d["incandescence"]) == len(d["linked"]) and (d["seismic"] is None or len(d["seismic"]) == len(d["t"]))') == True ]] || fail "counts shape"
[[ $(json 'all(l <= r for l, r in zip(d["linked"], d["rockfall"]))') == True ]] || fail "linked rockfalls are rockfalls"
pass "48 h of counts: $(json 'sum(d["rockfall"])') camera rockfalls ($(json 'sum(d["linked"])') linked), $(json 'sum(d["incandescence"])') glowing stills, seismic $(json 'd["seismic_type"]') $(json 'None if d["seismic"] is None else sum(d["seismic"])')"
call "$CVIEWER" GET "/cameras/$CAM/detections?from=$(python3 -c 'import datetime as t; print((t.datetime.now(t.timezone.utc) - t.timedelta(days=7)).strftime("%Y-%m-%dT%H:00:00Z"))')"; expect 200 "a week of camera detections, as the Dome view lists them"
python3 - "$W/body" <<'PY' || fail "camera detection list"
import json, sys
ds = json.load(open(sys.argv[1]))["detections"]
assert [d["time"] for d in ds] == sorted(d["time"] for d in ds), "oldest first"
for d in ds:
    assert d["kind"] in ("rockfall", "incandescence") and d["roi_id"] and d["value"] >= 0, d
    assert d["event_id"] is None or d["kind"] == "rockfall", d
PY
pass "a week of $CAM detections for the Dome view's list: $(json 'sum(1 for x in d["detections"] if x["kind"] == "rockfall")') rockfall ($(json 'sum(1 for x in d["detections"] if x["event_id"])') linked), $(json 'sum(1 for x in d["detections"] if x["kind"] == "incandescence")') incandescence"
call "$CVIEWER" GET "/cameras/FDSN:XX_NOPE_00_Y_I_V/profiles"; expect 404 "an untracked camera"

call "$CADMIN" GET /cameras
CAM_V=$(json '[c["version"] for c in d["cameras"] if c["sid"] == "'"$CAM"'"][0]')
BODY=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); c=[c for c in d["cameras"] if c["sid"] == sys.argv[2]][0]; print(json.dumps({k: v for k, v in c.items() if k not in ("name", "sid", "updated_by", "updated_at", "processed_to", "error", "latest_profile")}))' "$W/body" "$CAM")
CAM_SID=$CAM CAM_OLD=$BODY
CHANGED=$(python3 -c 'import json,sys; b=json.loads(sys.argv[1]); b["label"]="e2e label"; print(json.dumps(b))' "$BODY")
OUTSIDE=$(python3 -c 'import json,sys; b=json.loads(sys.argv[1]); b["rois"]=[{"id":"x","kind":"rockfall","x":0.9,"y":0.9,"w":0.3,"h":0.3}]; print(json.dumps(b))' "$BODY")
call "$CADMIN" PUT "/cameras/$CAM" "$OUTSIDE"; expect 400 "an ROI outside the image"
call "$CADMIN" PUT "/cameras/$CAM" "$CHANGED"; expect 200 "a label change"
[[ $(json 'd["version"]') == $((CAM_V + 1)) && $(json 'd["label"]') == "e2e label" ]] || fail "the camera's version and label"
call "$CADMIN" PUT "/cameras/$CAM" "$CHANGED"; expect 409 "a camera write on a stale version"
pass "camera settings: an ROI outside the image is refused, a change bumps the version, a stale write is 409 (restored at the end)"

if [[ -n $NEW ]]; then
  call "$CADMIN" PUT "/cameras/$NEW" "{\"version\":0,\"volcano\":\"$VOLCANO\",\"kind\":\"visible\",\"rois\":[]}"; expect 201 "a new camera"
  CAM_NEW=$NEW
  call "$CADMIN" DELETE "/cameras/$NEW?version=0"; expect 409 "a delete on a stale version"
  call "$CADMIN" DELETE "/cameras/$NEW?version=1"; expect 204 "stop tracking"
  CAM_NEW=""
  call "$CADMIN" PUT "/cameras/FDSN:XX_NOPE_00_Y_I_V" "{\"version\":0,\"volcano\":\"$VOLCANO\"}"; expect 400 "a stream that does not exist"
  pass "a new camera on $NEW is tracked and stopped; a delete on a stale version is 409; an unknown stream is refused"
fi

echo "e2e-infrasound: $PASSED checks passed"
