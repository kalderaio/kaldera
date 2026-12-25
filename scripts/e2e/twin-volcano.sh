#!/usr/bin/env bash
# The volcano twin end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy, with real
# sign-ins exchanged for the Digital twin app as the console makes them:
#   - the volcanoes and the fused state (seismicity, b-value, RSAM, frequency index, deformation, alert level);
#   - the scene now and as of a time before the preferred source model existed;
#   - forward models: the deformation service's preferred Mogi source gives the velocities that service predicts;
#     a rectangular dislocation; the rules on sources and windows;
#   - forward-model runs: an analyst saves, renames and deletes one, a viewer reads it but may not change it;
#   - an analyst of one volcano saves runs there but not on another volcano;
#   - a person who reads two stations only, and no token at all, are refused.
# The run it saves is deleted at the end.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/twin/v1"
ADMIN=dev-admin-00000000000000000003      # user:operator, an admin
RESTRICTED=dev-restricted-0000000000000017 # viewer of ST01 and ST04 only
W=$(mktemp -d /tmp/kalvolc.XXXX)
RUN="" PASSED=0

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 2000 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }
json() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d, "abs": abs, "max": max, "len": len, "sum": sum, "any": any, "all": all}))' "$W/body" "$1"; }
call() { # call <token> <method> <url> [body] -> status in $CODE, body in $W/body
  local tok=$1 method=$2 url=$3 body=${4:-}
  local args=(-s -o "$W/body" -w '%{http_code}' -X "$method")
  [[ -n $tok ]] && args+=(-H "Authorization: Bearer $tok")
  [[ -n $body ]] && args+=(-H 'Content-Type: application/json' --data "$body")
  CODE=$(curl "${args[@]}" "$url")
}
twin() { call "$1" "$2" "$API$3" "${4:-}"; }
expect() { [[ $CODE == "$1" ]] || fail "$2: got $CODE, want $1"; }
signin() { # signin <email> <password> <app> -> a token exchanged for the app
  local user
  user=$(scripts/local/mfa-signin.py "$BASE/api/iam" -d "{\"email\":\"$1\",\"password\":\"$2\"}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') || fail "sign-in of $1"
  curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" -d "{\"audience\":\"$3\",\"ttl_seconds\":900}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "token exchange of $1 for $3"
}
BOUND=""
cleanup() {
  set +e
  [[ -n $RUN ]] && twin "$ADMIN" DELETE "/volcanoes/$VOLCANO/runs/$RUN"
  [[ -n $BOUND ]] && call "$IAM_ADMIN" DELETE "$BASE/api/iam/v1/bindings" "$BOUND"
  rm -rf "$W"
}
trap cleanup EXIT

[[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/twin/readyz") == 200 ]] || fail "the twin is not ready behind the console"
ANALYST=$(signin analyst@kaldera.local dev-analyst-password-123 twin)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123 twin)
pass "the twin is ready; analyst and viewer signed in and exchanged for the twin app"

# --- volcanoes and the fused state
twin "$VIEWER" GET /volcanoes
expect 200 "volcanoes"
VOLCANO=$(json 'd["volcanoes"][0]["id"]')
[[ $(json 'd["volcanoes"][0]["summit"] is not None') == True ]] || fail "$VOLCANO has no summit"
pass "volcanoes: $(json '", ".join(v["id"] + " (" + str(v["stations"]) + " stations, level " + str(v["level"]) + ")" for v in d["volcanoes"])')"

FROM=$(python3 -c 'import datetime as t; print((t.datetime.now(t.timezone.utc) - t.timedelta(days=3)).strftime("%Y-%m-%dT%H:%M:%SZ"))')
twin "$VIEWER" GET "/volcanoes/$VOLCANO/state?from=$FROM"
expect 200 "state"
[[ $(json 'd["step"]') == hour && $(json 'len(d["times"]) >= 72') == True ]] || fail "three days are binned by hour"
for part in seismicity b_value rsam spectral deformation alert; do
  [[ $(json "d['$part']['status']") == ok ]] || fail "the $part part is $(json "d['$part']['status']")"
done
[[ $(json 'd["gas"]["status"]') == later ]] || fail "gas comes later"
[[ $(json 'd["thermal"]["status"]') == ok ]] || fail "the thermal part is $(json 'd["thermal"]["status"]') (scripts/e2e/twin-thermal.sh checks it in depth)"
[[ $(json 'len(d["seismicity"]["total"]) == len(d["times"]) and len(d["deformation"]["radial_rate_mm_yr"]) == len(d["times"])') == True ]] || fail "every measure is on the same bins"
pass "fused state: $(json 'int(sum(d["seismicity"]["total"]))') events, RSAM at $(json 'len(d["rsam"]["stations"])') stations, FI at $(json 'len(d["spectral"]["stations"])'), deformation at $(json 'len(d["deformation"]["stations"])') (radial rate $(json '[v for v in d["deformation"]["radial_rate_mm_yr"] if v is not None][-1]') mm/yr), b-value: $(json 'd["b_value"]["b"] if d["b_value"]["b"] is not None else d["b_value"]["reason"]')"
twin "$VIEWER" GET "/volcanoes/$VOLCANO/state?step=week"
expect 400 "a bad step"
twin "$VIEWER" GET "/volcanoes/nowhere/state"
expect 404 "an unknown volcano"
pass "a bad step is 400, an unknown volcano 404"

# --- the scene now and in the past
twin "$VIEWER" GET "/volcanoes/$VOLCANO/scene"
expect 200 "scene"
[[ $(json 'd["live"] and d["hypocentres"]["status"] == "ok" and d["deformation"]["status"] == "ok"') == True ]] || fail "the live scene lacks a part"
[[ $(json 'sum(1 for s in d["stations"] if s["observed"] and s["modelled"]) >= 3') == True ]] || fail "fewer than three stations with observed and modelled vectors"
[[ $(json 'd["source"] is not None and d["source"]["elevation_m"] < d["volcano"]["summit"]["elevation_m"]') == True ]] || fail "no source below the summit"
SRC=$(json '"%s %.3f %.3f %.3f %.0f" % (d["source"]["id"], d["source"]["e_m"]/1000, d["source"]["n_m"]/1000, (d["volcano"]["summit"]["elevation_m"]-d["source"]["elevation_m"])/1000, d["source"]["dv_m3_per_yr"])')
read -r MODEL E N DEPTH DV <<<"$SRC"
CREATED=$(json 'd["source"]["created_at"]')
pass "scene now: $(json 'len(d["stations"])') stations, $(json 'd["hypocentres"]["total"]') hypocentres, source $MODEL at ${DEPTH} km below the summit"
BEFORE=$(python3 -c 'import datetime as t,sys; print((t.datetime.fromisoformat(sys.argv[1].replace("Z","+00:00")) - t.timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%SZ"))' "$CREATED")
twin "$VIEWER" GET "/volcanoes/$VOLCANO/scene?at=$BEFORE&days=7"
expect 200 "scene in the past"
[[ $(json 'not d["live"] and (d["source"] is None or d["source"]["id"] != "'"$MODEL"'")') == True ]] || fail "as of $BEFORE the scene shows a model made later"
pass "scene as of $BEFORE: no source made later, $(json 'd["hypocentres"]["total"]') hypocentres in the 7 days before"
twin "$VIEWER" GET "/volcanoes/$VOLCANO/scene?at=2999-01-01T00:00:00Z"
expect 422 "a scene in the future"

# --- forward models
call "$(signin admin@kaldera.local dev-admin-password-123 deformation)" GET "$BASE/api/deformation/v1/models/$MODEL"
expect 200 "the deformation service's model"
cp "$W/body" "$W/model.json"
twin "$VIEWER" POST "/volcanoes/$VOLCANO/forward" "{\"source\":{\"kind\":\"mogi\",\"east_km\":$E,\"north_km\":$N,\"depth_km\":$DEPTH,\"dv_m3_per_yr\":$DV}}"
expect 200 "forward Mogi"
WORST=$(python3 -c '
import json,sys
m=json.load(open(sys.argv[1])); f=json.load(open(sys.argv[2]))
want={p["station"]: p for p in m["predicted"]}
got={s["station"]: s["predicted"] for s in f["stations"]}
print(round(max(abs(got[k][c]-want[k][c]) for k in want for c in ("ve","vn","vu")), 3))' "$W/model.json" "$W/body")
python3 -c 'import sys; sys.exit(0 if float(sys.argv[1]) < 0.1 else 1)' "$WORST" || fail "the twin's Mogi differs from the deformation service's by $WORST mm/yr"
pass "forward Mogi reproduces the deformation service's predicted velocities (worst difference $WORST mm/yr); misfit $(json 'd["misfit"]')"
twin "$VIEWER" POST "/volcanoes/$VOLCANO/forward" '{"source":{"kind":"okada","east_km":0,"north_km":0,"depth_km":3,"strike_deg":135,"dip_deg":80,"length_km":2,"width_km":1.5,"opening_m_per_yr":0.4}}'
expect 200 "forward Okada"
[[ $(json 'len(d["stations"]) > 0 and any(abs(s["predicted"]["vu"]) > 0 for s in d["stations"])') == True ]] || fail "the dislocation moved nothing"
pass "forward dislocation: up to $(json 'round(max(abs(s["predicted"]["vu"]) for s in d["stations"]), 1)') mm/yr uplift, variance reduction $(json 'd["misfit"]["variance_reduction"]')"
twin "$VIEWER" POST "/volcanoes/$VOLCANO/forward" '{"source":{"kind":"mogi","east_km":0,"north_km":0,"depth_km":0,"dv_m3_per_yr":1}}'
expect 400 "a source at the surface"
twin "$VIEWER" POST "/volcanoes/$VOLCANO/forward" '{"source":{"kind":"okada","east_km":0,"north_km":0,"depth_km":0.4,"strike_deg":0,"dip_deg":90,"length_km":1,"width_km":2,"opening_m_per_yr":1}}'
expect 422 "a dislocation above the ground"
pass "a source at the surface is 400, a dislocation that reaches above the ground 422"

# --- runs
BODY="{\"title\":\"e2e: preferred source, forward\",\"notes\":\"saved by the end-to-end test\",\"source\":{\"kind\":\"mogi\",\"east_km\":$E,\"north_km\":$N,\"depth_km\":$DEPTH,\"dv_m3_per_yr\":$DV}}"
twin "$VIEWER" POST "/volcanoes/$VOLCANO/runs" "$BODY"
expect 403 "a viewer saves a run"
twin "$ANALYST" POST "/volcanoes/$VOLCANO/runs" "$BODY"
expect 201 "the analyst saves a run"
RUN=$(json 'd["id"]')
[[ $(json 'd["name"]') == "//twin.openkaldera.org/forwardRuns/$RUN" && $(json 'd["created_by"]') == analyst@kaldera.local ]] || fail "the run's name or author"
twin "$VIEWER" GET "/volcanoes/$VOLCANO/runs"
expect 200 "a viewer lists runs"
[[ $(json 'any(r["id"] == "'"$RUN"'" for r in d["runs"])') == True ]] || fail "the viewer does not see the run"
twin "$ANALYST" PATCH "/volcanoes/$VOLCANO/runs/$RUN" '{"title":"e2e: renamed"}'
expect 200 "rename"
[[ $(json 'd["title"]') == "e2e: renamed" ]] || fail "rename"
twin "$ANALYST" PATCH "/volcanoes/$VOLCANO/runs/$RUN" '{"source":{"kind":"mogi","east_km":0,"north_km":0,"depth_km":2,"dv_m3_per_yr":1}}'
expect 400 "a run's inputs do not change"
twin "$VIEWER" DELETE "/volcanoes/$VOLCANO/runs/$RUN"
expect 403 "a viewer deletes"
twin "$ANALYST" DELETE "/volcanoes/$VOLCANO/runs/$RUN"
expect 204 "the analyst deletes"
twin "$VIEWER" GET "/volcanoes/$VOLCANO/runs/$RUN"
expect 404 "the deleted run"
RUN=""
pass "runs: the analyst saves, renames and deletes; the viewer reads but may not save or delete; inputs do not change"

# --- an analyst of one volcano
twin "$VIEWER" GET /volcanoes
OTHER=$(json '[v["id"] for v in d["volcanoes"] if v["id"] != "'"$VOLCANO"'"][0] if len(d["volcanoes"]) > 1 else ""')
IAM_ADMIN=$(scripts/local/mfa-signin.py "$BASE/api/iam" -d '{"email":"admin@kaldera.local","password":"dev-admin-password-123"}' |
  python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') || fail "sign-in of the admin"
BOUND="{\"bindings\":[{\"resource\":\"//registry.openkaldera.org/volcanoes/$VOLCANO\",\"role\":\"analyst\",\"principal\":\"user:viewer@kaldera.local\"}]}"
call "$IAM_ADMIN" PUT "$BASE/api/iam/v1/bindings" "$BOUND"
expect 200 "make the viewer an analyst of $VOLCANO"
for _ in $(seq 1 15); do
  twin "$VIEWER" POST "/volcanoes/$VOLCANO/runs" "$BODY"
  [[ $CODE == 201 ]] && break
  sleep 1
done
expect 201 "an analyst of $VOLCANO saves a run there"
RUN=$(json 'd["id"]')
twin "$VIEWER" DELETE "/volcanoes/$VOLCANO/runs/$RUN"
expect 204 "an analyst of $VOLCANO deletes the run"
RUN=""
if [[ -n $OTHER ]]; then
  twin "$VIEWER" POST "/volcanoes/$OTHER/runs" "$BODY"
  expect 403 "an analyst of $VOLCANO saves a run on $OTHER"
  pass "an analyst of $VOLCANO saves and deletes runs there, and may not save on $OTHER"
else
  pass "an analyst of $VOLCANO saves and deletes runs there (one volcano: no other to refuse)"
fi
call "$IAM_ADMIN" DELETE "$BASE/api/iam/v1/bindings" "$BOUND"
expect 204 "remove the volcano analyst role"
BOUND=""

# --- refusals
twin "$RESTRICTED" GET /volcanoes
expect 403 "a reader of two stations lists volcanoes"
twin "$RESTRICTED" GET "/volcanoes/$VOLCANO/scene"
expect 403 "a reader of two stations reads the scene"
twin "" GET /volcanoes
expect 401 "no token"
pass "a reader of two stations only is refused the volcano (403); no token is 401"

echo "volcano twin e2e: $PASSED passed"
