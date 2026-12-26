#!/usr/bin/env bash
# Aviation notices (VONA) end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy with
# real sign-ins and tokens exchanged for the Aviation app, as the console makes them:
#   - who may do what: a viewer reads notices but drafts nothing and cannot see the settings; an analyst drafts and
#     submits but cannot approve; the person who submits cannot approve;
#   - the rules: an ash-cloud height needs an eruption; returning needs a comment; one pending notice per volcano;
#   - the two-person flow: the time of origin, number and text are fixed at submission and sent unchanged;
#   - delivery: AFTN through the gateway stub, email through the real Broadcast service to a contact made for the
#     test, followed until Broadcast reports it;
#   - immutability: the API refuses changes to a sent notice and so does the database itself; a correction is a new
#     notice;
#   - observations.
# E2E_SESSION_TOKENS=1 uses the sign-in tokens without exchanging them for the app: Broadcast checks the approval it
# is given against the apps compiled into it, so a Broadcast built before the Aviation app existed refuses an
# exchanged token until it is rebuilt.
# Its notices are TEST notices for the volcano id e2e-test-volcano: they do not change any colour code and, being
# sent, stay in the history by design. Everything else it creates is removed and the settings are restored.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/aviation/v1"
VOLCANO=e2e-test-volcano
W=$(mktemp -d /tmp/kalaviation.XXXX)
DRAFTS=() OBSERVATIONS=() RECIPIENTS=() CONTACTS=()
SETTINGS_BACKUP=""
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

signin() { # signin <email> <password> -> a token exchanged for the Aviation app
  local user
  user=$(scripts/local/mfa-signin.py "$BASE/api/iam" -d "{\"email\":\"$1\",\"password\":\"$2\"}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') || fail "sign-in of $1"
  [[ ${E2E_SESSION_TOKENS:-} == 1 ]] && { echo "$user"; return; }
  curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" -d '{"audience":"aviation","ttl_seconds":900}' |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "token exchange for $1"
}

cleanup() {
  set +e
  for id in ${DRAFTS[@]+"${DRAFTS[@]}"}; do
    call "$ADMIN" POST "/notices/$id/return" '{"comment":"end-to-end test"}'
    call "$ADMIN" DELETE "/notices/$id"
  done
  for id in ${OBSERVATIONS[@]+"${OBSERVATIONS[@]}"}; do call "$ADMIN" DELETE "/observations/$id"; done
  for id in ${RECIPIENTS[@]+"${RECIPIENTS[@]}"}; do call "$ADMIN" DELETE "/recipients/$id"; done
  for id in ${CONTACTS[@]+"${CONTACTS[@]}"}; do call "$BC_ADMIN" DELETE "/api/broadcast/v1/contacts/$id"; done
  [[ -n $SETTINGS_BACKUP ]] && call "$ADMIN" PUT /settings "$SETTINGS_BACKUP"
  rm -rf "$W"
}
trap cleanup EXIT

[[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/aviation/readyz") == 200 ]] || fail "the aviation service is not ready behind the console"
pass "the aviation service is ready behind the console's proxy"

ADMIN=$(signin admin@kaldera.local dev-admin-password-123)
ANALYST=$(signin analyst@kaldera.local dev-analyst-password-123)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123)
BC_ADMIN=$(scripts/local/mfa-signin.py "$BASE/api/iam" -d '{"email":"admin@kaldera.local","password":"dev-admin-password-123"}' |
  python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])')
RUN=$RANDOM

# --- Who may do what
call "" GET /notices; expect 401 "no token"
call "$VIEWER" GET /notices; expect 200 "viewer lists notices"
call "$VIEWER" GET /volcanoes; expect 200 "viewer reads colour codes"
call "$VIEWER" POST /notices "{\"volcano\":\"$VOLCANO\"}"; expect 403 "viewer drafts"
call "$VIEWER" GET /settings; expect 403 "viewer reads settings"
call "$ANALYST" PUT /settings '{}'; expect 403 "analyst changes settings"
pass "no token is refused (401); a viewer reads notices and colour codes but drafts nothing and cannot see the settings (403)"

# --- Settings for the test: two-person rule on, AFTN on, a recipient with a Broadcast contact made for it
call "$ADMIN" GET /settings; expect 200 "settings"
SETTINGS_BACKUP=$(cat "$W/body")
TEST_SETTINGS=$(python3 -c 'import json,sys; s=json.loads(sys.argv[1]); s.update(two_person_rule=True, broadcast_priority="warning");
s["aftn"]={"enabled":True,"originator":s["aftn"].get("originator") or "ZZZZYMYX","priority":"FF"}
s["svo"]=s["svo"] or "SAMPLE VOLCANO OBSERVATORY"; s["contacts"]=s["contacts"] or "DUTY OFFICER PTEL +62 812-0000-1234"
[s.pop(k,None) for k in ("updated_at","updated_by")]; print(json.dumps(s))' "$SETTINGS_BACKUP")
call "$ADMIN" PUT /settings "$TEST_SETTINGS"; expect 200 "settings for the test"
EMAIL="vona-e2e-$RUN@vaac.example.org"
call "$BC_ADMIN" POST /api/broadcast/v1/contacts "{\"display_name\":\"VONA e2e $RUN\",\"emails\":[{\"label\":\"work\",\"address\":\"$EMAIL\"}],\"consent\":{\"email\":{\"status\":\"opted_in\"}}}"
[[ $CODE == 201 ]] || fail "Broadcast contact for the test: $CODE"
CONTACTS+=("$(json 'd["id"]')")
call "$ADMIN" POST /recipients "{\"display_name\":\"VONA e2e $RUN\",\"kind\":\"vaac\",\"channel\":\"email\",\"address\":\"$EMAIL\"}"; expect 201 "email recipient"
RECIPIENTS+=("$(json 'd["id"]')")
call "$ADMIN" POST /recipients "{\"display_name\":\"Dup\",\"kind\":\"vaac\",\"channel\":\"email\",\"address\":\"$EMAIL\"}"; expect 409 "duplicate recipient"
call "$ADMIN" POST /recipients '{"display_name":"Bad","kind":"acc","channel":"aftn","address":"ZZZ"}'; expect 400 "bad AFTN address"
pass "an owner sets the two-person rule and adds a recipient linked to a Broadcast contact; duplicates (409) and bad AFTN addresses (400) are refused"

ERUPTION="\"volcano\":\"$VOLCANO\",\"status_indicator\":\"TEST\",\"volcano_name\":\"E2E TEST\",\"volcano_number\":\"\",\"lat\":-7.5,\"lon\":100.4,\"area\":\"TESTLAND\",\"source_elev_m\":2900,\"current_code\":\"red\",\"activity\":\"eruption_ongoing\",\"onset_kind\":\"unknown\",\"duration_kind\":\"ongoing_cons\",\"cloud_kind\":\"height\",\"cloud_height_m\":7600,\"cloud_unit\":\"FT\",\"height_source\":\"GND OBSERVER\",\"movement\":\"SW\",\"remarks\":\"E2E TEST $RUN\""

# --- The rules
call "$ANALYST" POST /notices "{\"volcano\":\"$VOLCANO\",\"status_indicator\":\"TEST\",\"volcano_name\":\"E2E TEST\",\"area\":\"TESTLAND\",\"current_code\":\"orange\",\"activity\":\"heightened_unrest\",\"cloud_kind\":\"height\",\"cloud_height_m\":5000,\"height_source\":\"GND\",\"movement\":\"W\"}"
expect 201 "draft with a cloud and no eruption"
BAD=$(json 'd["id"]'); DRAFTS+=("$BAD")
call "$ANALYST" POST "/notices/$BAD/submit"; expect 409 "cloud without eruption"
[[ $(json 'd["error"]') == *"cloud_kind (cloudNeedsEruption)"* ]] || fail "rule message"
call "$ANALYST" POST /notices '{"volcano":"x","current_code":"purple"}'; expect 400 "bad colour code"
pass "an ash-cloud height without an eruption cannot be submitted (409), and a bad element is refused (400)"

# --- Two-person flow
call "$ANALYST" POST /notices "{$ERUPTION}"; expect 201 "analyst drafts"
N1=$(json 'd["id"]'); DRAFTS+=("$N1")
[[ $(json 'd["name"]') == "//aviation.openkaldera.org/notices/$N1" && $(json 'd["created_by"]') == analyst@kaldera.local ]] || fail "name or author"
call "$ANALYST" POST "/notices/$N1/send"; expect 403 "analyst sends"
call "$ANALYST" POST "/notices/$N1/submit"; expect 200 "analyst submits"
NUMBER=$(json 'd["number"]'); TEXT=$(json 'd["text"]')
[[ $(json 'd["status"]') == pending_approval && $NUMBER == 20*/* && $TEXT == VONA$'\n'"STATUS: TEST"* ]] || fail "submitted notice"
[[ $TEXT == *"VA CLD HGT: 25000FT AMSL"* ]] || fail "rendered cloud height"
call "$ANALYST" POST /notices "{$ERUPTION}"; expect 201 "second draft"
N2=$(json 'd["id"]'); DRAFTS+=("$N2")
call "$ANALYST" POST "/notices/$N2/submit"; expect 409 "second pending"
call "$ANALYST" POST "/notices/$N1/approve"; expect 403 "analyst approves"
call "$ADMIN" POST "/notices/$N1/return"; expect 400 "return without a comment"
pass "an analyst submits; number, time of origin and text are fixed; one pending notice per volcano (409); an analyst cannot approve (403); returning needs a comment (400)"

call "$ADMIN" POST "/notices/$N1/approve"; expect 200 "admin approves"
[[ $(json 'd["status"]') == sent && $(json 'd["text"]') == "$TEXT" && $(json 'd["approved_by"]') == admin@kaldera.local && $(json 'd["submitted_by"]') == analyst@kaldera.local ]] || fail "sent notice"
[[ $(json '",".join(h["action"] for h in d["history"])') == created,submitted,approved,sent ]] || fail "history"
pass "a reviewer approves; the notice is sent with exactly the approved text and its history"

call "$ADMIN" PUT "/notices/$N1" '{"remarks":"changed"}'; expect 409 "change a sent notice"
call "$ADMIN" DELETE "/notices/$N1"; expect 409 "delete a sent notice"
DB_REFUSAL=$(docker compose -f deploy/local/docker-compose.yml exec -T postgres psql -U iam -d aviation -v ON_ERROR_STOP=1 -tAc \
  "UPDATE aviation_notices SET doc = jsonb_set(doc, '{remarks}', '\"tampered\"') WHERE id = '$N1'" 2>&1 || true)
[[ $DB_REFUSAL == *"was sent and is immutable"* ]] || fail "the database accepted an UPDATE of a sent notice: $DB_REFUSAL"
DB_REFUSAL=$(docker compose -f deploy/local/docker-compose.yml exec -T postgres psql -U iam -d aviation -v ON_ERROR_STOP=1 -tAc \
  "DELETE FROM aviation_notice_history WHERE notice_id = '$N1'" 2>&1 || true)
[[ $DB_REFUSAL == *"append-only"* ]] || fail "the database deleted a notice's history: $DB_REFUSAL"
call "$VIEWER" GET "/notices/$N1"; expect 200 "read back"
[[ $(json 'd["remarks"]') == "E2E TEST $RUN" ]] || fail "the sent notice changed"
pass "a sent notice cannot be changed or deleted through the API (409) nor in the database itself, and its history is append-only"

# --- Delivery
DONE=""
for _ in $(seq 20); do
  call "$VIEWER" GET "/notices/$N1/deliveries"; expect 200 "deliveries"
  AFTN=$(json '[x["status"]+"/"+x["reason"] for x in d["deliveries"] if x["channel"]=="aftn"][:1]')
  MAIL=$(json "[x['status'] for x in d['deliveries'] if x['address']=='$EMAIL'][0]")
  [[ $MAIL == sent || $MAIL == delivered || $MAIL == read ]] && { DONE=1; break; }
  sleep 1.5
done
[[ $AFTN == "['sent/gateway_stub']" ]] || fail "AFTN delivery: $AFTN"
[[ -n $DONE ]] || fail "the email did not go through Broadcast: $MAIL"
BID=$(json "[x['broadcast_id'] for x in d['deliveries'] if x['address']=='$EMAIL'][0]")
call "$BC_ADMIN" GET "/api/broadcast/v1/broadcasts/$BID"; expect 200 "the broadcast in Broadcast"
[[ $(json 'd["review"]["by"]') == admin@kaldera.local && $(json 'd["submitted_by"]') == service:aviation ]] || fail "Broadcast's approval: $(json 'd.get("review")') by $(json 'd.get("submitted_by")')"
[[ $(json 'd["content"][0]["email_body"]') == "$TEXT" ]] || fail "the email body is not the notice"
pass "AFTN goes to the gateway stub; the email goes through Broadcast ($MAIL), drafted by service:aviation and approved there by the approving person, with the notice text unchanged"

# --- Correction
call "$ANALYST" POST "/notices/$N1/correct"; expect 201 "correction"
C1=$(json 'd["id"]'); DRAFTS+=("$C1")
[[ $(json 'd["corrects"]') == "$N1" && $(json 'd["remarks"]') == "CORRECTS VONA $NUMBER."* ]] || fail "correction draft"
call "$ANALYST" PUT "/notices/$C1" '{"cloud_height_m":9100}'; expect 200 "edit correction"
call "$ADMIN" DELETE "/notices/$N2"; expect 204 "delete the other draft"
call "$ANALYST" POST "/notices/$C1/submit"; expect 200 "submit correction"
call "$ADMIN" POST "/notices/$C1/approve"; expect 200 "approve correction"
call "$VIEWER" GET "/notices/$N1"
[[ $(json 'd["corrected_by"]') == "$C1" && $(json 'd["cloud_height_m"]') == 7600 ]] || fail "corrected notice"
call "$ANALYST" POST "/notices/$N1/correct"; expect 409 "correct twice"
pass "a correction is a new notice that cites the old one; the old one stays as sent and cannot be corrected twice (409)"

# --- Return
call "$ANALYST" POST /notices "{$ERUPTION}"; expect 201 "draft to return"
N3=$(json 'd["id"]'); DRAFTS+=("$N3")
call "$ANALYST" POST "/notices/$N3/submit"; expect 200 "submit"
call "$ADMIN" POST "/notices/$N3/return" '{"comment":"Check the height source."}'; expect 200 "return"
[[ $(json 'd["status"]') == draft && $(json 'd["number"]') == None && $(json 'd["return_comment"]') == "Check the height source." ]] || fail "returned notice"
pass "a returned notice is a draft again, without number or text, with the comment"

# --- Observations
call "$ANALYST" POST /observations "{\"volcano\":\"$VOLCANO\",\"observed_at\":\"2099-01-01T00:00:00Z\"}"; expect 400 "future observation"
NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ)
call "$ANALYST" POST /observations "{\"volcano\":\"$VOLCANO\",\"observed_at\":\"$NOW\",\"height_m\":6000,\"direction\":\"SW\",\"source\":\"visual\",\"colour\":\"grey\",\"notes\":\"e2e $RUN\"}"
expect 201 "analyst records an observation"
O1=$(json 'd["id"]'); OBSERVATIONS+=("$O1")
call "$VIEWER" GET "/observations?volcano=$VOLCANO"; expect 200 "viewer reads observations"
[[ $(json "any(o['id']=='$O1' for o in d['observations'])") == True ]] || fail "observation listed"
call "$VIEWER" POST /observations "{\"volcano\":\"$VOLCANO\",\"observed_at\":\"$NOW\"}"; expect 403 "viewer records"
pass "an analyst records a plume observation (a future one is refused, 400); a viewer reads but cannot record (403)"

call "$VIEWER" GET /volcanoes
[[ $(json "[v['colour_code'] for v in d['volcanoes'] if v['volcano']=='$VOLCANO'][0]") == unassigned ]] || fail "TEST notices must not set a colour code"
pass "TEST notices do not change the volcano's colour code"

echo "aviation e2e: $PASSED checks passed"
