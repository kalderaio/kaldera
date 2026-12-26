#!/usr/bin/env bash
# Observation log and periodic reports end to end, against the running demo (scripts/local/demo.sh up), through the console's
# proxy with real sign-ins and tokens exchanged for the obslog app, as the console makes them:
#   - who may do what: a viewer reads the log and reports but records nothing; an analyst records and drafts but
#     manages no posts;
#   - the log: an observation is checked (a plume needs its colour, directions are compass points), lands in its
#     post's shift, and can change until the shift is signed; then neither the API nor the database changes it;
#   - reports: drafted with each service's data read as the obslog service, one per period, submitted by the author;
#     the author cannot sign it (two-person rule); another reviewer signs; then it is immutable in the API and the
#     database, and a correction is a new version naming it;
#   - publishing through the real Broadcast service to a group and contact made for the test.
# E2E_SESSION_TOKENS=1 uses the sign-in tokens without exchanging them for the app.
# Its post, observations and reports are for the volcano id e2e-test-volcano: the signed ones stay by design and the
# post is left inactive. The Broadcast group and contact are removed and the settings restored.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/obslog/v1"
VOLCANO=e2e-test-volcano
W=$(mktemp -d /tmp/kalobslog.XXXX)
DRAFTS=() GROUPS_MADE=() CONTACTS=()
SETTINGS_BACKUP="" POST=""
PASSED=0

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 2000 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }
json() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d}))' "$W/body" "$1"; }

call() { # call <token> <method> <path> [body] -> status in $CODE, body in $W/body
  local tok=$1 method=$2 path=$3 body=${4:-} url
  url=$API$path
  [[ $path == /api/* ]] && url=$BASE$path
  local args=(-s -o "$W/body" -w '%{http_code}' -X "$method" -H "Authorization: Bearer $tok")
  [[ -n $body ]] && args+=(-H 'Content-Type: application/json' --data "$body")
  CODE=$(curl "${args[@]}" "$url")
}
expect() { [[ $CODE == "$1" ]] || fail "$2: got $CODE, want $1"; }
psql_obslog() { docker compose -f deploy/local/docker-compose.yml exec -T postgres psql -U iam -d obslog -v ON_ERROR_STOP=1 -tAc "$1" 2>&1 || true; }

signin() { # signin <email> <password> -> a token exchanged for the obslog app
  local user
  user=$(scripts/local/mfa-signin.py "$BASE/api/iam" -d "{\"email\":\"$1\",\"password\":\"$2\"}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') || fail "sign-in of $1"
  [[ ${E2E_SESSION_TOKENS:-} == 1 ]] && { echo "$user"; return; }
  curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" -d '{"audience":"obslog","ttl_seconds":900}' |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "token exchange for $1"
}

cleanup() {
  set +e
  for id in ${DRAFTS[@]+"${DRAFTS[@]}"}; do call "$ADMIN" DELETE "/reports/$id"; done
  [[ -n $POST ]] && call "$ADMIN" PUT "/posts/$POST" '{"active":false}'
  [[ -n $SETTINGS_BACKUP ]] && call "$ADMIN" PUT /settings "$SETTINGS_BACKUP"
  for id in ${CONTACTS[@]+"${CONTACTS[@]}"}; do call "$BC_ADMIN" DELETE "/api/broadcast/v1/contacts/$id"; done
  for id in ${GROUPS_MADE[@]+"${GROUPS_MADE[@]}"}; do call "$BC_ADMIN" DELETE "/api/broadcast/v1/groups/$id"; done
  rm -rf "$W"
}
trap cleanup EXIT

[[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/obslog/readyz") == 200 ]] || fail "the obslog service is not ready behind the console"
pass "the obslog service is ready behind the console's proxy"

ADMIN=$(signin admin@kaldera.local dev-admin-password-123)
ANALYST=$(signin analyst@kaldera.local dev-analyst-password-123)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123)
BC_ADMIN=$(scripts/local/mfa-signin.py "$BASE/api/iam" -d '{"email":"admin@kaldera.local","password":"dev-admin-password-123"}' |
  python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])')
RUN=$RANDOM

# --- Who may do what
call "" GET /posts; expect 401 "no token"
call "$VIEWER" GET /posts; expect 200 "viewer lists posts"
call "$VIEWER" GET /reports; expect 200 "viewer lists reports"
call "$VIEWER" POST /entries '{"post_id":"x"}'; expect 403 "viewer records"
call "$VIEWER" POST /reports "{\"volcano\":\"$VOLCANO\",\"kind\":\"daily\"}"; expect 403 "viewer drafts"
call "$ANALYST" POST /posts "{\"volcano\":\"$VOLCANO\",\"display_name\":\"x\"}"; expect 403 "analyst adds a post"
call "$ANALYST" PUT /settings '{}'; expect 403 "analyst changes settings"
pass "no token is refused (401); a viewer reads the log and reports but records and drafts nothing; an analyst manages no posts or settings (403)"

# --- A post for the test
call "$ADMIN" GET "/posts?volcano=$VOLCANO"; expect 200 "test posts"
POST=$(json '[p["id"] for p in d["posts"] if p["display_name"]=="E2E test post"][:1] and [p["id"] for p in d["posts"] if p["display_name"]=="E2E test post"][0] or ""')
if [[ -z $POST ]]; then
  call "$ADMIN" POST /posts "{\"volcano\":\"$VOLCANO\",\"display_name\":\"E2E test post\",\"view_azimuth_deg\":180,\"distance_km\":6,\"notes\":\"end-to-end test\"}"; expect 201 "post"
  POST=$(json 'd["id"]')
else
  call "$ADMIN" PUT "/posts/$POST" '{"active":true}'; expect 200 "reactivate the test post"
fi
[[ $(json 'd["name"]') == "//obslog.openkaldera.org/posts/$POST" ]] || fail "post resource name"
call "$ADMIN" POST /posts "{\"volcano\":\"$VOLCANO\",\"display_name\":\"Bad\",\"view_azimuth_deg\":400}"; expect 400 "bad azimuth"
pass "a reviewer adds an observation post named as a platform resource; a bad view azimuth is refused (400)"

# --- The log
# A past hour of its own, so each run's shift is new: a signed shift takes no more observations.
NOW=$(python3 -c "import datetime; print((datetime.datetime.now(datetime.UTC)-datetime.timedelta(hours=24+($RUN*7)%40000)).strftime('%Y-%m-%dT%H:%M:%SZ'))")
call "$ANALYST" POST /entries "{\"post_id\":\"$POST\",\"observed_at\":\"$NOW\",\"weather\":\"clear\",\"visibility\":\"good\",\"summit\":\"clear\",\"plume\":{\"observed\":true}}"
expect 400 "plume without colour"
call "$ANALYST" POST /entries "{\"post_id\":\"$POST\",\"observed_at\":\"$NOW\",\"weather\":\"clear\",\"visibility\":\"good\",\"summit\":\"clear\",\"activity\":[{\"kind\":\"avalanche\",\"direction\":\"up\",\"count\":1}]}"
expect 400 "direction not a compass point"
FUTURE=$(python3 -c 'import datetime; print((datetime.datetime.now(datetime.UTC)+datetime.timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%SZ"))')
call "$ANALYST" POST /entries "{\"post_id\":\"$POST\",\"observed_at\":\"$FUTURE\",\"weather\":\"clear\",\"visibility\":\"good\",\"summit\":\"clear\"}"
expect 400 "observation in the future"
ENTRY_BODY="\"weather\":\"partly_cloudy\",\"visibility\":\"good\",\"summit\":\"clear\",\"plume\":{\"observed\":true,\"colour\":\"white\",\"intensity\":\"thin\",\"height_m\":300,\"drift\":\"W\"},\"activity\":[{\"kind\":\"avalanche\",\"direction\":\"SW\",\"runout_m\":1500,\"count\":2}],\"incandescence\":\"none\",\"sounds\":[\"rumble\"],\"notes\":\"E2E $RUN\""
call "$ANALYST" POST /entries "{\"post_id\":\"$POST\",\"observed_at\":\"$NOW\",$ENTRY_BODY}"; expect 201 "observation"
E1=$(json 'd["id"]'); SHIFT=$(json 'd["shift_id"]')
[[ $(json 'd["created_by"]') == analyst@kaldera.local && $SHIFT == sh-$POST-* && $(json 'd["signed"]') == False ]] || fail "observation"
call "$ANALYST" PUT "/entries/$E1" '{"notes":"E2E edited"}'; expect 200 "edit before signing"
call "$VIEWER" GET "/shifts/$SHIFT"; expect 200 "shift"
[[ $(json 'd["status"]') == open && $(json 'd["entry_count"]') == 1 && $(json 'd["entries"][0]["notes"]') == "E2E edited" ]] || fail "open shift"
pass "an observation is checked (400 for a plume without colour, a bad direction, a future time), lands in its post's shift, and changes while the shift is open"

call "$VIEWER" POST "/shifts/$SHIFT/sign" '{}'; expect 403 "viewer signs"
call "$ANALYST" POST "/shifts/$SHIFT/sign" '{"comment":"E2E handover"}'; expect 200 "sign shift"
[[ $(json 'd["status"]') == signed && $(json 'd["signed_by"]') == analyst@kaldera.local ]] || fail "signed shift"
call "$ANALYST" POST "/shifts/$SHIFT/sign" '{}'; expect 409 "sign twice"
call "$ANALYST" PUT "/entries/$E1" '{"notes":"tampered"}'; expect 409 "edit after signing"
call "$ADMIN" DELETE "/entries/$E1"; expect 409 "delete after signing"
REFUSAL=$(psql_obslog "UPDATE obslog_entries SET doc = jsonb_set(doc, '{notes}', '\"tampered\"') WHERE id = '$E1'")
[[ $REFUSAL == *"signed shift and is immutable"* ]] || fail "the database accepted an UPDATE of a signed observation: $REFUSAL"
call "$VIEWER" GET "/entries/$E1"; expect 200 "read back"
[[ $(json 'd["notes"]') == "E2E edited" && $(json 'd["signed"]') == True ]] || fail "the signed observation changed"
pass "signing a shift freezes its observations: the API refuses changes (409) and so does the database itself"

# --- Reports and the two-person rule
DAY=$(python3 -c "import datetime,random; print((datetime.date.today()-datetime.timedelta(days=30+$RUN%3000)).isoformat())")
call "$ANALYST" POST /reports "{\"volcano\":\"$VOLCANO\",\"kind\":\"daily\",\"period_start\":\"2999-01-01\"}"; expect 400 "future period"
call "$ANALYST" POST /reports "{\"volcano\":\"$VOLCANO\",\"kind\":\"fortnightly\",\"period_start\":\"$DAY\"}"; expect 400 "bad kind"
call "$ANALYST" POST /reports "{\"volcano\":\"$VOLCANO\",\"kind\":\"daily\",\"period_start\":\"$DAY\"}"; expect 201 "draft"
R1=$(json 'd["id"]'); DRAFTS+=("$R1")
[[ $(json 'd["status"]') == draft && $(json 'd["version"]') == 1 && $(json 'd["data"]["observations"]["status"]') == ok ]] || fail "draft report"
SECTIONS=$(json '",".join(k+"="+d["data"][k]["status"] for k in ("seismicity","rsam","deformation","lahar","aviation","observations","level"))')
call "$ANALYST" POST /reports "{\"volcano\":\"$VOLCANO\",\"kind\":\"daily\",\"period_start\":\"$DAY\"}"; expect 409 "second report for the period"
[[ $(json 'd["details"]["existing_id"]') == "$R1" ]] || fail "the duplicate does not name the existing report"
call "$ANALYST" POST "/reports/$R1/submit"; expect 409 "submit without narrative"
call "$ANALYST" PUT "/reports/$R1" "{\"narrative\":\"E2E TEST $RUN narrative.\",\"recommendations\":\"E2E TEST.\"}"; expect 200 "narrative"
call "$ANALYST" POST "/reports/$R1/submit"; expect 200 "submit"
call "$ANALYST" PUT "/reports/$R1" '{"narrative":"late"}'; expect 409 "edit after submitting"
pass "a report is drafted with the services' data read as obslog ($SECTIONS), one per period (409 naming it), and needs a narrative before submission"

call "$ANALYST" POST "/reports/$R1/sign" '{}'
[[ $CODE == 403 ]] || fail "the author signed their own report: $CODE"
call "$ADMIN" POST "/reports/$R1/return" '{}'; expect 400 "return without comment"
call "$ADMIN" POST "/reports/$R1/return" '{"comment":"E2E: add the sound."}'; expect 200 "return"
[[ $(json 'd["status"]') == draft && $(json 'd["return_comment"]') == "E2E: add the sound." ]] || fail "returned"
call "$ANALYST" POST "/reports/$R1/submit"; expect 200 "resubmit"
call "$ADMIN" POST "/reports/$R1/sign" '{"comment":"E2E"}'; expect 200 "sign"
[[ $(json 'd["status"]') == signed && $(json 'd["signed_by"]') == admin@kaldera.local && $(json 'd["created_by"]') == analyst@kaldera.local ]] || fail "signed report"
[[ $(json '",".join(h["action"] for h in d["history"])') == created,submitted,returned,submitted,signed ]] || fail "history: $(json 'd["history"]')"
DRAFTS=()
pass "the author cannot sign (403, two-person rule); a reviewer returns it with a comment, then signs the resubmitted report"

call "$ADMIN" PUT "/reports/$R1" '{"narrative":"tampered"}'; expect 409 "change a signed report"
call "$ADMIN" DELETE "/reports/$R1"; expect 409 "delete a signed report"
call "$ADMIN" POST "/reports/$R1/refresh"; expect 409 "refresh a signed report"
REFUSAL=$(psql_obslog "UPDATE obslog_reports SET doc = jsonb_set(doc, '{narrative}', '\"tampered\"') WHERE id = '$R1'")
[[ $REFUSAL == *"was signed and is immutable"* ]] || fail "the database accepted an UPDATE of a signed report: $REFUSAL"
REFUSAL=$(psql_obslog "DELETE FROM obslog_report_history WHERE report_id = '$R1'")
[[ $REFUSAL == *"append-only"* ]] || fail "the database deleted a report's history: $REFUSAL"
pass "a signed report cannot be changed, refreshed or deleted through the API (409) nor in the database, and its history is append-only"

call "$ANALYST" POST "/reports/$R1/correct" '{}'; expect 400 "correction without note"
call "$ANALYST" POST "/reports/$R1/correct" '{"note":"E2E: plume height was 400 m."}'; expect 201 "correction"
R2=$(json 'd["id"]'); DRAFTS+=("$R2")
[[ $(json 'd["corrects"]') == "$R1" && $(json 'd["version"]') == 2 && $(json 'd["status"]') == draft ]] || fail "correction"
call "$ANALYST" POST "/reports/$R1/correct" '{"note":"again"}'; expect 409 "second correction"
[[ $(json 'd["details"]["existing_id"]') == "$R2" ]] || fail "the second correction does not name the first"
call "$VIEWER" GET "/reports/$R1"; expect 200 "corrected report"
[[ $(json 'd["corrected_by"]') == "$R2" && $(json 'd["narrative"]') == "E2E TEST $RUN narrative." ]] || fail "the corrected report"
pass "a correction is a new version naming the signed report, which stays unchanged and points to it; only one correction per report (409)"

# --- Publishing through Broadcast
call "$ADMIN" GET /settings; expect 200 "settings"
SETTINGS_BACKUP=$(python3 -c 'import json,sys; s=json.load(open(sys.argv[1])); print(json.dumps({k:s[k] for k in ("broadcast_groups","broadcast_priority")}))' "$W/body")
call "$ADMIN" PUT /settings '{"broadcast_groups":[]}'; expect 200 "no groups"
call "$VIEWER" POST "/reports/$R1/publish" '{}'; expect 403 "viewer publishes"
call "$ADMIN" POST "/reports/$R1/publish" '{}'; expect 409 "publish without groups"
call "$BC_ADMIN" POST /api/broadcast/v1/groups "{\"display_name\":\"obslog e2e $RUN\",\"colour\":\"teal\"}"; [[ $CODE == 201 ]] || fail "Broadcast group: $CODE"
G=$(json 'd["id"]'); GROUPS_MADE+=("$G")
EMAIL="obslog-e2e-$RUN@example.org"
call "$BC_ADMIN" POST /api/broadcast/v1/contacts "{\"display_name\":\"Obslog e2e $RUN\",\"emails\":[{\"label\":\"work\",\"address\":\"$EMAIL\"}],\"groups\":[\"$G\"],\"consent\":{\"email\":{\"status\":\"opted_in\"}}}"
[[ $CODE == 201 ]] || fail "Broadcast contact: $CODE"
CONTACTS+=("$(json 'd["id"]')")
call "$ADMIN" PUT /settings "{\"broadcast_groups\":[\"$G\"],\"broadcast_priority\":\"routine\"}"; expect 200 "groups for the test"
call "$ADMIN" POST "/reports/$R2/publish" '{}'; expect 409 "publish a draft"
call "$ADMIN" POST "/reports/$R1/publish" '{}'; expect 200 "publish"
STATUS=$(json 'd["publication"]["status"]'); BID=$(json 'd["publication"]["broadcast_id"]')
[[ $STATUS == sent || $STATUS == awaiting_approval ]] || fail "publication: $STATUS $(json 'd["publication"]["reason"]')"
call "$ADMIN" POST "/reports/$R1/publish" '{}'; expect 409 "publish twice"
call "$BC_ADMIN" GET "/api/broadcast/v1/broadcasts/$BID"; expect 200 "the broadcast in Broadcast"
[[ $(json 'd["audience"]["groups"]') == "['$G']" ]] || fail "broadcast audience"
HELD=$(json 'd["status"]=="scheduled" and d["held_until"] is not None')
DONE=0
for _ in $(seq 1 30); do
  [[ $HELD == True ]] && break
  call "$VIEWER" GET "/reports/$R1/deliveries"; expect 200 "deliveries"
  [[ $(json "[x['status'] for x in d['recipients']][:1]") =~ sent|delivered|read ]] && { DONE=1; break; }
  sleep 1
done
if [[ $HELD == True ]]; then
  call "$VIEWER" GET "/reports/$R1/deliveries"; expect 200 "deliveries"
  [[ $(json 'd["broadcast_status"]') == scheduled ]] || fail "the held broadcast is not shown as scheduled"
  DELIVERY="held by Broadcast's quiet hours, shown as scheduled"
else
  [[ $DONE == 1 ]] || fail "the email to the test contact was not sent: $(cat "$W/body")"
  DELIVERY="email sent to the test contact"
fi
pass "a signed report is published once through the real Broadcast service to the chosen group ($STATUS; $DELIVERY)"

call "$ANALYST" DELETE "/reports/$R2"; expect 204 "delete the correction draft"
DRAFTS=()
echo "OK: $PASSED checks passed"
