#!/usr/bin/env bash
# The planner end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy with real
# sign-ins and tokens exchanged for the Planner app, as the console makes them:
#   - who may do what: a viewer reads but changes nothing, an analyst works on tasks and pages and records visits,
#     only operators and admins plan and delete; the caller is always the token's person;
#   - tasks: references checked against the registry, assignment and mention notifications, dependency rules;
#   - a plan from a template, its workflow and the four-eyes rule (the one who submits cannot approve);
#   - pages with their versions; shared views; the activity feed;
#   - maintenance at a registry place: a visit goes into the registry's record when the person may write there
#     (the analyst operates the Alpha post) and stays in the planner alone when they may not.
# Everything it creates is removed at the end; the registry keeps its append-only record of the visit.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/planner/v1"
OPERATOR_TOKEN=dev-admin-00000000000000000003 # user:operator, an admin from deploy/local/config/tokens.json
W=$(mktemp -d /tmp/kalplanner.XXXX)
CREATED_TASKS=() CREATED_PLANS=() CREATED_SCHEDULES=() CREATED_VIEWS=()
PASSED=0

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 2000 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }
json() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d}))' "$W/body" "$1"; }

# call <token> <method> <path> [body] -> status in $CODE, body in $W/body
call() {
  local tok=$1 method=$2 path=$3 body=${4:-}
  local args=(-s -o "$W/body" -w '%{http_code}' -X "$method" -H "Authorization: Bearer $tok")
  [[ -n $body ]] && args+=(-H 'Content-Type: application/json' --data "$body")
  CODE=$(curl "${args[@]}" "$API$path")
}
expect() { # expect <code> <what>
  [[ $CODE == "$1" ]] || fail "$2: got $CODE, want $1"
}

signin() { # signin <email> <password> -> a token exchanged for the Planner app
  local user app
  user=$(scripts/local/mfa-signin.py "$BASE/api/iam" -d "{\"email\":\"$1\",\"password\":\"$2\"}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') || fail "sign-in of $1"
  app=$(curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" -d '{"audience":"planner","ttl_seconds":900}' |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') || fail "token exchange for $1"
  echo "$app"
}

cleanup() {
  set +e
  for id in "${CREATED_SCHEDULES[@]}"; do call "$ADMIN" DELETE "/maintenance/$id"; done
  for id in "${CREATED_TASKS[@]}"; do call "$ADMIN" DELETE "/tasks/$id"; done
  for id in "${CREATED_PLANS[@]}"; do
    call "$ADMIN" POST "/plans/$id/cancel" '{"comment":"end-to-end test"}'
    call "$ADMIN" DELETE "/plans/$id"
  done
  for id in "${CREATED_VIEWS[@]}"; do call "$ADMIN" DELETE "/views/$id"; done
  rm -rf "$W"
}
trap cleanup EXIT

[[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/planner/readyz") == 200 ]] || fail "the planner is not ready behind the console"
pass "the planner is ready behind the console's proxy"

ADMIN=$(signin admin@kaldera.local dev-admin-password-123)
ANALYST=$(signin analyst@kaldera.local dev-analyst-password-123)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123)
RUN=$RANDOM

# --- Who may do what
call "$VIEWER" GET /tasks; expect 200 "viewer lists tasks"
call "$VIEWER" POST /tasks '{"title":"viewer task"}'; expect 403 "viewer creates a task"
call "$VIEWER" GET /people; expect 200 "viewer reads the directory"
[[ $(json '"viewer@kaldera.local" in [p["email"] for p in d["people"]]') == True ]] || fail "the caller is not in the directory"
pass "a viewer reads tasks and people and may not create a task"
call "" GET /tasks; expect 401 "no token"
pass "no token is refused (401)"

# --- Tasks
call "$ANALYST" POST /tasks '{"title":"e2e no such station","stations":["ST99"]}'; expect 400 "unknown station"
[[ $(json 'd["error"]') == *"not a station in the registry"* ]] || fail "unknown station message"
call "$ANALYST" POST /tasks '{"title":"e2e no such asset","assets":["ast-nope"]}'; expect 400 "unknown asset"
pass "stations and equipment the registry does not know are refused (400)"

call "$ANALYST" POST /tasks "{\"title\":\"e2e check battery $RUN\",\"stations\":[\"ST01\"],\"assets\":[\"ins-st01-batt\"],\"assignees\":[\"admin@kaldera.local\"],\"created_by\":\"admin@kaldera.local\"}"
expect 400 "a client-supplied author"
call "$ANALYST" POST /tasks "{\"title\":\"e2e check battery $RUN\",\"stations\":[\"ST01\"],\"assets\":[\"ins-st01-batt\"],\"assignees\":[\"admin@kaldera.local\"]}"
expect 201 "analyst creates a task"
T1=$(json 'd["id"]'); CREATED_TASKS+=("$T1")
[[ $(json 'd["created_by"]') == analyst@kaldera.local && $(json 'd["name"]') == "//planner.openkaldera.org/tasks/$T1" ]] || fail "author or name"
pass "an analyst creates a task about a registry instrument; the author is the token's person and the task is named"

call "$ADMIN" GET /notifications
[[ $(json "any(n['kind']=='assigned' and n['task_id']=='$T1' and n['by']=='analyst@kaldera.local' for n in d['notifications'])") == True ]] || fail "assignment notification"
pass "the assignee is told"

call "$ANALYST" POST "/tasks/$T1/comments" '{"body":"@admin the voltage dropped again overnight"}'; expect 201 "comment"
call "$ADMIN" GET /notifications
[[ $(json "any(n['kind']=='mention' and n['task_id']=='$T1' for n in d['notifications'])") == True ]] || fail "mention notification"
pass "an @mention tells the person mentioned"

call "$ANALYST" POST /tasks "{\"title\":\"e2e follow-up $RUN\",\"depends_on\":[\"$T1\"]}"; expect 201 "dependent task"
T2=$(json 'd["id"]'); CREATED_TASKS+=("$T2")
call "$ANALYST" PATCH "/tasks/$T1" "{\"depends_on\":[\"$T2\"]}"; expect 409 "cycle"
call "$ANALYST" PATCH "/tasks/$T2" '{"status":"done"}'; expect 409 "done before its dependency"
[[ $(json 'd["error"]') == *"blocked by unfinished tasks"* ]] || fail "blocked message"
pass "a dependency cycle and finishing before a dependency are refused (409)"

call "$ANALYST" DELETE "/tasks/$T2"; expect 403 "analyst deletes"
pass "an analyst may not delete a task (403)"

# --- Plans and the four-eyes rule
call "$ANALYST" POST /plans '{"title":"e2e plan"}'; expect 403 "analyst plans"
call "$ADMIN" POST /plans "{\"title\":\"e2e gas sampling $RUN\",\"template_id\":\"tpl-gas-sampling\",\"stations\":[\"ST01\"]}"; expect 201 "plan from template"
P=$(json 'd["id"]'); CREATED_PLANS+=("$P")
[[ $(json 'd["progress"]["tasks"]') == 5 ]] || fail "the template's tasks"
pass "an admin makes a plan from a template, with its five tasks; an analyst may not (403)"
call "$ADMIN" POST "/plans/$P/submit" '{}'; expect 200 "submit"
call "$ADMIN" POST "/plans/$P/approve" '{}'; expect 403 "approving one's own plan"
[[ $(json 'd["error"]') == *"another reviewer must approve it"* ]] || fail "four-eyes message"
call "$ANALYST" POST "/plans/$P/approve" '{}'; expect 403 "an analyst approves"
pass "the person who submitted a plan cannot approve it, nor can an analyst (403)"
CODE=$(curl -s -o "$W/body" -w '%{http_code}' -X POST -H "Authorization: Bearer $OPERATOR_TOKEN" "$API/plans/$P/approve" -d '{"comment":"ok"}')
expect 200 "another reviewer approves"
[[ $(json 'd["approved_by"]') == operator && $(json 'd["baseline_end"]') != None ]] || fail "approval record and baseline"
pass "another reviewer approves; the approval and the baseline are recorded"

# --- Pages
call "$ANALYST" POST "/plans/$P/docs" '{"title":"Safety briefing","body":"## Masks\nCheck them. @admin"}'; expect 201 "analyst writes a page"
D=$(json 'd["id"]')
call "$VIEWER" POST "/plans/$P/docs" '{"title":"x"}'; expect 403 "viewer writes a page"
call "$ADMIN" PATCH "/plans/$P/docs/$D" '{"body":"## Masks\nCheck them twice.","version":1}'; expect 200 "edit"
call "$ANALYST" PATCH "/plans/$P/docs/$D" '{"body":"stale","version":1}'; expect 409 "stale edit"
call "$VIEWER" GET "/plans/$P/docs/$D"; expect 200 "read page"
[[ $(json 'd["version"]') == 2 && $(json 'len(d["revisions"])') == 1 ]] || fail "versions"
pass "pages: an analyst writes, a viewer reads, a stale save is refused (409) and the earlier version is kept"

# --- Shared views
call "$ADMIN" POST /views "{\"title\":\"e2e shared $RUN\",\"query\":\"status=blocked\",\"shared\":true}"; expect 201 "shared view"
V=$(json 'd["id"]'); CREATED_VIEWS+=("$V")
call "$ANALYST" GET /views
[[ $(json "any(v['id']=='$V' for v in d['views'])") == True ]] || fail "shared view not seen"
call "$ANALYST" DELETE "/views/$V"; expect 404 "deleting another's view"
pass "a shared view is seen by others, who may not delete it"

# --- Maintenance and the registry's record
call "$ANALYST" POST /maintenance '{"site_id":"site-pos-alpha","title":"x","every":1}'; expect 403 "analyst creates a schedule"
call "$ADMIN" POST /maintenance '{"station":"ST01","title":"x","every":1,"asset_id":"ast-cam-alpha"}'; expect 400 "asset elsewhere"
[[ $(json 'd["error"]') == *"not at this place"* ]] || fail "asset place message"
call "$ADMIN" POST /maintenance "{\"site_id\":\"site-pos-alpha\",\"asset_id\":\"ast-cam-alpha\",\"title\":\"e2e housing check $RUN\",\"every\":2,\"unit\":\"week\",\"checklist\":[\"Housing sealed\"],\"work_type\":\"inspection\"}"
expect 201 "schedule at a post"
S1=$(json 'd["id"]'); CREATED_SCHEDULES+=("$S1")
call "$ADMIN" POST /maintenance "{\"station\":\"ST02\",\"title\":\"e2e fence check $RUN\",\"every\":3,\"unit\":\"month\"}"; expect 201 "schedule at a station"
S2=$(json 'd["id"]'); CREATED_SCHEDULES+=("$S2")
[[ $(json 'd["site_id"]') == site-st02 ]] || fail "the station's site"
pass "schedules name registry places and equipment; the station's site is filled in; equipment elsewhere is refused (400)"

call "$VIEWER" POST "/maintenance/$S1/done" '{}'; expect 403 "viewer records a visit"
call "$ANALYST" POST "/maintenance/$S1/done" '{"notes":"Resealed the housing","results":[{"text":"Housing sealed","ok":true}]}'; expect 200 "visit at Alpha"
[[ $(json 'd["log"][0]["registry_status"]') == recorded && $(json 'd["log"][0]["by"]') == analyst@kaldera.local ]] || fail "registry record at Alpha"
EV=$(json 'd["log"][0]["registry_event_id"]')
CODE=$(curl -s -o "$W/body" -w '%{http_code}' -H "Authorization: Bearer $OPERATOR_TOKEN" "$BASE/api/registry/v1/objects/asset/ast-cam-alpha/events")
expect 200 "registry record"
[[ $(json "any(e['id']=='$EV' and e['kind']=='maintenance' and e['actor']=='analyst@kaldera.local' for e in d['events'])") == True ]] || fail "the registry entry names the analyst"
pass "a visit at the post the analyst operates goes into the camera's registry record, under the analyst's name"

call "$ANALYST" POST "/maintenance/$S2/done" '{}'; expect 200 "visit at ST02"
[[ $(json 'd["log"][0]["registry_status"]') == forbidden && $(json 'd["last_done"]') != None ]] || fail "visit where the analyst may not write"
pass "where the analyst may not write the registry, the visit stands in the planner alone (registry_status forbidden)"

call "$ANALYST" POST "/maintenance/$S2/task"; expect 201 "schedule task"
T3=$(json 'd["id"]'); CREATED_TASKS+=("$T3")
call "$ANALYST" POST "/maintenance/$S2/task"; expect 409 "second open task"
call "$ANALYST" PATCH "/tasks/$T3" '{"status":"done"}'; expect 200 "finish the schedule's task"
call "$VIEWER" GET "/maintenance/$S2"
[[ $(json 'd["open_task_id"]') == "" && $(json 'len(d["log"])') == 2 ]] || fail "the task's visit"
pass "a schedule has one open task, and finishing it records the visit"

# --- Activity
call "$VIEWER" GET "/activity?plan=$P&limit=50"; expect 200 "activity"
[[ $(json "any(e['kind']=='plan_approve' and e['by']=='operator' for e in d['activity'])") == True ]] || fail "approval in the feed"
pass "the activity feed shows who did what"

echo "planner e2e: $PASSED passed"
