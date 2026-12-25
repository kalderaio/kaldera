#!/usr/bin/env bash
# Interactive location and on-demand relocation end to end, against the running demo (scripts/local/demo.sh up), through
# the console's proxy with real sign-ins: a trial location of an event's picks (weights, a model of the volcano's
# choice, a fixed depth) that stores nothing, refusals for a reader and for bad requests, saving the trial as the
# analyst's origin (manual, with its options) and refusing a stale one; then a relocation run queued by a reviewer,
# refused to an analyst, worked by the locator, and accepted (or discarded when it fails). Test events are deleted.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/events/v1"
VOLCANO=${E2E_VOLCANO:-volcano1}
RUN_WAIT_S=${E2E_RUN_WAIT_S:-240}
W=$(mktemp -d /tmp/kallocate.XXXX)
EVS=() ADMIN="" RUN="" PASSED=0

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
  [[ -n $RUN ]] && call "$ADMIN" POST "/relocations/$RUN/discard" >/dev/null
  for ev in ${EVS[@]+"${EVS[@]}"}; do call "$ADMIN" DELETE "/events/$ev"; done
  rm -rf "$W"
}
trap cleanup EXIT

for svc in events locator; do
  [[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/$svc/readyz") == 200 ]] || fail "the $svc service is not ready behind the console"
done
pass "the events and locator services are ready behind the console's proxy"

ADMIN=$(signin admin@kaldera.local dev-admin-password-123 picker)
ANALYST=$(signin analyst@kaldera.local dev-analyst-password-123 picker)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123 picker)
pass "admin, analyst and viewer signed in with tokens for the picker"

# --- The volcano's models and stations: synthetic P and S times from a source under the summit
call "$ADMIN" GET "/volcanoes"; expect 200 "volcano settings"
cp "$W/body" "$W/volcanoes.json"
call "$ADMIN" GET "/api/fdsnws/v1/inventory"; expect 200 "station inventory"
cp "$W/body" "$W/inventory.json"
call "$ADMIN" GET "/event-types"; expect 200 "event types"
TYPE=$(json '[t["code"] for t in (d if isinstance(d, list) else d.get("types", [])) if t.get("active")][0]')

# Writes $W/event-<n>.json (a new event) and prints the model names, the first being the volcano's own.
python3 - "$W" "$VOLCANO" "$TYPE" <<'PY' > "$W/models" || fail "a volcano with a summit, a model and at least 4 positioned stations"
import datetime, json, math, sys
w, vol, typ = sys.argv[1:]
vs = json.load(open(f"{w}/volcanoes.json"))
vs = vs["volcanoes"] if isinstance(vs, dict) else vs
v = next(x for x in vs if x["id"] == vol)
loc = v.get("location") or {}
s = loc.get("summit") or {}
lat0, lon0 = s.get("latitude", s.get("lat")), s.get("longitude", s.get("lon"))
assert lat0 is not None and lon0 is not None, "summit"
names = [m["name"] for m in [loc.get("model")] + (loc.get("models") or []) if m and m.get("name") and m.get("layers")]
names = list(dict.fromkeys(names)) + ["homogeneous"]
own = set(v.get("stations") or [])
inv = json.load(open(f"{w}/inventory.json"))
sts = [(n["code"], st) for n in inv.get("networks") or [] for st in n.get("stations") or [] if st.get("latitude") or st.get("longitude")]
if own:
    sts = [x for x in sts if f"{x[0]}.{x[1]['code']}" in own] or sts
def km(st):
    dx = (st["longitude"] - lon0) * 111.19 * math.cos(math.radians(lat0)); dy = (st["latitude"] - lat0) * 111.19
    return math.hypot(dx, dy)
sts = sorted(sts, key=lambda x: km(x[1]))[:6]
assert len(sts) >= 4, f"{len(sts)} stations"
now = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
for n, minutes in enumerate((30, 25, 20)):
    t0 = now - datetime.timedelta(minutes=minutes)
    picks = []
    for net, st in sts:
        r = math.hypot(km(st), 2.0 + 0.3 * n + st.get("elevation_m", 0) / 1000)
        sid = f"FDSN:{net}_{st['code']}_00_H_H_Z"
        for ph, vel in (("P", 3.0), ("S", 3.0 / 1.73)):
            t = t0 + datetime.timedelta(seconds=r / vel)
            picks.append({"sid": sid, "phase": ph, "time": t.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z", "uncertainty_s": 0.05, "mode": "manual"})
    json.dump({"volcano": vol, "time": t0.strftime("%Y-%m-%dT%H:%M:%SZ"), "duration_s": 20, "type": typ, "evaluation_mode": "manual",
               "evaluation_status": "preliminary", "note": "e2e-picker-locate", "picks": picks}, open(f"{w}/event-{n}.json", "w"))
print(" ".join(names))
PY
read -r -a MODELS < "$W/models"
pass "the volcano offers the models: ${MODELS[*]}"

for n in 0 1 2; do
  call "$ANALYST" POST /events "$(cat "$W/event-$n.json")"; expect 201 "analyst saves event $n"
  EVS+=("$(json 'd["id"]')")
done
EV=${EVS[0]}
call "$ANALYST" GET "/events/$EV"; expect 200 "the event"
VER=$(json 'd["version"]')
pass "three events with P and S picks saved (${EVS[*]})"

# --- A trial: nothing stored
TRIAL=$(python3 - "$W/event-0.json" "${MODELS[1]:-${MODELS[0]}}" <<'PY'
import json, sys
e = json.load(open(sys.argv[1]))
picks = [{"sid": p["sid"], "phase": p["phase"], "time": p["time"], "uncertainty_s": p["uncertainty_s"], "weight": 1} for p in e["picks"]]
picks[0]["weight"] = 0
picks[1]["weight"] = 0.5
print(json.dumps({"picks": picks, "model": sys.argv[2], "depth_km": None}))
PY
)
call "$VIEWER" POST "/api/locator/v1/events/$EV/locate" "$TRIAL"; expect 403 "a viewer locates"
pass "a viewer may not run a trial location"
call "$ANALYST" POST "/api/locator/v1/events/$EV/locate" '{"picks": [], "model": null}'; expect 422 "no picks"
call "$ANALYST" POST "/api/locator/v1/events/$EV/locate" "${TRIAL/\"depth_km\": null/\"depth_km\": 999}"; expect 422 "a depth out of range"
call "$ANALYST" POST "/api/locator/v1/events/$EV/locate" "${TRIAL/\"model\": \"/\"model\": \"no-such-}"; expect 422 "an unknown model"
pass "a trial without picks, with a depth out of range or with an unknown model cannot be located (422)"

call "$ANALYST" POST "/api/locator/v1/events/$EV/locate" "$TRIAL"; expect 200 "trial location"
cp "$W/body" "$W/trial.json"
python3 - "$W/trial.json" "$VER" "${MODELS[1]:-${MODELS[0]}}" <<'PY' || fail "trial result"
import json, sys
d = json.load(open(sys.argv[1]))
o = d["origin"]
assert d["based_on_version"] == int(sys.argv[2]) and d["options"]["model"] == sys.argv[3], d["options"]
assert all(k in o for k in ("time", "latitude", "longitude", "depth_km", "rms_s", "azimuthal_gap_deg", "used_phase_count")), o
assert o["semi_major_km"] is not None and o["depth_uncertainty_km"] is not None, "ellipse and depth uncertainty"
ws = {(w["sid"], w["phase"]): w["weight"] for w in d["options"]["weights"]}
assert sorted(ws.values()) == [0, 0.5], ws
a0 = d["arrivals"][0]
assert a0["residual_s"] is not None and a0["weight"] == 0, "a pick turned off keeps its residual"
PY
pass "the trial returns origin time, position, depth, RMS, gap, phases, ellipse and depth uncertainty, with residuals for every pick"
call "$ANALYST" GET "/events/$EV"; expect 200 "the event after the trial"
[[ $(json 'd["version"]') == "$VER" && $(json 'len([o for o in d["origins"] if o["evaluation_mode"] == "manual"])') == 0 ]] || fail "a trial stores nothing"
pass "a trial stores nothing"

FIXED=${TRIAL/\"depth_km\": null/\"depth_km\": 1.5}
call "$ANALYST" POST "/api/locator/v1/events/$EV/locate" "$FIXED"; expect 200 "trial at a fixed depth"
[[ $(json 'd["origin"]["depth_km"] == 1.5 and d["origin"]["depth_uncertainty_km"] is None and d["options"]["depth_km"] == 1.5') == True ]] || fail "fixed depth"
cp "$W/body" "$W/fixed.json"
pass "a fixed depth is kept, with no depth uncertainty"

# --- Saving the trial as the analyst's origin (as the panel does)
SAVE=$(python3 - "$W/fixed.json" <<'PY'
import json, sys
r = json.load(open(sys.argv[1]))
o = {k: v for k, v in r["origin"].items() if k not in ("id", "author", "created_at", "arrivals", "options")}
o.update(method=("manual-" + o["method"])[:64], evaluation_mode="manual", evaluation_status="confirmed", options=r["options"])
arr = [{**a, **{k: (a[k] if a[k] is not None else 0) for k in ("residual_s", "distance_km", "azimuth_deg", "weight")}} for a in r["arrivals"]]
print(json.dumps({"based_on_version": r["based_on_version"], "origin": o, "arrivals": arr}))
PY
)
call "$VIEWER" PUT "/events/$EV/origin" "$SAVE"; expect 403 "a viewer saves an origin"
call "$ANALYST" PUT "/events/$EV/origin" "${SAVE/\"based_on_version\": $VER/\"based_on_version\": $((VER + 5))}"; expect 409 "a stale trial"
call "$ANALYST" PUT "/events/$EV/origin" "${SAVE/\"evaluation_mode\": \"manual\"/\"evaluation_mode\": \"automatic\"}"; expect 400 "options on an automatic origin"
pass "a reader's, a stale and a mislabelled save are refused"
call "$ANALYST" PUT "/events/$EV/origin" "$SAVE"; expect 200 "analyst saves the trial"
python3 - "$W/body" <<'PY' || fail "the analyst's origin"
import json, sys
d = json.load(open(sys.argv[1]))
o = d["origin"]
assert o["evaluation_mode"] == "manual" and o["method"].startswith("manual-") and o["author"], o
assert o["options"]["depth_km"] == 1.5 and o["options"]["weights"], o["options"]
PY
pass "the trial is the event's preferred origin, manual, with its model, depth and weights recorded"

# --- A relocation run
EVJSON=$(python3 -c 'import json,sys; print(json.dumps(sys.argv[1:]))' "${EVS[@]}")
RUNREQ="{\"volcano\":\"$VOLCANO\",\"events\":$EVJSON,\"options\":{\"cc\":false,\"max_pair_km\":5,\"model\":\"${MODELS[0]}\"},\"selection\":{\"kind\":\"list\",\"label\":\"e2e-picker-locate\"}}"
call "$ANALYST" POST /relocations "$RUNREQ"; expect 403 "an analyst starts a relocation"
pass "an analyst may not start a relocation run"
call "$ADMIN" POST /relocations "${RUNREQ/\"model\":\"${MODELS[0]}\"/\"model\":\"no-such-model\"}"; expect 400 "an unknown model"
pass "a run in an unknown model is refused"
call "$ADMIN" POST /relocations "$RUNREQ"; expect 201 "a reviewer starts a relocation"
RUN=$(json 'd["id"]')
[[ $(json 'd["status"]') == queued && $(json 'd["event_count"]') == 3 ]] || fail "queued run"
pass "a reviewer queues a run of 3 events ($RUN)"
call "$VIEWER" GET "/relocations?volcano=$VOLCANO"; expect 200 "a viewer lists runs"
[[ $(json "any(r['id'] == '$RUN' for r in d['runs'])") == True ]] || fail "the run is listed"
call "$ADMIN" POST "/relocations/$RUN/claim"; expect 403 "a person claims a run"
pass "runs are listed to viewers; only the locator claims them"

STATUS=queued SEEN_PROGRESS=""
for _ in $(seq 1 $((RUN_WAIT_S / 3))); do
  call "$VIEWER" GET "/relocations/$RUN"; expect 200 "the run"
  STATUS=$(json 'd["status"]')
  [[ $STATUS == running && $(json 'd["progress_total"]') != 0 ]] && SEEN_PROGRESS=1
  [[ $STATUS == "done" || $STATUS == failed ]] && break
  sleep 3
done
[[ $STATUS == "done" || $STATUS == failed ]] || fail "the locator finished the run within ${RUN_WAIT_S}s (status $STATUS)"
pass "the locator worked the run to $STATUS${SEEN_PROGRESS:+, reporting progress}"

if [[ $STATUS == "done" ]]; then
  python3 - "$W/body" <<'PY' || fail "run results"
import json, sys
d = json.load(open(sys.argv[1]))
s = d["summary"]
assert s["events"] == 3 and len(d["results"]) == 3, s
assert all(r.get("skipped") or (r["origin"]["method"].startswith("growclust-") and r["before"]) for r in d["results"]), d["results"]
PY
  pass "the done run reports each event relocated with where it was, or skipped with a reason"
  call "$ANALYST" POST "/relocations/$RUN/accept"; expect 403 "an analyst accepts"
  call "$ADMIN" POST "/relocations/$RUN/accept"; expect 200 "a reviewer accepts"
  [[ $(json 'd["status"]') == accepted ]] || fail "accepted"
  WRITTEN=$(json 'd["accepted"]["written"]')
  pass "the reviewer accepts the run: $WRITTEN relocated origins written as reviewed"
  call "$ADMIN" POST "/relocations/$RUN/discard"; expect 409 "discarding an accepted run"
  pass "an accepted run stays accepted"
else
  echo "note: the run failed ($(json 'd["error"]')): the demo may lack waveforms or a GrowClust build"
  call "$ADMIN" POST "/relocations/$RUN/accept"; expect 409 "accepting a failed run"
  pass "a failed run cannot be accepted"
fi
RUN=""

echo "OK: $PASSED checks passed"
