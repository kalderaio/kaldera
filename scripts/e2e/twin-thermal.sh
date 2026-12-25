#!/usr/bin/env bash
# The volcano twin's thermal part end to end, against the running demo (scripts/local/demo.sh up), through the console's
# proxy, with real sign-ins exchanged for the Digital twin and Thermal apps:
#   - the twin reads the thermal service as service:twin and its part is ok;
#   - its cameras, regions of interest, limits, hotspot summary and alarms match the thermal service's own overview;
#   - each region's per-bin peak and anomaly counts lie on the state's bins, and the latest reading is in the region's
#     metric;
#   - hotspot pixels and VRP per bin lie on the same bins;
#   - a reader of two stations only, and no token, are refused.
# It changes nothing.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
VOLCANO=${E2E_VOLCANO:-volcano1}
RESTRICTED=dev-restricted-0000000000000017 # viewer of ST01 and ST04 only
W=$(mktemp -d /tmp/kaltwth.XXXX)
PASSED=0

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 2000 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }
json() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d, "len": len, "sum": sum, "any": any, "all": all, "max": max}))' "${2:-$W/body}" "$1"; }
call() { # call <token> <url> -> status in $CODE, body in $W/body
  local args=(-s -o "$W/body" -w '%{http_code}')
  [[ -n $1 ]] && args+=(-H "Authorization: Bearer $1")
  CODE=$(curl "${args[@]}" "$2")
}
expect() { [[ $CODE == "$1" ]] || fail "$2: got $CODE, want $1"; }
signin() { # signin <email> <password> <app> -> a token exchanged for the app
  local user
  user=$(scripts/local/mfa-signin.py "$BASE/api/iam" -d "{\"email\":\"$1\",\"password\":\"$2\"}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') || fail "sign-in of $1"
  curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" -d "{\"audience\":\"$3\",\"ttl_seconds\":900}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "token exchange of $1 for $3"
}
trap 'rm -rf "$W"' EXIT

for svc in twin thermal; do
  [[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/$svc/readyz") == 200 ]] || fail "$svc is not ready behind the console"
done
TWIN=$(signin analyst@kaldera.local dev-analyst-password-123 twin)
THERMAL=$(signin analyst@kaldera.local dev-analyst-password-123 thermal)
pass "twin and thermal are ready; the analyst signed in for both apps"

call "$THERMAL" "$BASE/api/thermal/v1/overview?volcano=$VOLCANO"
expect 200 "the thermal overview"
cp "$W/body" "$W/overview"

FROM=$(python3 -c 'import datetime as t; print((t.datetime.now(t.timezone.utc) - t.timedelta(days=3)).strftime("%Y-%m-%dT%H:%M:%SZ"))')
call "$TWIN" "$BASE/api/twin/v1/volcanoes/$VOLCANO/state?from=$FROM"
expect 200 "the twin's state"
cp "$W/body" "$W/state"
[[ $(json 'd["thermal"]["status"]') == ok ]] || fail "the thermal part is $(json 'd["thermal"]["status"]'): is TWIN_THERMAL_URL set and does service:twin read thermal data?"
pass "the twin's thermal part is ok"

# --- the same cameras, regions, limits, hotspots and alarms as the thermal service
[[ $(json 'sorted(c["sid"] for c in d["thermal"]["cameras"])' "$W/state") == "$(json 'sorted(c["sid"] for c in d["cameras"])' "$W/overview")" ]] || fail "the cameras differ"
[[ $(json 'sorted((c["sid"], r["id"], None if r["threshold_c"] is None else float(r["threshold_c"])) for c in d["thermal"]["cameras"] for r in c["rois"])' "$W/state") == \
  "$(json 'sorted((c["sid"], r["id"], None if r["threshold_c"] is None else float(r["threshold_c"])) for c in d["cameras"] for r in c["rois"])' "$W/overview")" ]] || fail "the regions or their limits differ"
[[ $(json '(d["thermal"]["hotspots"]["count_24h"], d["thermal"]["hotspots"]["count_7d"])' "$W/state") == "$(json '(d["hotspots"]["count_24h"], d["hotspots"]["count_7d"])' "$W/overview")" ]] || fail "the hotspot counts differ"
[[ $(json 'sorted(a["id"] for a in d["thermal"]["alarms"])' "$W/state") == "$(json 'sorted(a["id"] for a in d["alarms"])' "$W/overview")" ]] || fail "the standing alarms differ"
pass "thermal as the service has it: $(json 'len(d["thermal"]["cameras"])' "$W/state") cameras, $(json 'sum(len(c["rois"]) for c in d["thermal"]["cameras"])' "$W/state") regions, $(json 'd["thermal"]["hotspots"]["count_7d"]' "$W/state") hotspots in 7 days, $(json 'len(d["thermal"]["alarms"])' "$W/state") alarms"

# --- every series on the state's bins
[[ $(json 'all(len(r["peak_c"]) == len(d["times"]) and len(r["anomalies"]) == len(d["times"]) for c in d["thermal"]["cameras"] for r in c["rois"])' "$W/state") == True ]] || fail "a region's series is not on the bins"
[[ $(json 'len(d["thermal"]["hotspots"]["pixels"]) == len(d["times"]) and len(d["thermal"]["hotspots"]["vrp_mw"]) == len(d["times"])' "$W/state") == True ]] || fail "the hotspot series are not on the bins"
if [[ $(json 'any(r["latest"] for c in d["thermal"]["cameras"] for r in c["rois"])' "$W/state") == True ]]; then
  [[ $(json 'all(r["latest"] is None or any(v is not None for v in r["peak_c"]) for c in d["thermal"]["cameras"] for r in c["rois"] if c["enabled"])' "$W/state") == True ]] || fail "a region with a reading has no peak in the window"
  python3 - "$W/state" "$W/overview" <<'PY' || fail "a region's latest reading is not in its metric"
import json, sys
st, ov = (json.load(open(p)) for p in sys.argv[1:3])
want = {(c["sid"], r["id"]): r for c in ov["cameras"] for r in c["rois"]}
for c in st["thermal"]["cameras"]:
    for r in c["rois"]:
        o = want[(c["sid"], r["id"])]
        if r["latest"] and o["latest"] and r["latest"]["at"] == o["latest"]["at"]:
            assert abs(r["latest"]["value_c"] - o["latest"][r["metric"] + "_c"]) < 0.01, (c["sid"], r["id"])
PY
  pass "regions: latest readings in each region's metric; peak and anomalies per bin"
else
  pass "regions: no reading yet in the window (the demo camera feeds the thermal service every minute)"
fi

# --- refusals
call "$RESTRICTED" "$BASE/api/twin/v1/volcanoes/$VOLCANO/state"
expect 403 "a reader of two stations reads the state"
call "" "$BASE/api/twin/v1/volcanoes/$VOLCANO/state"
expect 401 "no token"
pass "a reader of two stations only is refused (403); no token is 401"

echo "twin thermal e2e: $PASSED passed"
