#!/usr/bin/env bash
# Assistant drafts end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy with
# real sign-ins and tokens exchanged for the Assistant app, as the console makes them:
#   - the routes: a draft is the caller's own; saving needs assistant.drafts.create; a token not exchanged for the
#     assistant is refused;
#   - the catalogue: propose_draft is offered with the kinds the person may create, and the assistant has no tool
#     that submits, sends or publishes;
#   - with E2E_ASSISTANT_TURN=1 and a provider set in the assistant's settings (a real model: it costs tokens), a turn
#     asked for a VONA draft proposes one; saving it creates a notice in Aviation that stays a draft, and a second
#     save is refused. The notice is deleted at the end.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/assistant/v1"
W=$(mktemp -d /tmp/kaldrafts.XXXX)
NOTICES=() CONVERSATIONS=()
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

session() { # session <email> <password> -> the sign-in token
  scripts/local/mfa-signin.py "$BASE/api/iam" -d "{\"email\":\"$1\",\"password\":\"$2\"}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "sign-in of $1"
}
exchange() { # exchange <session token> <app>
  curl -sf -X POST -H "Authorization: Bearer $1" "$BASE/api/iam/v1/tokens:exchange" -d "{\"audience\":\"$2\",\"ttl_seconds\":900}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "token exchange for $2"
}

cleanup() {
  set +e
  for id in ${NOTICES[@]+"${NOTICES[@]}"}; do call "$AV_ADMIN" DELETE "/api/aviation/v1/notices/$id"; done
  for id in ${CONVERSATIONS[@]+"${CONVERSATIONS[@]}"}; do call "$ANALYST" DELETE "/conversations/$id"; done
  rm -rf "$W"
}
trap cleanup EXIT

[[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/assistant/readyz") == 200 ]] || fail "the assistant is not ready behind the console"
pass "the assistant is ready behind the console's proxy"

ADMIN_S=$(session admin@kaldera.local dev-admin-password-123)
ANALYST_S=$(session analyst@kaldera.local dev-analyst-password-123)
VIEWER_S=$(session viewer@kaldera.local dev-viewer-password-123)
ADMIN=$(exchange "$ADMIN_S" assistant)
ANALYST=$(exchange "$ANALYST_S" assistant)
AV_ADMIN=$(exchange "$ADMIN_S" aviation)

# --- Routes
call "$ANALYST_S" GET /drafts/d-none; expect 403 "a sign-in token not exchanged for the assistant"
call "$ANALYST" GET /drafts/d-none; expect 404 "an unknown draft"
call "$ANALYST" POST /conversations '{"title":"e2e drafts"}'; expect 201 "analyst starts a conversation"
CONV=$(json 'd["id"]'); CONVERSATIONS+=("$CONV")
call "$ANALYST" POST "/conversations/$CONV/drafts/d-none/save"; expect 404 "saving an unknown draft"
if VIEWER=$(curl -sf -X POST -H "Authorization: Bearer $VIEWER_S" "$BASE/api/iam/v1/tokens:exchange" -d '{"audience":"assistant","ttl_seconds":900}' |
  python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' 2>/dev/null); then
  call "$VIEWER" POST "/conversations/$CONV/drafts/d-none/save"; [[ $CODE == 403 || $CODE == 404 ]] || fail "viewer saves a draft: $CODE"
  pass "a viewer cannot save drafts"
else
  pass "a viewer may not open the assistant at all"
fi

# --- Catalogue
call "$ANALYST" GET /tools; expect 200 "analyst lists tools"
[[ $(json '[t["stage"] for t in d["tools"] if t["name"]=="propose_draft"]') == "['draft']" ]] || fail "propose_draft is not offered"
[[ $(json '"- vona:" in [t for t in d["tools"] if t["name"]=="propose_draft"][0]["description"]') == True ]] || fail "an analyst may not draft a VONA"
[[ $(json '[t["name"] for t in d["tools"] if any(v in t["name"] for v in ("send","submit","publish","approve","sign"))]') == "[]" ]] ||
  fail "the assistant offers a tool that acts: $(json '[t["name"] for t in d["tools"]]')"
[[ $(json '[t["name"] for t in d["tools"] if t["stage"] not in ("read","view","draft")]') == "[]" ]] || fail "a tool of another stage"
pass "propose_draft is the only drafting tool, and nothing submits, sends or publishes"

# --- A turn proposes, a person saves
if [[ ${E2E_ASSISTANT_TURN:-} == 1 ]]; then
  VOLCANO=$(curl -sf -H "Authorization: Bearer $AV_ADMIN" "$BASE/api/aviation/v1/volcanoes" | python3 -c 'import json,sys; v=json.load(sys.stdin); v=v.get("volcanoes",v); print(v[0]["id"])') ||
    fail "no volcano in aviation"
  Q="Draft a VONA test notice (status indicator TEST) for volcano id $VOLCANO with colour code yellow and remarks 'end-to-end test'. Use propose_draft; do nothing else."
  curl -s -N -X POST -H "Authorization: Bearer $ANALYST" -H 'Content-Type: application/json' "$API/conversations/$CONV/turns" \
    --data "$(python3 -c 'import json,sys; print(json.dumps({"text": sys.argv[1]}))' "$Q")" >"$W/stream" || fail "the turn"
  DRAFT=$(python3 -c '
import json,sys
for line in open(sys.argv[1]):
    if line.startswith("data: "):
        d=json.loads(line[6:])
        if d.get("type")=="block" and d["block"]["kind"]=="draft": print(d["block"]["draft"]); break' "$W/stream")
  [[ -n $DRAFT ]] || fail "the turn proposed no draft: $(grep -o '"type":"[a-z.]*"' "$W/stream" | sort | uniq -c | tr '\n' ' ')"
  pass "the turn proposed a draft and saved nothing"
  call "$ANALYST" GET "/drafts/$DRAFT"; expect 200 "the draft reads back"
  [[ $(json 'd["saved_as"]') == None && $(json 'd["open"]') == "/aviation/compose?assistantDraft=$DRAFT" ]] || fail "the draft is not unsaved, or opens elsewhere"
  call "$ANALYST" POST "/conversations/$CONV/drafts/$DRAFT/save"; expect 200 "the analyst saves the draft"
  NOTICE=$(json 'd["saved_as"]'); NOTICES+=("$NOTICE")
  call "$AV_ADMIN" GET "/api/aviation/v1/notices/$NOTICE"; expect 200 "the notice is in Aviation"
  [[ $(json 'd["status"]') == draft ]] || fail "the saved notice is $(json 'd["status"]'), not a draft"
  pass "the saved VONA stays a draft in Aviation"
  call "$ANALYST" POST "/conversations/$CONV/drafts/$DRAFT/save"; expect 409 "a second save"
  pass "a draft is saved once"
else
  echo "SKIP: a turn that proposes and saves a draft (E2E_ASSISTANT_TURN=1 with a provider set; it costs tokens)"
fi

echo "assistant drafts: $PASSED checks passed"
