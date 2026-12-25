#!/usr/bin/env bash
# The broadcast service end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy with
# real sign-ins and tokens exchanged for the Broadcast app, as the console makes them:
#   - who may do what: contacts are personal data (operators only: an analyst reads templates, a viewer nothing);
#     the caller is always the token's person;
#   - contacts, a group, consent, an import with a bad row, the suppression list;
#   - a template and a broadcast through the two-person rule (the one who wrote or submitted cannot approve);
#   - sending on the simulated provider at the channel's rate until every message settles, with per-recipient
#     history; the send checks; quiet hours holding a routine message;
#   - a STOP reply (a signed simulated callback) opting the contact out at once;
#   - channel secrets: written, never returned.
# What it creates is removed at the end, except sent broadcasts, which are kept as records (their titles start e2e).
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/broadcast/v1"
OPERATOR_TOKEN=dev-admin-00000000000000000003 # user:operator, an admin from deploy/local/config/tokens.json
HOOK_SECRET_FILE=${BROADCAST_WEBHOOK_SECRET_FILE:-.state/demo/broadcast-webhook.secret}
W=$(mktemp -d /tmp/kalbroadcast.XXXX)
CONTACTS=() GROUPS_MADE=() TEMPLATES=() SUPPRESSIONS=() DRAFTS=()
SETTINGS_BACKUP=""
PASSED=0

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 2000 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }
json() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d}))' "$W/body" "$1"; }

# call <token> <method> <path> [body] -> status in $CODE, body in $W/body
call() {
  local tok=$1 method=$2 path=$3 body=${4:-}
  local args=(-s -o "$W/body" -w '%{http_code}' -X "$method")
  [[ -n $tok ]] && args+=(-H "Authorization: Bearer $tok")
  [[ -n $body ]] && args+=(-H 'Content-Type: application/json' --data "$body")
  CODE=$(curl "${args[@]}" "$API$path")
}
expect() { [[ $CODE == "$1" ]] || fail "$2: got $CODE, want $1"; }

signin() { # signin <email> <password> -> a token exchanged for the Broadcast app
  local user app
  user=$(scripts/local/mfa-signin.py "$BASE/api/iam" -d "{\"email\":\"$1\",\"password\":\"$2\"}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') || fail "sign-in of $1"
  app=$(curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" -d '{"audience":"broadcast","ttl_seconds":900}' |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') || fail "token exchange for $1"
  echo "$app"
}

# hook <json>: a simulated provider callback, signed as the service expects.
hook() {
  local sig
  sig=$(printf '%s' "$1" | openssl dgst -sha256 -hmac "$(cat "$HOOK_SECRET_FILE")" | sed 's/^.* //')
  CODE=$(curl -s -o "$W/body" -w '%{http_code}' -X POST -H "X-Signature-256: sha256=$sig" -H 'Content-Type: application/json' --data "$1" "$API/webhooks/simulated")
}

# settle <id>: wait until a broadcast has no message on the way.
settle() {
  local i st
  for i in $(seq 90); do
    call "$ADMIN" GET "/broadcasts/$1"
    st=$(json 'd["status"]')
    [[ $st == sent || $st == failed || $st == cancelled ]] && return
    sleep 1
  done
  fail "broadcast $1 did not settle (status $st)"
}

cleanup() {
  set +eu
  [[ -n $SETTINGS_BACKUP ]] && call "$ADMIN" PUT /settings "$SETTINGS_BACKUP"
  for id in "${DRAFTS[@]}"; do call "$ADMIN" POST "/broadcasts/$id/cancel"; call "$ADMIN" DELETE "/broadcasts/$id"; done
  for id in "${CONTACTS[@]}"; do call "$ADMIN" DELETE "/contacts/$id"; done
  for id in "${GROUPS_MADE[@]}"; do call "$ADMIN" DELETE "/groups/$id"; done
  for id in "${TEMPLATES[@]}"; do call "$ADMIN" DELETE "/templates/$id"; done
  for id in "${SUPPRESSIONS[@]}"; do call "$ADMIN" DELETE "/suppressions/$id"; done
  rm -rf "$W"
}
trap cleanup EXIT

[[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/broadcast/readyz") == 200 ]] || fail "the broadcast service is not ready behind the console"
pass "the broadcast service is ready behind the console's proxy"
[[ -s $HOOK_SECRET_FILE ]] || fail "no simulated-callback secret at $HOOK_SECRET_FILE"

ADMIN=$(signin admin@kaldera.local dev-admin-password-123)
ANALYST=$(signin analyst@kaldera.local dev-analyst-password-123)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123)
RUN=$RANDOM
N=$(printf '%04d' $((RUN % 10000)))

# --- Who may do what
call "" GET /contacts; expect 401 "no token"
call "$VIEWER" GET /contacts; expect 403 "viewer lists contacts"
call "$VIEWER" GET /templates; expect 403 "viewer lists templates"
call "$VIEWER" GET /broadcasts; expect 403 "viewer lists broadcasts"
pass "a viewer sees no contact, template or broadcast (403); no token is refused (401)"
call "$ANALYST" GET /contacts; expect 403 "analyst lists contacts"
call "$ANALYST" GET /templates; expect 200 "analyst reads templates"
call "$ANALYST" POST /broadcasts '{"title":"analyst"}'; expect 403 "analyst writes a broadcast"
pass "contacts are personal data: an analyst may read templates but not contacts or broadcasts (403)"

# --- Contacts, a group, consent, import, suppression
call "$ADMIN" POST /groups "{\"display_name\":\"e2e group $RUN\",\"colour\":\"teal\"}"; expect 201 "group"
G=$(json 'd["id"]'); GROUPS_MADE+=("$G")
call "$ADMIN" POST /contacts "{\"display_name\":\"E2E Ayu $RUN\",\"organisation_id\":\"org-village1\",\"phones\":[{\"label\":\"mobile\",\"number\":\"0812-0009-$N\"}],\"emails\":[{\"label\":\"work\",\"address\":\"E2E.Ayu.$RUN@Example.org\"}],\"groups\":[\"$G\"],\"consent\":{\"sms\":{\"status\":\"opted_in\",\"source\":\"written\"}},\"updated_by\":\"someone@else.example\"}"
expect 201 "contact"
C1=$(json 'd["id"]'); CONTACTS+=("$C1")
[[ $(json 'd["updated_by"]') == admin@kaldera.local && $(json 'd["name"]') == "//broadcast.openkaldera.org/contacts/$C1" ]] || fail "author or name"
[[ $(json 'd["phones"][0]["number"]') == "+628120009$N" && $(json 'd["emails"][0]["address"]') == "e2e.ayu.$RUN@example.org" ]] || fail "normalised addresses"
pass "an admin adds a contact: addresses normalised, the author is the token's person, the contact is named"
call "$ADMIN" POST /contacts '{"display_name":"x","phones":[{"number":"12"}]}'; expect 422 "bad phone"
call "$ADMIN" POST /contacts '{"display_name":"x","groups":["g-krb3"]}'; expect 422 "segment as a list"
pass "a bad number and a segment as a list are refused (422)"
call "$ADMIN" PUT "/contacts/$C1/consent/email" '{"status":"opted_in","source":"verbal","note":"e2e"}'; expect 200 "consent"
call "$ADMIN" GET "/contacts/$C1/activity"
[[ $(json 'd["activity"][0]["kind"]') == consent && $(json 'd["activity"][0]["source"]') == verbal ]] || fail "consent in the activity"
pass "consent per channel is recorded with its source and shows in the contact's activity"

call "$ADMIN" POST /contacts/import "{\"contacts\":[{\"row\":2,\"display_name\":\"E2E Budi $RUN\",\"emails\":[{\"address\":\"e2e.budi.$RUN@example.org\"}],\"group_names\":[\"e2e group $RUN\"]},{\"row\":3,\"display_name\":\"\"},{\"row\":4,\"display_name\":\"Again\",\"emails\":[{\"address\":\"e2e.ayu.$RUN@example.org\"}]}],\"consent\":{\"channels\":[\"email\"],\"source\":\"import\"}}"
expect 200 "import"
[[ $(json 'd["created"]') == 1 && $(json 'd["skipped"]') == 1 && $(json 'd["errors"][0]["row"]') == 3 ]] || fail "import result"
call "$ADMIN" GET "/groups/$G"
[[ $(json 'd["member_count"]') == 2 ]] || fail "the imported contact joined the group"
call "$ADMIN" GET /contacts
C2=$(json "[c['id'] for c in d['contacts'] if c['display_name']=='E2E Budi $RUN'][0]"); CONTACTS+=("$C2")
pass "an import creates new contacts, skips a duplicate by email and reports the bad row"

call "$ADMIN" POST /suppressions "{\"channel\":\"email\",\"address\":\"E2E.Budi.$RUN@example.org\",\"reason\":\"hard_bounce\"}"; expect 201 "suppress"
SUPPRESSIONS+=("$(json 'd["id"]')")
call "$ADMIN" POST /suppressions "{\"channel\":\"email\",\"address\":\"e2e.budi.$RUN@example.org\"}"; expect 409 "suppressed twice"
call "$ADMIN" POST /audience/preview "{\"audience\":{\"groups\":[\"$G\"]},\"channels\":[\"email\",\"whatsapp\"]}"; expect 200 "preview"
[[ $(json 'd["channels"]["email"]["reachable"]') == 1 && $(json 'd["channels"]["email"]["suppressed"]') == 1 && $(json 'd["channels"]["whatsapp"]["no_address"]') == 2 ]] || fail "reach"
pass "a suppressed address is left out and the preview says why, per channel"

# --- A template through the two-person rule
call "$ADMIN" POST /templates "{\"display_name\":\"e2e notice $RUN\",\"variants\":[{\"language\":\"id\",\"email_subject\":\"Info {{area}}\",\"email_body\":\"Yth. {{name}}, info untuk {{area}}.\",\"sms_body\":\"Info {{area}}. Balas 1 bila diterima.\"}]}"
expect 201 "template"
T=$(json 'd["id"]'); TEMPLATES+=("$T")
call "$ADMIN" POST "/templates/$T/submit"; expect 200 "submit template"
call "$ADMIN" POST "/templates/$T/approve" '{}'; expect 403 "approving one's own template"
[[ $(json 'd["error"]') == *"two-person rule"* ]] || fail "two-person message"
call "$ANALYST" POST "/templates/$T/approve" '{}'; expect 403 "an analyst approves"
CODE=$(curl -s -o "$W/body" -w '%{http_code}' -X POST -H "Authorization: Bearer $OPERATOR_TOKEN" "$API/templates/$T/approve" -d '{"comment":"ok"}')
expect 200 "another reviewer approves"
[[ $(json 'd["status"]') == approved && $(json 'd["review"]["by"]') == operator ]] || fail "template review"
pass "a template's last editor cannot approve it (403); another reviewer does"

# --- An advisory broadcast: approval, send, delivery
ADV="{\"title\":\"e2e advisory $RUN\",\"priority\":\"advisory\",\"channels\":[\"email\",\"sms\"],\"language_mode\":\"id\",\"template_id\":\"$T\",\"audience\":{\"groups\":[\"$G\"]},\"request_ack\":true,\"content\":[{\"language\":\"id\",\"email_subject\":\"Info {{area}}\",\"email_body\":\"Yth. {{name}}, info untuk {{area}}.\",\"sms_body\":\"Info {{area}}. Balas 1 bila diterima.\"}],\"variables\":{}}"
call "$ADMIN" POST /broadcasts "$ADV"; expect 201 "advisory draft"
B=$(json 'd["id"]')
call "$ADMIN" POST "/broadcasts/$B/send"; expect 409 "send before approval"
call "$ADMIN" POST "/broadcasts/$B/submit"; expect 422 "a variable missing"
[[ $(json 'd["error"]') == *"missing_variable(area)"* ]] || fail "send-check message"
pass "the send checks name what fails (422 missing_variable); an advisory cannot be sent unapproved (409)"
call "$ADMIN" PUT "/broadcasts/$B" "${ADV/\"variables\":\{\}/\"variables\":{\"area\":\"Village 1\"}}"; expect 200 "fill the variable"
call "$ADMIN" POST "/broadcasts/$B/submit"; expect 200 "submit"
call "$ADMIN" POST "/broadcasts/$B/approve" '{}'; expect 403 "approving one's own broadcast"
CODE=$(curl -s -o "$W/body" -w '%{http_code}' -X POST -H "Authorization: Bearer $OPERATOR_TOKEN" "$API/broadcasts/$B/approve" -d '{}')
expect 200 "another reviewer approves the broadcast"
pass "the submitter cannot approve their broadcast (403); another reviewer does"

# Whatever the hour, the delivery checks run outside the quiet hours: they are switched off until the end.
call "$ADMIN" GET /settings; SETTINGS_BACKUP=$(cat "$W/body")
call "$ADMIN" PUT /settings "$(python3 -c 'import json,sys; s=json.loads(sys.argv[1]); s["quiet_hours"]["enabled"]=False; print(json.dumps(s))' "$SETTINGS_BACKUP")"
expect 200 "quiet hours off"
call "$ANALYST" POST "/broadcasts/$B/send"; expect 403 "an analyst sends"
call "$ADMIN" POST "/broadcasts/$B/send"; expect 200 "send"
[[ $(json 'd["sent_by"]') == admin@kaldera.local && $(json 'd["recipient_count"]') == 2 ]] || fail "snapshot: $(json 'd["recipient_count"]') recipients"
[[ $(json 'd["totals"]["excluded"]') == 2 ]] || fail "the suppressed address and the missing number are left out"
settle "$B"
[[ $(json 'd["totals"]["queued"]') == 0 && $(json 'd["totals"]["sent"]') == 2 ]] || fail "every message left"
call "$ADMIN" GET "/broadcasts/$B/recipients"; expect 200 "recipients"
[[ $(json 'all(r["events"][0]["status"]=="queued" and r["events"][1]["status"]=="sent" for r in d["recipients"])') == True ]] || fail "per-recipient history"
[[ $(json 'sorted(x["reason"] for x in d["excluded"])') == "['no_address', 'suppressed']" ]] || fail "exclusion reasons"
pass "sent on the simulated provider: a snapshot of 2 messages, 2 left out with their reasons, each queued → sent → settled with its history"

# --- STOP opts out at once
hook "{\"type\":\"reply\",\"channel\":\"sms\",\"from\":\"0812-0009-$N\",\"text\":\"STOP\"}"; expect 200 "STOP callback"
[[ $(json 'd["matched"]') == True ]] || fail "STOP matched"
call "$ADMIN" GET "/contacts/$C1"
[[ $(json 'd["consent"]["sms"]["status"]') == opted_out && $(json 'd["consent"]["sms"]["source"]') == keyword_stop ]] || fail "opted out by STOP"
call "$ADMIN" GET /replies
[[ $(json "any(r['kind']=='stop' and r['contact_id']=='$C1' and r['broadcast_id']=='$B' for r in d['replies'])") == True ]] || fail "the STOP reply in the inbox"
R=$(json "[r['id'] for r in d['replies'] if r['kind']=='stop' and r['contact_id']=='$C1'][0]")
call "$ADMIN" PUT "/replies/$R" '{"handled":true}'; expect 200 "mark the STOP handled"
[[ $(json 'd["handled_by"]') == admin@kaldera.local ]] || fail "handled by"
CODE=$(curl -s -o "$W/body" -w '%{http_code}' -X POST -H 'X-Signature-256: sha256=00' -H 'Content-Type: application/json' --data '{"type":"reply"}' "$API/webhooks/simulated")
expect 401 "unsigned callback"
call "$ADMIN" POST /audience/preview "{\"audience\":{\"contacts\":[\"$C1\"]},\"channels\":[\"sms\"]}"
[[ $(json 'd["channels"]["sms"]["opted_out"]') == 1 ]] || fail "STOP in the next audience"
pass "a STOP reply (signed callback) opts the contact out of SMS at once and is handled in the inbox; an unsigned callback is refused (401)"

# --- Quiet hours hold a routine message; a cancelled schedule sends nothing
NOWJ=$(TZ=Asia/Jakarta date +%H:%M); ENDJ=$(TZ=Asia/Jakarta date -v+2H +%H:%M 2>/dev/null || TZ=Asia/Jakarta date -d '+2 hours' +%H:%M)
call "$ADMIN" PUT /settings "$(python3 -c 'import json,sys; s=json.loads(sys.argv[1]); s["quiet_hours"]={"enabled":True,"start":sys.argv[2],"end":sys.argv[3],"timezone":"Asia/Jakarta"}; print(json.dumps(s))' "$SETTINGS_BACKUP" "$NOWJ" "$ENDJ")"
expect 200 "quiet hours now"
call "$ADMIN" POST /broadcasts "{\"title\":\"e2e quiet $RUN\",\"channels\":[\"email\"],\"audience\":{\"contacts\":[\"$C1\"]},\"content\":[{\"language\":\"id\",\"email_subject\":\"Malam\",\"email_body\":\"Pesan rutin.\"}]}"
Q=$(json 'd["id"]'); DRAFTS+=("$Q")
call "$ADMIN" POST "/broadcasts/$Q/send"; expect 200 "routine in the quiet hours"
[[ $(json 'd["status"]') == scheduled && $(json 'd["held_until"]') != None ]] || fail "held until the quiet hours end"
call "$ADMIN" POST "/broadcasts/$Q/cancel"; expect 200 "cancel"
[[ $(json 'd["status"]') == cancelled && $(json 'd["totals"]["sent"]') == 0 ]] || fail "nothing sent"
pass "quiet hours hold a routine message (held_until, scheduled); cancelling it sends nothing"

# --- Channels: secrets are write-only
call "$VIEWER" GET /channels; expect 403 "viewer lists channels"
call "$ANALYST" PUT /channels/email '{"config":{},"daily_quota":1,"rate_per_minute":1}'; expect 403 "analyst configures a channel"
call "$ADMIN" GET /channels
[[ $(json '[c["provider"] for c in d["channels"]]') == "['simulated', 'simulated', 'simulated', 'simulated']" ]] || fail "simulated providers"
EMAIL=$(python3 -c 'import json,sys; c=[c for c in json.load(open(sys.argv[1]))["channels"] if c["id"]=="email"][0]; print(json.dumps({"config":c["config"],"daily_quota":c["daily_quota"],"rate_per_minute":c["rate_per_minute"],"requires_opt_in":c["requires_opt_in"],"secrets":{"smtp_password":"e2e-not-returned-'$RUN'"}}))' "$W/body")
call "$ADMIN" PUT /channels/email "$EMAIL"; expect 200 "write a secret"
call "$ADMIN" GET /channels
! grep -q "e2e-not-returned" "$W/body" || fail "a secret came back"
[[ $(json '[c["secrets_set"] for c in d["channels"] if c["id"]=="email"][0]') == "['smtp_password']" ]] || fail "secrets_set"
call "$ADMIN" PUT /channels/email "${EMAIL/e2e-not-returned-$RUN/ref:env:BROADCAST_EMAIL_SMTP_PASSWORD}"; expect 200 "back to the reference"
call "$ADMIN" POST /channels/email/test '{"to":"desk@observatory.example.org"}'; expect 200 "test message"
[[ $(json 'd["ok"]') == True && $(json 'd["detail"]') == *simulated* ]] || fail "simulated test"
pass "every channel is flagged simulated; a secret written is stored, never returned; a test message says it was simulated"

call "$ADMIN" GET /summary; expect 200 "summary"
[[ $(json 'd["contacts"] > 40 and len(d["daily"]) == 14') == True ]] || fail "summary"
pass "the overview counts contacts and the last 14 days"

echo "broadcast e2e: $PASSED passed"
