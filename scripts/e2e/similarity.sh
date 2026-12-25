#!/usr/bin/env bash
# Repeating events end to end, against the running demo (scripts/local/demo.sh up, whose simulator makes repeating
# sources), through the console's proxy with real sign-ins: who may do what, volcano1's similarity settings in the events
# service, families of located events with their waveforms, CC matrix and rate, a template from a family, a batch run
# that reports its detections to the catalogue without duplicating events, a reviewer taking the run's own events back
# out, the alarm endpoint and the alarm board's similarity source. The template, the label and any settings change are
# undone at the end; the run's retracted events stay soft-deleted in the catalogue.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/similarity/v1"
VOLCANO=${E2E_VOLCANO:-volcano1}
WAIT_S=${E2E_WAIT_S:-900}
W=$(mktemp -d /tmp/kalsim.XXXX)
TPL="" FAM="" OLD_LABEL="" OLD_NOTE="" SETTINGS_BACKUP="" ADMIN="" SETTINGS="" PASSED=0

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
iso() { python3 -c 'import datetime,sys; print((datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0) + datetime.timedelta(minutes=float(sys.argv[1]))).strftime("%Y-%m-%dT%H:%M:%SZ"))' "$1"; }

cleanup() {
  set +e
  [[ -n $TPL ]] && call "$ADMIN" DELETE "/templates/$TPL"
  [[ -n $FAM ]] && call "$ADMIN" PATCH "/families/$FAM" "$(python3 -c 'import json,sys; print(json.dumps({"label": sys.argv[1], "note": sys.argv[2]}))' "$OLD_LABEL" "$OLD_NOTE")"
  if [[ -n $SETTINGS_BACKUP ]]; then
    call "$SETTINGS" GET "/api/events/v1/settings/$VOLCANO"
    local v
    v=$(json 'd["version"]')
    call "$SETTINGS" PUT "/api/events/v1/settings/$VOLCANO" "$(python3 -c 'import json,sys; print(json.dumps({"version": int(sys.argv[2]), "doc": json.loads(sys.argv[1]), "note": "e2e-similarity: restore"}))' "$SETTINGS_BACKUP" "$v")"
  fi
  rm -rf "$W"
}
trap cleanup EXIT

for svc in similarity events alarms; do
  [[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/$svc/readyz") == 200 ]] || fail "the $svc service is not ready behind the console"
done
pass "the similarity, events and alarms services are ready behind the console's proxy"

ADMIN=$(signin admin@kaldera.local dev-admin-password-123 similarity)
ANALYST=$(signin analyst@kaldera.local dev-analyst-password-123 similarity)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123 similarity)
SETTINGS=$(signin admin@kaldera.local dev-admin-password-123 settings)
CAT=$(signin admin@kaldera.local dev-admin-password-123 picker)
BOARD=$(signin viewer@kaldera.local dev-viewer-password-123 alarms)
pass "admin, analyst and viewer signed in with tokens for the Repeating events app"

# --- Who may do what
call "" GET "/volcanoes"; expect 401 "no token"
call "$VIEWER" GET "/volcanoes"; expect 200 "viewer lists volcanoes"
call "$VIEWER" POST /templates '{}'; expect 403 "viewer makes a template"
call "$ANALYST" POST /templates '{}'; expect 403 "analyst makes a template"
call "$ANALYST" POST /recluster "{\"volcano\":\"$VOLCANO\"}"; expect 403 "analyst rebuilds families"
call "$VIEWER" POST /runs '{}'; expect 403 "viewer starts a run"
call "$ADMIN" POST /templates '{}'; expect 400 "admin sends an empty template"
pass "viewers read; only reviewers change families, templates and runs"

# --- Settings, from the volcano's document in the events service
call "$SETTINGS" GET "/api/events/v1/settings/$VOLCANO"; expect 200 "the volcano's settings"
if [[ $(json 'bool((d["doc"].get("similarity") or {}).get("enabled"))') != True ]]; then
  SETTINGS_BACKUP=$(python3 -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1]))["doc"]))' "$W/body")
  BODY=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); doc=d["doc"]; s=doc.get("similarity") or {}; s.update(enabled=True, stations=s.get("stations") or doc.get("stations", [])[:4]); doc["similarity"]=s; print(json.dumps({"version": d["version"], "doc": doc, "note": "e2e-similarity: turn on"}))' "$W/body")
  call "$SETTINGS" PUT "/api/events/v1/settings/$VOLCANO" "$BODY"; expect 200 "turning similarity on"
  pass "similarity turned on for $VOLCANO (restored at the end)"
fi
call "$SETTINGS" GET "/api/events/v1/settings/$VOLCANO"
BAD=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); doc=d["doc"]; doc["similarity"]=dict(doc.get("similarity") or {}, cc_threshold=1.5); print(json.dumps({"version": d["version"], "doc": doc}))' "$W/body")
call "$SETTINGS" PUT "/api/events/v1/settings/$VOLCANO" "$BAD"; expect 400 "a CC threshold above 1"
pass "the events service refuses a CC threshold of 1.5"

deadline=$((SECONDS + 120))
until call "$VIEWER" GET "/summary?volcano=$VOLCANO" && [[ $CODE == 200 && $(json 'd["enabled"]') == True ]]; do
  ((SECONDS < deadline)) || fail "the similarity service did not pick the settings up within 2 minutes"
  sleep 5
done
THR=$(json 'd["settings"]["cc_threshold"]')
MINST=$(json 'd["settings"]["min_stations"]')
pass "the service reads $VOLCANO's settings: CC ≥ $THR on ≥ $MINST of $(json '",".join(d["settings"]["stations"])'), $(json 'd["settings"]["band_hz"]') Hz"

# --- Families of the demo's repeating sources
deadline=$((SECONDS + WAIT_S))
until call "$VIEWER" GET "/families?volcano=$VOLCANO" && [[ $CODE == 200 && $(json 'max([f["size"] for f in d["families"]] or [0])') -ge 3 ]]; do
  ((SECONDS < deadline)) || fail "no family of three or more events within $WAIT_S s (are the detector and locator running?)"
  sleep 15
done
FAM=$(json 'max(d["families"], key=lambda f: f["size"])["id"]')
SIZE=$(json 'max(d["families"], key=lambda f: f["size"])["size"]')
pass "$(json 'len(d["families"])') families; the largest, $FAM, has $SIZE events (unclustered in the window: $(json 'd["unclustered"]'))"

call "$VIEWER" GET "/families/$FAM"; expect 200 "family detail"
OLD_LABEL=$(json 'd["label"]')
OLD_NOTE=$(json 'd["note"]')
MASTER=$(json 'd["master"]')
NEWEST=$(json 'max(m["time"] for m in d["members"])')
[[ $(json 'all(m["cc_to_master"] is None or m["cc_to_master"] >= 0.5 for m in d["members"])') == True ]] || fail "members correlate with the master"
call "$VIEWER" GET "/families/$FAM/matrix"; expect 200 "CC matrix"
python3 - "$W/body" "$THR" <<'EOF' || fail "the matrix is not a single-linkage family at the threshold"
import json, sys
d, thr = json.load(open(sys.argv[1])), float(sys.argv[2])
m = d["matrix"]
n = len(m)
assert n == len(d["events"]) and all(len(r) == n and r[i] == 1.0 for i, r in enumerate(m))
seen, todo = {0}, [0]
while todo:
    i = todo.pop()
    for j in range(n):
        if j not in seen and m[i][j] is not None and m[i][j] >= thr:
            seen.add(j)
            todo.append(j)
assert len(seen) == n, (len(seen), n)
EOF
pass "the CC matrix of $FAM is square with a unit diagonal, and every member is linked at CC ≥ $THR"
call "$VIEWER" GET "/families/$FAM/waveforms"; expect 200 "aligned waveforms"
[[ $(json 'len(d["stations"])') -ge $MINST && $(json 'all(len(s["stack"]) == len(s["members"][0]["samples"]) for s in d["stations"])') == True ]] || fail "aligned windows and stacks"
pass "aligned waveforms on $(json 'len(d["stations"])') stations, each with its stack; master $MASTER"
call "$VIEWER" GET "/families/$FAM/rate"; expect 200 "family rate"
[[ $(json 'sum(d["counts"])') -ge 1 ]] || fail "the rate counts the family's events"
pass "rate per $(json 'd["bin"]'): $(json 'sum(d["counts"])') members and $(json 'sum(d["detections"])') further detections"

call "$ANALYST" PATCH "/families/$FAM" '{"label":"x"}'; expect 403 "analyst labels a family"
call "$ADMIN" PATCH "/families/$FAM" '{"label":"E2E repeaters","note":"labelled by e2e-similarity"}'; expect 200 "admin labels a family"
[[ $(json 'd["label"]') == "E2E repeaters" ]] || fail "label"
call "$ADMIN" POST /recluster "{\"volcano\":\"$VOLCANO\"}"; expect 200 "rebuild"
call "$VIEWER" GET "/families/$FAM"; expect 200 "family after the rebuild"
[[ $(json 'd["label"]') == "E2E repeaters" ]] || fail "the family keeps its id and label through a rebuild"
pass "a reviewer labels $FAM; rebuilding the families at the same threshold keeps its id and label"

# --- A template and a batch run reporting to the catalogue
call "$ADMIN" POST /templates "{\"family_id\":\"$FAM\",\"name\":\"E2E stack\"}"; expect 201 "template from the family"
TPL=$(json 'd["id"]')
[[ $(json 'd["source"]') == family && $(json 'd["active"]') == True && $(json 'len(d["channels"])') -ge $MINST ]] || fail "template"
call "$VIEWER" GET "/templates/$TPL"; expect 200 "template with samples"
pass "template $TPL from $FAM's stack: $(json 'len(d["channels"])') stations, $(json 'd["duration_s"]') s, active"

# Two hours around the family's newest event, ending at the latest 3 minutes ago: its own events are in the window.
read -r START END < <(python3 - "$NEWEST" <<'EOF'
import datetime as dt, sys
t = dt.datetime.fromisoformat(sys.argv[1].replace("Z", "+00:00"))
now = dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
end = min(t + dt.timedelta(minutes=60), now - dt.timedelta(minutes=3))
f = lambda x: x.strftime("%Y-%m-%dT%H:%M:%SZ")
print(f(end - dt.timedelta(minutes=120)), f(end))
EOF
)
call "$CAT" GET "/api/events/v1/events?volcano=$VOLCANO&start=$START&end=$END&limit=5000"; expect 200 "catalogue before the run"
python3 -c 'import json,sys; print("\n".join(e["id"] for e in json.load(open(sys.argv[1]))["events"]))' "$W/body" >"$W/before"
call "$ADMIN" POST /runs "{\"templates\":[\"$TPL\"],\"start\":\"$END\",\"end\":\"$START\"}"; expect 400 "a run that ends before it starts"
call "$ADMIN" POST /runs "{\"templates\":[\"$TPL\"],\"start\":\"$(iso -60000)\",\"end\":\"$END\"}"; expect 400 "a run over 31 days"
call "$ADMIN" POST /runs "{\"templates\":[\"$TPL\"],\"start\":\"$START\",\"end\":\"$END\",\"post\":true}"; expect 202 "batch run"
RUN=$(json 'd["id"]')
deadline=$((SECONDS + 600))
while :; do
  call "$VIEWER" GET "/runs/$RUN"; expect 200 "run"
  case $(json 'd["status"]') in done) break ;; failed | cancelled) fail "run $RUN $(json 'd["status"]'): $(json 'd["error"]')" ;; esac
  ((SECONDS < deadline)) || fail "run $RUN did not finish within 10 minutes"
  sleep 5
done
N=$(json 'len(d["detections"])')
[[ $N -ge 1 ]] || fail "the run found the family's own events"
[[ $(json 'all(x["cc"] >= x["threshold"] and x["stations"] >= 1 and x["outcome"] in ("created", "merged", "matched") for x in d["detections"])') == True ]] || fail "every detection is above its threshold and reached the catalogue"
pass "run $RUN over two hours: $N detections ($(json '", ".join(f"{k} {v}" for k, v in sorted(__import__("collections").Counter(x["outcome"] for x in d["detections"]).items()))'))"
cp "$W/body" "$W/run"
python3 - "$W/run" "$W/before" <<'EOF' || fail "detections duplicated catalogue events"
import json, sys
dets = json.load(open(sys.argv[1]))["detections"]
before = set(open(sys.argv[2]).read().split())
for x in dets:
    if x["outcome"] in ("merged", "matched"):
        assert x["event_id"] in before, x
    if x["outcome"] == "created":
        assert x["event_id"] not in before, x
ids = [x["event_id"] for x in dets]
assert len(ids) == len(set(ids)), "two detections on one event"
EOF
pass "merged and matched detections point at events already there; new ones are new; no event twice"
for EV in $(python3 -c 'import json,sys; print(" ".join([x["event_id"] for x in json.load(open(sys.argv[1]))["detections"] if x["outcome"] in ("created", "merged")][:3]))' "$W/run"); do
  call "$CAT" GET "/api/events/v1/events/$EV"; expect 200 "catalogue event $EV"
  [[ $(json '"template-v1" in d.get("method", "")') == True && $(json '"'"$TPL"'" in d.get("note", "")') == True ]] || fail "event $EV is marked with the template and its CC"
  [[ $(json 'd["evaluation_mode"]') == automatic ]] || fail "event $EV stays automatic"
done
pass "reported events carry the method template-v1 and a note naming $TPL with its CC"
call "$VIEWER" GET "/runs/$RUN/trace?template=$TPL&max_points=500"; expect 200 "run trace"
[[ $(json 'len(d["cc"])') -ge 10 && $(json 'any(v is not None and th is not None and v >= th for v, th in zip(d["cc"], d["threshold"]))') == True ]] || fail "the stacked correlation crosses its threshold"
pass "the run's stacked CC trace: $(json 'len(d["cc"])') points, peak $(json 'max(v for v in d["cc"] if v is not None)') against $(json 'd["threshold"][0]')"
call "$VIEWER" GET "/detections?volcano=$VOLCANO&template=$TPL&start=$START"; expect 200 "detections"
[[ $(json 'len(d["detections"])') -ge $N ]] || fail "detections list"

# --- A reviewer takes the run's own events back out
call "$VIEWER" POST "/runs/$RUN/retract" '{}'; expect 403 "viewer retracts a run"
call "$ANALYST" POST "/runs/$RUN/retract" '{}'; expect 403 "analyst retracts a run"
call "$ADMIN" POST "/runs/$RUN/retract" '{"below_cc":2}'; expect 400 "below_cc outside (0, 1]"
call "$ADMIN" POST "/runs/$RUN/retract" '{}'; expect 202 "reviewer retracts the run"
deadline=$((SECONDS + 300))
while :; do
  call "$VIEWER" GET "/runs/$RUN"; expect 200 "run during the retraction"
  [[ $(json 'd["stats"].get("retraction", {}).get("status")') == done ]] && break
  ((SECONDS < deadline)) || fail "the retraction of $RUN did not finish within 5 minutes"
  sleep 3
done
cp "$W/body" "$W/retracted"
[[ $(json 'd["stats"]["retraction"]["failed"]') == 0 ]] || fail "every event was decided"
[[ $(json '(lambda r: r["removed"] + r["gone"] + r["reviewed"] + r["shared"] + r["failed"] == r["candidates"])(d["stats"]["retraction"])') == True ]] || fail "the retraction accounts for every candidate"
[[ $(json 'd["stats"]["retraction"]["by"]') == admin@kaldera.local ]] || fail "the retraction records who asked"
[[ $(json 'sum(1 for x in d["detections"] if x["outcome"] == "retracted") == d["stats"]["retraction"]["removed"]') == True ]] || fail "removed detections are marked retracted"
for EV in $(python3 -c 'import json,sys; print(" ".join([x["event_id"] for x in json.load(open(sys.argv[1]))["detections"] if x["outcome"] == "retracted"][:5]))' "$W/retracted"); do
  call "$CAT" GET "/api/events/v1/events/$EV"; expect 200 "retracted event $EV"
  [[ $(json 'bool(d.get("deleted_at"))') == True ]] || fail "event $EV is deleted in the catalogue"
done
for EV in $(python3 -c 'import json,sys; print(" ".join([x["event_id"] for x in json.load(open(sys.argv[1]))["detections"] if x["outcome"] == "matched"][:5]))' "$W/retracted"); do
  call "$CAT" GET "/api/events/v1/events/$EV"; expect 200 "matched event $EV"
  [[ $(json 'bool(d.get("deleted_at"))') == False ]] || fail "an analyst's event $EV was left alone"
done
cp "$W/retracted" "$W/body"
pass "a reviewer retracted run $RUN: $(json '", ".join(f"{k} {d["stats"]["retraction"][k]}" for k in ("candidates", "removed", "gone", "reviewed", "shared"))'); analysts' events untouched"

# --- Alarms
call "$VIEWER" GET "/alarms?volcano=$VOLCANO"; expect 200 "alarms"
[[ $(json 'all(a["kind"] == "rate_jump" and a["value"] >= a["threshold"] for a in d["alarms"])') == True ]] || fail "alarm shape"
FIRING=$(json 'len(d["alarms"])')
call "$BOARD" GET "/api/alarms/v1/alarms?state=all&source=similarity&limit=100"; expect 200 "the alarm board's similarity source"
pass "$FIRING family-rate alarms stand; the alarm board lists the similarity source ($(json 'len(d["alarms"])') alarms there)"

call "$ADMIN" DELETE "/templates/$TPL"; expect 204 "delete the template"
call "$VIEWER" GET "/templates/$TPL"; expect 404 "deleted template"
TPL=""
pass "the template is removed; its detections stay"

echo "e2e-similarity: $PASSED checks passed"
