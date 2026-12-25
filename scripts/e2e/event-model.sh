#!/usr/bin/env bash
# The event model end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy with real
# sign-ins: picks stored on their own and listed as unassociated; an event linking them by id; an analyst's moved
# pick becoming a new pick while the original stays unassociated; the locator adding origins without replacing
# earlier ones; a reviewer choosing the preferred origin (refused to an analyst) and returning to the rule; the
# magnitude application measuring again on the new preferred origin, with magnitudes and amplitudes naming their
# origin; a second event refused a preferred origin whose pick the first one uses; QuakeML with picks' own ids,
# arrivals referring to them and magnitudes' originID. With the volcano's picks.associator on, picks of no event
# become an associated event. Test events are deleted.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/events/v1"
VOLCANO=${E2E_VOLCANO:-volcano1}
WAIT_S=${E2E_WAIT_S:-180}
W=$(mktemp -d /tmp/kalevmodel.XXXX)
EVS=() ADMIN="" PASSED=0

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
  for ev in ${EVS[@]+"${EVS[@]}"}; do
    call "$ADMIN" GET "/events/$ev"
    [[ $CODE == 200 ]] || continue
    curl -s -o /dev/null -X DELETE -H "Authorization: Bearer $ADMIN" -H "If-Match: \"$(json 'd["version"]')\"" "$API/events/$ev"
  done
  rm -rf "$W"
}
trap cleanup EXIT

wait_for() { # wait_for <description> <python condition on d> <path>
  local until=$((SECONDS + WAIT_S))
  while ((SECONDS < until)); do
    call "$ADMIN" GET "$3"
    [[ $CODE == 200 && $(json "$2") == True ]] && return 0
    sleep 3
  done
  fail "$1 within ${WAIT_S}s"
}

for svc in events locator magnitude; do
  [[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/$svc/readyz") == 200 ]] || fail "the $svc service is not ready behind the console"
done
pass "the events, locator and magnitude services are ready behind the console's proxy"

ADMIN=$(signin admin@kaldera.local dev-admin-password-123 picker)
ANALYST=$(signin analyst@kaldera.local dev-analyst-password-123 picker)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123 picker)
pass "admin, analyst and viewer signed in with tokens for the picker"

call "$ADMIN" GET "/volcanoes"; expect 200 "volcano settings"
cp "$W/body" "$W/volcanoes.json"
call "$ADMIN" GET "/api/fdsnws/v1/inventory"; expect 200 "station inventory"
cp "$W/body" "$W/inventory.json"

# Synthetic P and S picks of a source under the summit on the nearest stations, 20 minutes ago, and of a second
# source 10 minutes ago, inside the associator's window (the last 15 minutes, up to 2 minutes ago).
python3 - "$W" "$VOLCANO" <<'PY' > "$W/assoc" || fail "a volcano with a summit and at least 4 positioned stations"
import datetime, json, math, sys
w, vol = sys.argv[1:]
vs = json.load(open(f"{w}/volcanoes.json"))
vs = vs["volcanoes"] if isinstance(vs, dict) else vs
v = next(x for x in vs if x["id"] == vol)
loc = v.get("location") or {}
s = loc.get("summit") or {}
lat0, lon0 = s.get("latitude", s.get("lat")), s.get("longitude", s.get("lon"))
assert lat0 is not None and lon0 is not None, "summit"
vp, vpvs = loc.get("vp_km_s", 2.5), loc.get("vp_vs", 1.73)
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
def picks(t0, depth):
    out = []
    for net, st in sts:
        r = math.hypot(km(st), depth + st.get("elevation_m", 0) / 1000)
        for ph, vel in (("P", vp), ("S", vp / vpvs)):
            t = t0 + datetime.timedelta(seconds=r / vel)
            out.append({"sid": f"FDSN:{net}_{st['code']}_00_H_H_Z", "phase": ph, "time": t.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z",
                        "uncertainty_s": 0.05, "probability": 0.9, "mode": "automatic", "method": "phasenet-e2e-v1"})
    return out
t0 = now - datetime.timedelta(minutes=20)
json.dump({"volcano": vol, "picks": picks(t0, 2.0)}, open(f"{w}/picks.json", "w"))
json.dump({"t0": t0.strftime("%Y-%m-%dT%H:%M:%SZ"), "start": (t0 - datetime.timedelta(minutes=1)).strftime("%Y-%m-%dT%H:%M:%SZ"),
           "end": (now + datetime.timedelta(minutes=1)).strftime("%Y-%m-%dT%H:%M:%SZ")}, open(f"{w}/window.json", "w"))
t1 = now - datetime.timedelta(minutes=10)
json.dump({"volcano": vol, "picks": picks(t1, 3.0)}, open(f"{w}/assoc-picks.json", "w"))
print("on" if ((v.get("picks") or {}).get("associator") or {}).get("enabled") else "off")
PY
T0=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["t0"])' "$W/window.json")
START=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["start"])' "$W/window.json")
END=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["end"])' "$W/window.json")

# --- Picks of their own
call "$VIEWER" POST /picks "$(cat "$W/picks.json")"; expect 403 "a viewer stores picks"
call "$ANALYST" POST /picks '{"volcano": "'"$VOLCANO"'", "picks": [{"sid": "nowhere", "phase": "P", "time": "'"$T0"'"}]}'; expect 400 "a bad pick"
call "$ANALYST" POST /picks "$(cat "$W/picks.json")"; expect 201 "an analyst (as a picker) stores picks"
cp "$W/body" "$W/stored.json"
N=$(json 'len(d["picks"])')
[[ $(json 'all(p["id"] and p["method"] == "phasenet-e2e-v1" and p["used_by"] == "" for p in d["picks"])') == True ]] || fail "stored picks"
pass "$N picks stored without an event, each with its own id"
call "$VIEWER" GET "/picks?volcano=$VOLCANO&start=$START&end=$END&state=unassociated"; expect 200 "unassociated picks"
[[ $(python3 -c 'import json,sys; s={p["id"] for p in json.load(open(sys.argv[1]))["picks"]}; u={p["id"] for p in json.load(open(sys.argv[2]))["picks"]}; print(s <= u)' "$W/stored.json" "$W/body") == True ]] ||
  fail "the stored picks are listed as unassociated"
call "$VIEWER" GET "/picks?volcano=$VOLCANO&start=2020-01-01T00:00:00Z&end=2020-01-05T00:00:00Z"; expect 400 "a window over 2 days"
pass "a viewer lists them as unassociated; a window over 2 days is refused"

# --- An event linking them by id, all but the last S pick
BODY=$(python3 - "$W/stored.json" "$VOLCANO" "$T0" <<'PY'
import json, sys
ps = json.load(open(sys.argv[1]))["picks"]
link = [{k: p[k] for k in ("id", "sid", "phase", "time", "uncertainty_s")} for p in ps[:-1]]
print(json.dumps({"volcano": sys.argv[2], "time": sys.argv[3], "duration_s": 30, "type": "VTA", "evaluation_mode": "manual",
                  "evaluation_status": "preliminary", "note": "e2e-event-model", "picks": link}))
PY
)
call "$ANALYST" POST /events "$BODY"; expect 201 "an event linking the picks"
EV=$(json 'd["id"]')
EVS+=("$EV")
python3 - "$W/stored.json" "$W/body" <<'PY' || fail "the event links the stored picks"
import json, sys
ps = json.load(open(sys.argv[1]))["picks"]
ev = json.load(open(sys.argv[2]))
assert {p["id"] for p in ev["picks"]} == {p["id"] for p in ps[:-1]}, "linked by id"
assert all(p["method"] == "phasenet-e2e-v1" for p in ev["picks"]), "the picker's method stays"
PY
call "$VIEWER" GET "/picks?volcano=$VOLCANO&start=$START&end=$END&state=unassociated"; expect 200 "unassociated picks"
LAST=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["picks"][-1]["id"])' "$W/stored.json")
[[ $(json "any(p['id'] == '$LAST' for p in d['picks'])") == True ]] || fail "the last pick is still unassociated"
pass "the event ($EV) links the stored picks by id; the one left out stays unassociated"

# --- The analyst moves the first pick and pulls the last one in
call "$ANALYST" GET "/events/$EV"; expect 200 "the event"
VER=$(json 'd["version"]')
UPD=$(python3 - "$W/body" "$W/stored.json" <<'PY'
import datetime, json, sys
ev = json.load(open(sys.argv[1]))
ps = json.load(open(sys.argv[2]))["picks"]
keep = [{k: p[k] for k in ("id", "sid", "phase", "time", "uncertainty_s")} for p in ev["picks"]]
first = keep[0]
t = datetime.datetime.fromisoformat(first["time"].replace("Z", "+00:00")) + datetime.timedelta(milliseconds=200)
first["time"] = t.isoformat().replace("+00:00", "Z")
first["mode"] = "manual"
last = ps[-1]
keep.append({k: last[k] for k in ("id", "sid", "phase", "time", "uncertainty_s")})
body = {k: ev[k] for k in ("volcano", "time", "duration_s", "type", "evaluation_mode", "evaluation_status", "note")}
body["picks"] = keep
print(json.dumps(body))
json.dump(ev["picks"][0]["id"], open(sys.argv[1] + ".moved", "w"))
PY
)
MOVED=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])))' "$W/body.moved")
curl -s -o "$W/body" -w '%{http_code}' -X PUT -H "Authorization: Bearer $ANALYST" -H 'Content-Type: application/json' -H "If-Match: \"$VER\"" \
  --data "$UPD" "$API/events/$EV" > "$W/code"
CODE=$(cat "$W/code"); expect 200 "the analyst saves"
[[ $(json "'$MOVED' not in [p['id'] for p in d['picks']] and '$LAST' in [p['id'] for p in d['picks']]") == True ]] || fail "moved and pulled"
call "$VIEWER" GET "/picks?volcano=$VOLCANO&start=$START&end=$END&state=unassociated"; expect 200 "unassociated picks"
[[ $(json "any(p['id'] == '$MOVED' for p in d['picks']) and not any(p['id'] == '$LAST' for p in d['picks'])") == True ]] ||
  fail "the moved pick's original is unassociated, the pulled one is not"
pass "a moved pick is a new pick and its original stays unassociated; a pulled-in pick is linked"

# --- Origin history: the locator locates the event; an analyst's origin is added and preferred
# The locator may first have located the version before the analyst's edit; wait for an origin on the current one.
CUR='o["evaluation_mode"] == "automatic" and o["based_on_version"] == d["version"]'
wait_for "an automatic origin" "any($CUR for o in d['origins'])" "/events/$EV"
[[ $(json 'all(a["pick_id"] for o in d["origins"] for a in o["arrivals"])') == True ]] || fail "arrivals refer to picks by id"
AUTO=$(json "[o['id'] for o in d['origins'] if $CUR][0]")
VER=$(json 'd["version"]')
pass "the locator wrote an origin whose arrivals refer to the event's picks by id"
MAN=$(python3 - "$W/body" <<'PY'
import json, sys
ev = json.load(open(sys.argv[1]))
o = next(x for x in ev["origins"] if x["evaluation_mode"] == "automatic" and x["based_on_version"] == ev["version"])
origin = {k: o[k] for k in ("time", "latitude", "longitude", "earth_model")}
origin.update(method="manual-e2e", evaluation_mode="manual", evaluation_status="confirmed", depth_km=o["depth_km"] + 0.5)
arr = [{"pick_id": a["pick_id"], "residual_s": a["residual_s"], "distance_km": a["distance_km"], "azimuth_deg": a["azimuth_deg"],
        "weight": a["weight"]} for a in o["arrivals"]]
print(json.dumps({"based_on_version": ev["version"], "origin": origin, "arrivals": arr}))
PY
)
call "$ANALYST" PUT "/events/$EV/origin" "$MAN"; expect 200 "the analyst's origin"
[[ $(json 'd["origin"]["evaluation_mode"] == "manual" and len(d["origins"]) >= 2 and d["preferred_origin_by"] == ""') == True ]] ||
  fail "the analyst's origin is preferred and the automatic one kept"
MANUAL=$(json 'd["preferred_origin_id"]')
pass "an analyst's origin is added and preferred; the automatic origin stays in the history"

call "$ANALYST" PUT "/events/$EV/preferred-origin" "{\"origin_id\": \"$AUTO\"}"; expect 403 "an analyst chooses the preferred origin"
call "$ADMIN" PUT "/events/$EV/preferred-origin" '{"origin_id": "00000000-0000-4000-8000-000000000000"}'; expect 400 "an unknown origin"
call "$ADMIN" PUT "/events/$EV/preferred-origin" "{\"origin_id\": \"$AUTO\"}"; expect 200 "a reviewer chooses"
[[ $(json "d['preferred_origin_id'] == '$AUTO' and d['preferred_origin_by'] != '' and d['version'] == $VER") == True ]] || fail "the reviewer's choice"
pass "a reviewer makes the automatic origin preferred (an analyst may not); the version is unchanged"

# --- Magnitudes follow the preferred origin
wait_for "a magnitude on the chosen origin" "any(m.get('origin_id') == '$AUTO' and m['evaluation_mode'] == 'automatic' for m in d['magnitudes'])" "/events/$EV"
[[ $(json "d['magnitude_origin_id'] == '$AUTO' and any(a.get('origin_id') == '$AUTO' for a in d['amplitudes'] if a['evaluation_mode'] == 'automatic')") == True ]] ||
  fail "the preferred magnitude is the preferred origin's, amplitudes name their origin"
pass "the magnitude application measured on the chosen origin; the preferred magnitude follows it"
call "$ADMIN" PUT "/events/$EV/preferred-origin" '{"origin_id": ""}'; expect 200 "back to the rule"
[[ $(json "d['preferred_origin_id'] == '$MANUAL' and d['preferred_origin_by'] == ''") == True ]] || fail "the rule prefers the manual origin"
wait_for "a magnitude on the manual origin" "any(m.get('origin_id') == '$MANUAL' for m in d['magnitudes']) and any(m.get('origin_id') == '$AUTO' for m in d['magnitudes'])" "/events/$EV"
pass "back to the rule, the manual origin is measured too; the earlier origin's magnitudes are kept"

# --- A pick one event's preferred origin uses cannot be another's
SECOND=$(python3 - "$W/body" "$VOLCANO" "$T0" <<'PY'
import json, sys
ev = json.load(open(sys.argv[1]))
p = next(x for x in ev["picks"] if x["phase"] == "P")
print(json.dumps({"volcano": sys.argv[2], "time": sys.argv[3], "duration_s": 30, "type": "VTA", "note": "e2e-event-model split",
                  "picks": [{k: p[k] for k in ("id", "sid", "phase", "time", "uncertainty_s")}]}))
PY
)
call "$ANALYST" POST /events "$SECOND"; expect 201 "a second event sharing a pick"
EV2=$(json 'd["id"]')
EVS+=("$EV2")
PICK2=$(json 'd["picks"][0]["id"]')
call "$ANALYST" PUT "/events/$EV2/origin" "{\"based_on_version\": 1, \"origin\": {\"method\": \"manual-e2e\", \"evaluation_mode\": \"manual\", \"time\": \"$T0\", \"latitude\": 0, \"longitude\": 0, \"depth_km\": 1}, \"arrivals\": [{\"pick_id\": \"$PICK2\", \"residual_s\": 0, \"distance_km\": 1, \"azimuth_deg\": 0, \"weight\": 1}]}"
expect 409 "a preferred origin with another event's used pick"
pass "a pick may be linked by two events, but only one event's preferred origin uses it (409)"

# --- QuakeML
call "$VIEWER" GET "/events/$EV/quakeml"; expect 200 "QuakeML"
for want in "<pick publicID=\"smi:" "<pickID>smi:" "<originID>smi:" "/origin/$EV/$MANUAL"; do
  grep -q "$want" "$W/body" || fail "QuakeML lacks $want"
done
pass "QuakeML gives picks their own ids, arrivals refer to them, magnitudes name their origin"

# --- The associator, when the volcano turns it on
if [[ $(cat "$W/assoc") == on ]]; then
  call "$ANALYST" POST /picks "$(cat "$W/assoc-picks.json")"; expect 201 "picks for the associator"
  cp "$W/body" "$W/assoc-stored.json"
  ONE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["picks"][0]["id"])' "$W/assoc-stored.json")
  wait_for "the associator's event" "any(p['id'] == '$ONE' and p['event_ids'] for p in d['picks'])" \
    "/picks?volcano=$VOLCANO&start=$START&end=$END&state=associated"
  AEV=$(json "[p['event_ids'][0] for p in d['picks'] if p['id'] == '$ONE'][0]")
  EVS+=("$AEV")
  call "$VIEWER" GET "/events/$AEV"; expect 200 "the associated event"
  [[ $(json '"assoc-grid-v1" in d["method"] and d["evaluation_mode"] == "automatic"') == True ]] || fail "an automatic event by the associator"
  pass "the associator made an automatic event of unassociated picks ($AEV)"
else
  echo "SKIP: $VOLCANO's picks.associator is off; turn it on in Settings → Volcanoes to test the associator"
fi

echo "OK: $PASSED checks passed"
