#!/usr/bin/env bash
# The digital twin end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy:
#   - the graph and the live snapshot, built from the registry, the device service and quality control;
#   - as of a past time: the test bumps ST01's desired state (same content, new version), waits for the twin to
#     poll, and reads the state before and after the change back from the kept history;
#   - impact: losing one gateway only degrades (the other carries the streams), losing both takes every station;
#   - scenarios: create, list, read, change, delete;
#   - predictions: dismiss and restore, a Planner task recorded on one (when the demo's history yields one);
#   - a person who reads two stations sees only those, their links and places, and nothing platform-wide.
# The scenario it creates is removed at the end; the desired-state bump stays (it changes nothing the station runs).
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/twin/v1"
ADMIN=dev-admin-00000000000000000003      # user:operator, an admin
RESTRICTED=dev-restricted-0000000000000017 # viewer of ST01 and ST04 only
W=$(mktemp -d /tmp/kaltwin.XXXX)
SCENARIO="" TASK=""
PASSED=0 SKIPPED=0

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 2000 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }
skip() { echo "SKIP: $*"; SKIPPED=$((SKIPPED + 1)); }
json() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d}))' "$W/body" "$1"; }

# call <token> <method> <url> [body] -> status in $CODE, body in $W/body
call() {
  local tok=$1 method=$2 url=$3 body=${4:-}
  local args=(-s -o "$W/body" -w '%{http_code}' -X "$method" -H "Authorization: Bearer $tok")
  [[ -n $body ]] && args+=(-H 'Content-Type: application/json' --data "$body")
  CODE=$(curl "${args[@]}" "$url")
}
twin() { call "$1" "$2" "$API$3" "${4:-}"; }
expect() { [[ $CODE == "$1" ]] || fail "$2: got $CODE, want $1"; }
enc() { python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1]))' "$1"; }

cleanup() {
  set +e
  [[ -n $SCENARIO ]] && twin "$ADMIN" DELETE "/scenarios/$SCENARIO"
  [[ -n $TASK ]] && call "$ADMIN" PATCH "$BASE/api/planner/v1/tasks/$TASK" '{"status":"cancelled"}'
  rm -rf "$W"
}
trap cleanup EXIT

[[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/twin/readyz") == 200 ]] || fail "the twin is not ready behind the console"
pass "the twin is ready behind the console's proxy"

# --- graph and snapshot
twin "$ADMIN" GET /graph
expect 200 "graph"
STATIONS=$(json '",".join(sorted(n["id"] for n in d["nodes"] if n["kind"] == "station"))')
GATEWAYS=$(json '",".join(sorted(n["id"] for n in d["nodes"] if n["kind"] == "gateway"))')
NODES=$(json 'len(d["nodes"])')
[[ -n $STATIONS && $(json 'len(d["edges"]) > 0') == True ]] || fail "the graph has no stations or no edges"
[[ $GATEWAYS == *,* ]] || fail "the demo has two gateways, the graph shows: $GATEWAYS"
pass "graph: $NODES nodes; stations $STATIONS; gateways $GATEWAYS"
twin "$ADMIN" GET /snapshot
expect 200 "snapshot"
[[ $(json 'd["live"]') == True && $(json 'len(d["nodes"])') == "$NODES" ]] || fail "the live snapshot does not cover the graph"
pass "live snapshot of every node: $(json '", ".join(f"{c} {sum(1 for n in d["nodes"] if n["condition"] == c)}" for c in ("ok", "degraded", "down", "unknown"))')"

# --- as of a past time, after a change the test makes
desired() { # the version of ST01's desired state the twin shows now
  twin "$ADMIN" GET /snapshot
  json '[n for n in d["nodes"] if n["id"] == "ST01"][0].get("desired", {}).get("config_version")'
}
call "$ADMIN" GET "$BASE/api/device/v1/stations/ST01/desired-state"
expect 200 "ST01's desired state"
python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); [d.pop(k, None) for k in ("name", "station_id", "version", "updated_at", "updated_by")]; print(json.dumps(d))' "$W/body" >"$W/desired.json"
OLD=$(desired)
[[ $OLD != None ]] || fail "the twin shows no desired state for ST01"
twin "$ADMIN" GET /snapshot
BEFORE=$(json 'd["at"]')
call "$ADMIN" PUT "$BASE/api/device/v1/stations/ST01/desired-state" "$(cat "$W/desired.json")"
expect 200 "bump ST01's desired state"
NEW=$(json 'd["version"]')
for _ in $(seq 1 30); do [[ $(desired) == "$NEW" ]] && break; sleep 2; done
[[ $(desired) == "$NEW" ]] || fail "the twin did not see desired version $NEW within a minute"
twin "$ADMIN" GET /snapshot
AFTER=$(json 'd["at"]')
for _ in $(seq 1 30); do # one more poll, so both times are in the kept history
  twin "$ADMIN" GET /snapshot
  [[ $(json 'd["at"]') != "$AFTER" ]] && break
  sleep 2
done
AT_BEFORE=$(python3 -c 'import sys, datetime as t; print((t.datetime.fromisoformat(sys.argv[1].replace("Z", "+00:00")) + t.timedelta(seconds=1)).isoformat())' "$BEFORE")
AT_AFTER=$(python3 -c 'import sys, datetime as t; print((t.datetime.fromisoformat(sys.argv[1].replace("Z", "+00:00")) + t.timedelta(seconds=1)).isoformat())' "$AFTER")
twin "$ADMIN" GET "/snapshot?at=$(enc "$AT_BEFORE")"
expect 200 "snapshot before the change"
[[ $(json 'd["live"]') == False ]] || fail "a past time must come from the kept history"
[[ $(json '[n for n in d["nodes"] if n["id"] == "ST01"][0]["desired"]["config_version"]') == "$OLD" ]] || fail "before the change ST01's desired version must be $OLD"
twin "$ADMIN" GET "/snapshot?at=$(enc "$AT_AFTER")"
expect 200 "snapshot after the change"
[[ $(json 'd["live"]') == False && $(json '[n for n in d["nodes"] if n["id"] == "ST01"][0]["desired"]["config_version"]') == "$NEW" ]] || fail "after the change ST01's desired version must be $NEW, from history"
pass "as of a past time: ST01's desired version $OLD before the change, $NEW after, both from the kept history"
twin "$ADMIN" GET "/changes?node=ST01&from=$(enc "$AT_BEFORE")"
expect 200 "changes of ST01"
[[ $(json 'any(c["kind"] == "config" for c in d["changes"])') == True ]] || fail "the change log lacks the configuration change"
pass "the change log has the configuration change: $(json '[c["summary"] for c in d["changes"] if c["kind"] == "config"][0]')"
twin "$ADMIN" GET "/changes?from=$(enc "$(python3 -c 'import datetime as t; print((t.datetime.now(t.timezone.utc) - t.timedelta(days=7)).isoformat())')")"
expect 200 "changes of the week"
pass "changes merged from every source this week: $(json '", ".join(f"{s} {sum(1 for c in d["changes"] if c["source"] == s)}" for s in sorted({c["source"] for c in d["changes"]}))')"

# --- impact: one gateway vs both
GW1=${GATEWAYS%%,*}
twin "$ADMIN" POST /impact "{\"failed\":[\"$GW1\"]}"
expect 200 "impact of one gateway"
[[ $(json 'len(d["stations_lost"])') == 0 && $(json 'len(d["stations_degraded"]) > 0') == True ]] || fail "one gateway must only degrade"
pass "losing $GW1: no station lost, $(json 'len(d["stations_degraded"])') degraded (the other gateway carries them)"
twin "$ADMIN" POST /impact "{\"failed\":[\"${GATEWAYS//,/\",\"}\"]}"
expect 200 "impact of both gateways"
[[ $(json '",".join(sorted(d["stations_lost"]))') == "$STATIONS" ]] || fail "both gateways must take every station"
pass "losing both gateways: every station lost; $(json 'd["summary"]["events_unlocatable"]') of $(json 'd["summary"]["events_checked"]') recent events no longer locatable"
twin "$ADMIN" POST /impact '{"failed":["site-pos-alpha"]}'
expect 200 "impact of the Alpha post"
pass "losing the Alpha post: lost $(json '",".join(d["stations_lost"])'); $(json 'd["summary"]["events_degraded"]') of $(json 'd["summary"]["events_checked"]') events lose a station, $(json 'd["summary"]["events_unlocatable"]') no longer locatable"
twin "$ADMIN" POST /impact '{"failed":["platform"]}'
expect 422 "the platform cannot fail"

# --- scenarios
twin "$ADMIN" POST /scenarios "{\"title\":\"e2e both gateways\",\"description\":\"end-to-end test\",\"failed\":[\"${GATEWAYS//,/\",\"}\"]}"
expect 201 "create a scenario"
SCENARIO=$(json 'd["id"]')
twin "$ADMIN" GET /scenarios
[[ $(json "any(s['id'] == '$SCENARIO' for s in d['scenarios'])") == True ]] || fail "the scenario is not listed"
twin "$ADMIN" PATCH "/scenarios/$SCENARIO" '{"title":"e2e both gateways offline"}'
expect 200 "change a scenario"
twin "$ADMIN" GET "/scenarios/$SCENARIO"
[[ $(json 'd["title"]') == "e2e both gateways offline" ]] || fail "the change did not stick"
twin "$RESTRICTED" POST /scenarios '{"title":"x","failed":["ST01"]}'
expect 403 "a viewer saves no scenario"
twin "$ADMIN" DELETE "/scenarios/$SCENARIO"
expect 204 "delete a scenario"
twin "$ADMIN" GET "/scenarios/$SCENARIO"
expect 404 "a deleted scenario"
SCENARIO=""
pass "scenarios: created, listed, changed, refused to a viewer, deleted"

# --- forecasts and predictions
twin "$ADMIN" GET /forecasts
expect 200 "forecasts"
echo "  forecasts: $(json '"; ".join(sorted({f"{f["metric"]} ({f["method"]})" for f in d["forecasts"]})) or "none"')"
echo "  with a crossing: $(json '", ".join(f["id"] for f in d["forecasts"] if f["crosses_warning_at"] or f["crosses_fault_at"]) or "none"')"
pass "forecasts: $(json 'len(d["forecasts"])') from real series"
twin "$ADMIN" GET /predictions
expect 200 "predictions"
PRED=$(json '([p["id"] for p in d["predictions"] if p["state"] == "open"] or [""])[0]')
if [[ -z $PRED ]]; then
  skip "no open prediction: the demo's history is too short for a crossing (dismiss, restore and the Planner task are covered by the service's tests against fakes)"
else
  twin "$ADMIN" POST "/predictions/$PRED/dismiss" '{"reason":""}'
  expect 400 "dismiss without a reason"
  twin "$ADMIN" POST "/predictions/$PRED/dismiss" '{"reason":"end-to-end test"}'
  expect 200 "dismiss"
  [[ $(json 'd["state"]') == dismissed ]] || fail "not dismissed"
  twin "$ADMIN" POST "/predictions/$PRED/restore"
  expect 200 "restore"
  [[ $(json 'd["state"]') == open ]] || fail "not restored"
  pass "prediction $PRED dismissed with a reason and restored"
  twin "$ADMIN" GET "/predictions/$PRED"
  python3 -c 'import json,sys; p=json.load(open(sys.argv[1])); print(json.dumps({"title": "e2e: " + p["suggested"]["action"] + " at " + p["station"], "kind": p["suggested"]["kind"], "priority": p["suggested"]["priority"], "status": "todo", "stations": [p["station"]]}))' "$W/body" >"$W/task.json"
  call "$ADMIN" POST "$BASE/api/planner/v1/tasks" "$(cat "$W/task.json")"
  expect 201 "create the Planner task"
  TASK=$(json 'd["id"]')
  twin "$ADMIN" POST "/predictions/$PRED/task" "{\"task_id\":\"$TASK\"}"
  expect 200 "record the task"
  [[ $(json 'd["state"]') == planned && $(json 'd["task_id"]') == "$TASK" ]] || fail "the prediction is not planned with $TASK"
  pass "Planner task $TASK created and recorded; the prediction is planned (the task is cancelled at the end, never deleted)"
fi
twin "$ADMIN" POST /predictions/nope/task '{"task_id":"t-1"}'
expect 404 "a task for an unknown prediction"

# --- a person who reads two stations
twin "$RESTRICTED" GET /graph
expect 200 "graph for the restricted person"
SEEN=$(json '",".join(sorted(n["id"] for n in d["nodes"] if n["kind"] == "station"))')
[[ $SEEN == "ST01,ST04" ]] || fail "the restricted person sees stations $SEEN"
[[ $(json 'any(n["kind"] == "gateway" for n in d["nodes"])') == False ]] || fail "the restricted person sees gateways"
[[ $(json 'len(d["nodes"]) < '"$NODES") == True ]] || fail "the restricted person sees the whole graph"
pass "restricted graph: $(json 'len(d["nodes"])') of $NODES nodes, stations $SEEN, no gateway"
twin "$RESTRICTED" GET /summary
[[ $(json 'd["stations"]["total"]') == 2 ]] || fail "the restricted summary counts $(json 'd["stations"]["total"]') stations"
twin "$RESTRICTED" GET "/changes?from=$(enc "$AT_BEFORE")"
expect 200 "restricted changes"
[[ $(json 'any(c["source"] in ("health", "planner") or (c["node_id"] and c["node_id"] not in ("ST01", "ST04") and not c["node_id"].startswith(("link-st01", "link-st04", "site-st01", "site-st04", "power:site-st01", "power:site-st04")))  for c in d["changes"])') == False ]] ||
  fail "the restricted change log shows what it may not"
twin "$RESTRICTED" GET /forecasts
[[ $(json 'all(f["station"] in ("ST01", "ST04") for f in d["forecasts"])') == True ]] || fail "the restricted forecasts show other stations"
twin "$RESTRICTED" POST /impact '{"failed":["ST02"]}'
expect 422 "a hidden station is unknown to the restricted person"
twin "$RESTRICTED" POST /impact '{"failed":["ST01"]}'
expect 200 "the restricted person simulates their own station"
pass "the restricted person: summary, changes, forecasts and impact cover ST01 and ST04 only"

echo "e2e-twin: $PASSED passed, $SKIPPED skipped"
