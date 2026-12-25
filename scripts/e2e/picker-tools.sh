#!/usr/bin/env bash
# The picker's analysis tools end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy
# with real sign-ins: P picks with up, down and uncertain first motions, the analyst's Wood-Anderson amplitudes and
# coda durations saved as manual magnitudes (preferred, kept beside the magnitude application's), stale and
# forbidden saves refused, the volcano's Wood-Anderson settings, the similarity service's view of an event and the
# QuakeML export. The test event is deleted at the end.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/events/v1"
VOLCANO=${E2E_VOLCANO:-volcano1}
W=$(mktemp -d /tmp/kaltools.XXXX)
EV="" ADMIN="" PASSED=0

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
iso() { python3 -c 'import datetime,sys; print((datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0) + datetime.timedelta(seconds=float(sys.argv[1]))).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z")' "$1"; }

cleanup() {
  set +e
  [[ -n $EV ]] && call "$ADMIN" DELETE "/events/$EV"
  rm -rf "$W"
}
trap cleanup EXIT

for svc in events similarity; do
  [[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/$svc/readyz") == 200 ]] || fail "the $svc service is not ready behind the console"
done
pass "the events and similarity services are ready behind the console's proxy"

ADMIN=$(signin admin@kaldera.local dev-admin-password-123 picker)
ANALYST=$(signin analyst@kaldera.local dev-analyst-password-123 picker)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123 picker)
pass "admin, analyst and viewer signed in with tokens for the picker"

# --- The volcano's settings carry the Wood-Anderson formula (defaults filled by the service)
call "$ADMIN" GET "/volcanoes"; expect 200 "volcano settings"
python3 - "$W/body" "$VOLCANO" <<'PY' || fail "magnitude.wa of $VOLCANO"
import json, sys
d = json.load(open(sys.argv[1]))
vs = d["volcanoes"]
v = next(x for x in vs if x.get("id") == sys.argv[2])
wa = (v.get("magnitude") or {}).get("wa")
assert wa and wa["amplitude"] in ("zero-to-peak", "peak-to-peak") and wa["a"] > 0, wa
PY
pass "the volcano's magnitude settings give the Wood-Anderson amplitude kind and constants"

# --- An event with P picks marked up, down and uncertain
call "$ADMIN" GET "/event-types"; expect 200 "event types"
TYPE=$(json '[t["code"] for t in (d if isinstance(d, list) else d.get("types", [])) if t.get("active")][0]')
T0=$(iso -600)
P1=$(iso -599) P2=$(iso -598.6) P3=$(iso -598.2)
BODY=$(python3 - "$VOLCANO" "$TYPE" "$T0" "$P1" "$P2" "$P3" <<'PY'
import json, sys
v, t, t0, p1, p2, p3 = sys.argv[1:]
picks = [
  {"sid": "FDSN:XX_E2E1_00_H_H_Z", "phase": "P", "time": p1, "polarity": "up", "mode": "manual"},
  {"sid": "FDSN:XX_E2E2_00_H_H_Z", "phase": "P", "time": p2, "polarity": "down", "mode": "manual"},
  {"sid": "FDSN:XX_E2E3_00_H_H_Z", "phase": "P", "time": p3, "polarity": "uncertain", "mode": "manual"},
]
print(json.dumps({"volcano": v, "time": t0, "duration_s": 30, "type": t, "evaluation_mode": "manual", "evaluation_status": "preliminary", "note": "e2e-picker-tools", "picks": picks}))
PY
)
call "$ANALYST" POST /events "$BODY"; expect 201 "analyst saves an event with first motions"
EV=$(json 'd["id"]')
VER=$(json 'd["version"]')
[[ $(json '",".join(sorted(p["polarity"] for p in d["picks"]))') == "down,uncertain,up" ]] || fail "polarities kept"
pass "P picks keep up, down and uncertain first motions (event $EV)"

call "$ANALYST" POST /events "${BODY/\"uncertain\"/\"sideways\"}"; expect 400 "unknown polarity"
pass "an unknown polarity is refused"

call "$ANALYST" GET "/events/$EV/quakeml"; expect 200 "QuakeML of the event"
grep -q "undecidable" "$W/body" || fail "uncertain exported as undecidable"
pass "QuakeML exports the uncertain first motion as undecidable"

# --- The analyst's magnitude
REVIEW=$(python3 - "$VER" "$P1" "$P2" "$(iso -590)" "$(iso -585)" <<'PY'
import json, sys
ver, p1, p2, e1, e2 = sys.argv[1:]
amps = [
  {"sid": "FDSN:XX_E2E1_00_H_H_E", "type": "AML", "value": 0.8, "unit": "mm", "begin": p1, "end": p1, "method": "wa-zp-manual-v1", "magnitude_type": "ML", "station_magnitude": 1.42},
  {"sid": "FDSN:XX_E2E2_00_H_H_E", "type": "AML", "value": 9.5, "unit": "mm", "begin": p2, "end": p2, "method": "wa-zp-manual-v1", "magnitude_type": "ML", "station_magnitude": 2.6, "excluded": True},
  {"sid": "FDSN:XX_E2E1_00_H_H_Z", "type": "END", "value": 11.0, "unit": "s", "begin": p1, "end": e1, "method": "coda-manual-v1", "magnitude_type": "Md", "station_magnitude": 1.3},
  {"sid": "FDSN:XX_E2E2_00_H_H_Z", "type": "END", "value": 15.6, "unit": "s", "begin": p2, "end": e2, "method": "coda-manual-v1", "magnitude_type": "Md", "station_magnitude": 1.5},
]
mags = [
  {"type": "ML", "value": 1.42, "method": "ML-wa-manual-v1", "station_count": 1, "uncertainty": None},
  {"type": "Md", "value": 1.4, "method": "Md-coda-manual-v1", "station_count": 2, "uncertainty": 0.15},
]
print(json.dumps({"based_on_version": int(ver), "amplitudes": amps, "magnitudes": mags, "preferred": "ML"}))
PY
)
call "$VIEWER" PUT "/events/$EV/magnitude" "$REVIEW"; expect 403 "viewer saves a magnitude"
pass "a viewer may not save a magnitude"

call "$ANALYST" PUT "/events/$EV/magnitude" "${REVIEW/\"based_on_version\": $VER/\"based_on_version\": $((VER + 5))}"; expect 409 "stale magnitude"
pass "a magnitude measured on another version of the event is refused"

call "$ANALYST" PUT "/events/$EV/magnitude" "${REVIEW/\"AML\", \"value\": 0.8/\"XYZ\", \"value\": 0.8}"; expect 400 "unknown amplitude type"
pass "an amplitude of an unknown type is refused"

call "$ANALYST" PUT "/events/$EV/magnitude" "$REVIEW"; expect 200 "analyst saves the magnitude"
python3 - "$W/body" "$VER" <<'PY' || fail "saved magnitude"
import json, sys
d = json.load(open(sys.argv[1]))
assert d["version"] == int(sys.argv[2]), "the event version moves on a magnitude save"
assert d["magnitude_type"] == "ML" and abs(d["magnitude"] - 1.42) < 1e-9, (d["magnitude_type"], d["magnitude"])
assert d["magnitude_method"] == "ML-wa-manual-v1" and d["energy_j"] and d["energy_method"] == "GR-1956"
manual = [a for a in d["amplitudes"] if a["evaluation_mode"] == "manual"]
assert len(manual) == 4 and all(a.get("author") for a in manual), manual
assert [a["sid"] for a in manual if a.get("excluded")] == ["FDSN:XX_E2E2_00_H_H_E"]
types = {m["type"]: m for m in d["magnitudes"]}
assert types["ML"]["evaluation_mode"] == "manual" and types["Md"]["station_count"] == 2
PY
pass "the analyst's amplitudes and ML are stored as manual values, ML preferred with its energy"

call "$ANALYST" GET "/events/$EV/revisions"; expect 200 "revisions"
[[ $(json 'any(r["action"] == "measure" for r in d["revisions"])') == True ]] || fail "measure revision"
pass "the save is recorded in the event's history"

CLEAR=$(python3 -c 'import json,sys; print(json.dumps({"based_on_version": int(sys.argv[1]), "amplitudes": [], "magnitudes": [], "preferred": ""}))' "$VER")
call "$ANALYST" PUT "/events/$EV/magnitude" "$CLEAR"; expect 200 "analyst clears the magnitude"
[[ $(json 'len([a for a in d["amplitudes"] if a["evaluation_mode"] == "manual"])') == 0 ]] || fail "manual amplitudes cleared"
[[ $(json 'any(m.get("evaluation_mode") == "manual" for m in d["magnitudes"])') == False ]] || fail "manual magnitudes cleared"
pass "clearing the analyst's values leaves only the magnitude application's"

# --- The analyst's focal mechanism, saved with the event and exported in QuakeML
MECH=$(python3 -c 'import json,sys; print(json.dumps({"based_on_version": int(sys.argv[1]), "mechanism": {
  "nodal_plane_1": {"strike": 120, "dip": 60, "rake": -90}, "nodal_plane_2": {"strike": 300, "dip": 30, "rake": -90},
  "p_axis": {"trend": 30, "plunge": 75}, "t_axis": {"trend": 210, "plunge": 15}, "station_polarity_count": 3, "misfit": 0,
  "plane_uncertainty_deg": 20, "quality": "C", "method": "first-motion-grid-v1", "origin_method": ""}}))' "$VER")
call "$VIEWER" PUT "/events/$EV/mechanism" "$MECH"; expect 403 "viewer saves a mechanism"
call "$ANALYST" PUT "/events/$EV/mechanism" "${MECH/\"strike\": 120/\"strike\": 400}"; expect 400 "a strike above 360"
call "$ANALYST" PUT "/events/$EV/mechanism" "$MECH"; expect 200 "analyst saves the mechanism"
[[ $(json 'd["focal_mechanism"]["nodal_plane_2"]["strike"] == 300 and d["focal_mechanism"]["evaluation_mode"] == "manual" and d["version"] == '"$VER") == True ]] || fail "the saved mechanism"
call "$ANALYST" GET "/events/$EV/quakeml"; expect 200 "QuakeML with the mechanism"
grep -q '<nodalPlane2><strike><value>300</value>' "$W/body" && grep -q '<preferredFocalMechanismID>' "$W/body" || fail "QuakeML has no FocalMechanism with nodal planes"
call "$ANALYST" PUT "/events/$EV/mechanism" "{\"based_on_version\": $VER, \"mechanism\": null}"; expect 200 "analyst removes the mechanism"
[[ $(json 'd["focal_mechanism"] is None') == True ]] || fail "the mechanism removed"
pass "a focal mechanism is saved with the event (not by a viewer, not out of range), exported as a QuakeML FocalMechanism and removed"

# --- The similarity service as the Similar events and Refine panels read it
SIM=$(signin analyst@kaldera.local dev-analyst-password-123 similarity)
call "$SIM" GET "/api/similarity/v1/events/$EV"
[[ $CODE == 200 || $CODE == 404 ]] || fail "similarity view of the event: got $CODE"
pass "the similarity service answers for the event ($CODE: processed or not yet)"
call "$SIM" GET "/api/similarity/v1/families?volcano=$VOLCANO"; expect 200 "families"
FEV=$(json 'next((f["master"] for f in d["families"] if f.get("master")), "")')
if [[ -n $FEV ]]; then
  call "$SIM" GET "/api/similarity/v1/events/$FEV"; expect 200 "similarity view of a family's master event"
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert isinstance(d["similar"], list) and all("cc" in s and "event" in s for s in d["similar"])' "$W/body" || fail "similar list"
  pass "a family's event lists its neighbours with CC"
fi

echo "OK: $PASSED checks passed"
