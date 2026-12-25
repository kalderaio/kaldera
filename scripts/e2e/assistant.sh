#!/usr/bin/env bash
# The AI assistant end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy with
# real sign-ins and tokens exchanged for the Assistant app. With the provider off (the demo's default):
#   - status, and a turn refused while off; conversations: create, list, read, rename, delete, each the owner's own
#     (another person gets 404);
#   - only a token exchanged for the assistant opens its routes: a sign-in token and a delegated token are refused;
#   - a delegated token is refused on step-up routes even though the person signed in with a second factor;
#   - usage only for owners; settings read and written by an owner only, with the version edited;
#   - the block data and CSV routes: the owner's own blocks only, and never with a delegated or sign-in token.
# With E2E_ASSISTANT_TURN=1 and a provider set in the assistant's settings (a real model: it costs tokens), one turn
# answers with citations and calls read tools only.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/assistant/v1"
IAM=${IAM_URL:-http://localhost:8091}
SERVICE_TOKEN_FILE=${E2E_ASSISTANT_TOKEN_FILE:-.state/demo/assistant.token}
W=$(mktemp -d /tmp/kalassistant.XXXX)
CONVERSATIONS=()
PASSED=0

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 2000 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }
json() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d}))' "$W/body" "$1"; }

call() { # call <token> <method> <path> [body] [header] -> status in $CODE, body in $W/body
  local tok=$1 method=$2 path=$3 body=${4:-} url
  url=$API$path
  [[ $path == /api/* ]] && url=$BASE$path
  local args=(-s -o "$W/body" -w '%{http_code}' -X "$method" -H "Authorization: Bearer $tok")
  [[ -n $body ]] && args+=(-H 'Content-Type: application/json' --data "$body")
  [[ -n ${5:-} ]] && args+=(-H "$5")
  CODE=$(curl "${args[@]}" "$url")
}
expect() { [[ $CODE == "$1" ]] || fail "$2: got $CODE, want $1"; }

session() { # session <email> <password> -> the sign-in token, with a fresh second factor
  scripts/local/mfa-signin.py "$BASE/api/iam" -d "{\"email\":\"$1\",\"password\":\"$2\"}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "sign-in of $1"
}
exchange() { # exchange <session token> <app>
  curl -sf -X POST -H "Authorization: Bearer $1" "$BASE/api/iam/v1/tokens:exchange" -d "{\"audience\":\"$2\",\"ttl_seconds\":900}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "token exchange for $2"
}
delegate() { # delegate <assistant token> -> a delegated token, as the assistant gets one for a turn
  curl -sf -X POST -H "Authorization: Bearer $(cat "$SERVICE_TOKEN_FILE")" "$IAM/v1/tokens:delegate" \
    -d "{\"subject_token\":\"$1\",\"ttl_seconds\":120}" | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' ||
    fail "IAM did not delegate for the assistant (is service:assistant granted iam.tokens.delegate on app:assistant?)"
}

cleanup() {
  set +e
  for id in ${CONVERSATIONS[@]+"${CONVERSATIONS[@]}"}; do call "$ANALYST" DELETE "/conversations/$id"; done
  rm -rf "$W"
}
trap cleanup EXIT

[[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/assistant/readyz") == 200 ]] || fail "the assistant is not ready behind the console"
pass "the assistant is ready behind the console's proxy"
[[ -s $SERVICE_TOKEN_FILE ]] || fail "no assistant service token at $SERVICE_TOKEN_FILE (demo.sh issues it)"

ADMIN_S=$(session admin@kaldera.local dev-admin-password-123)
ANALYST_S=$(session analyst@kaldera.local dev-analyst-password-123)
ADMIN=$(exchange "$ADMIN_S" assistant)
ANALYST=$(exchange "$ANALYST_S" assistant)
ADMIN_D=$(delegate "$ADMIN")
ANALYST_D=$(delegate "$ANALYST")
pass "IAM delegates for the assistant's service token"

# --- Status
call "$ANALYST" GET /status; expect 200 "status"
MODE=$(json 'd["mode"]')
[[ $(json '"input_tokens" in d["allowance"]') == True ]] || fail "status has no allowance"
pass "status: mode $MODE, with the person's allowance"

# --- Conversations, each the owner's own
call "$ANALYST" POST /conversations '{"app":"picker"}'; expect 201 "analyst starts a conversation"
CONV=$(json 'd["id"]'); CONVERSATIONS+=("$CONV")
call "$ANALYST" PATCH "/conversations/$CONV" '{"title":"e2e assistant"}'; expect 200 "rename"
call "$ANALYST" GET /conversations; expect 200 "list"
[[ $(json "[c['title'] for c in d['conversations'] if c['id']=='$CONV']") == "['e2e assistant']" ]] || fail "the renamed conversation is not listed"
call "$ANALYST" GET "/conversations/$CONV"; expect 200 "read"
[[ $(json 'd["turns"]') == "[]" ]] || fail "a new conversation has turns"
pass "conversations: create, rename, list, read"
call "$ADMIN" GET "/conversations/$CONV"; expect 404 "another person reads the conversation"
call "$ADMIN" PATCH "/conversations/$CONV" '{"title":"x"}'; expect 404 "another person renames it"
call "$ADMIN" DELETE "/conversations/$CONV"; expect 404 "another person deletes it"
call "$ADMIN" GET /conversations; expect 200 "the owner lists theirs"
[[ $(json "[c for c in d['conversations'] if c['id']=='$CONV']") == "[]" ]] || fail "another person's conversation is listed to the owner"
pass "another person, even an owner, gets 404 for a conversation that is not theirs"
if [[ $MODE == off ]]; then
  call "$ANALYST" POST "/conversations/$CONV/turns" '{"text":"hello"}'; expect 503 "a turn while off"
  [[ $(json 'd.get("code")') == assistant_off ]] || fail "a turn while off is not assistant_off"
  pass "a turn is refused while the assistant is off; conversations stay readable"
fi
call "$ANALYST" POST /conversations '{"app":"picker"}'; expect 201 "a second conversation"
GONE=$(json 'd["id"]')
call "$ANALYST" DELETE "/conversations/$GONE"; expect 204 "delete"
call "$ANALYST" GET "/conversations/$GONE"; expect 404 "a deleted conversation"
pass "delete"

# --- Only the person, through the assistant app
call "$ANALYST_S" GET /status; expect 403 "a sign-in token not exchanged for the assistant"
call "$ANALYST_D" GET /status; expect 403 "a delegated token on the assistant's own routes"
[[ $(json 'd.get("code")') == assistant_token_required ]] || fail "a delegated token is refused for another reason"
call "$ANALYST_D" GET "/conversations/$CONV"; expect 403 "a delegated token reads a conversation"
call "$ANALYST_D" POST /conversations '{}'; expect 403 "a delegated token starts a conversation"
call "$ADMIN_D" GET /usage; expect 403 "a delegated token reads usage"
call "$ADMIN_D" GET /settings/default; expect 403 "a delegated token reads settings"
pass "sign-in and delegated tokens are refused on every assistant route tried"

# --- Step-up: a delegated token never carries the person's second factor
call "$ADMIN_D" POST /api/events/v1/assessments/a-e2e-none/publish '{}' 'If-Match: "1"'; expect 403 "a delegated token publishes an assessment"
[[ $(json 'd.get("code")') == mfa_required ]] || fail "publish refused the delegated token, but not for step-up"
call "$ADMIN_S" POST /api/events/v1/assessments/a-e2e-none/publish '{}' 'If-Match: "1"'
[[ $CODE != 403 ]] || fail "the person's own token, with a fresh second factor, was refused too: the check proves nothing"
pass "publishing an assessment: step-up refuses the delegated token ($CODE for the person's own)"
call "$ADMIN_D" POST /api/aviation/v1/notices/n-e2e-none/send; expect 403 "a delegated token sends a VONA"
call "$ADMIN_D" POST /api/broadcast/v1/broadcasts/b-e2e-none/send; expect 403 "a delegated token sends a broadcast"
pass "sending a VONA or a broadcast is refused to a delegated token"

# --- Usage: owners only
call "$ADMIN" GET /usage; expect 200 "the owner reads usage"
call "$ANALYST" GET /usage; expect 403 "an analyst reads usage"
pass "usage is for owners only"

# --- Settings: an owner reads and writes them, with the version edited
call "$ADMIN" GET /settings/default; expect 200 "the owner reads the settings"
VERSION=$(json 'd["version"]')
DOC=$(python3 -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1]))["doc"]))' "$W/body")
[[ $(json 'd["doc"]["provider"]["kind"]') == "$MODE" || $MODE != off ]] || fail "status says off, the settings say otherwise"
BODY=$(python3 -c 'import json,sys; print(json.dumps({"version": int(sys.argv[1]), "doc": json.loads(sys.argv[2]), "note": "e2e: unchanged"}))' "$VERSION" "$DOC")
call "$ANALYST" PUT /settings/default "$BODY"; expect 403 "an analyst writes the settings"
call "$ADMIN" PUT /settings/default "$(python3 -c 'import json,sys; b=json.loads(sys.argv[1]); b["version"]-=1; print(json.dumps(b))' "$BODY")"
[[ $CODE == 409 ]] || fail "a write over a stale version: got $CODE, want 409"
call "$ADMIN" PUT /settings/default "$(python3 -c 'import json,sys; b=json.loads(sys.argv[1]); b["doc"]["provider"]={"kind":"bogus"}; print(json.dumps(b))' "$BODY")"
expect 400 "an invalid provider"
call "$ADMIN" PUT /settings/default "$BODY"; expect 200 "the owner writes the settings unchanged"
pass "settings: owners write them, over the version they read, and invalid ones are refused (no step-up route here)"

# --- Block data and CSV: the owner's own blocks, the person's own token
for r in data export.csv; do
  call "$ANALYST" GET "/conversations/$CONV/blocks/b1/$r"; expect 404 "$r of a block that does not exist"
  call "$ADMIN" GET "/conversations/$CONV/blocks/b1/$r"; expect 404 "$r of another person's conversation"
  call "$ANALYST_S" GET "/conversations/$CONV/blocks/b1/$r"; expect 403 "$r with a sign-in token"
  call "$ANALYST_D" GET "/conversations/$CONV/blocks/b1/$r"; expect 403 "$r with a delegated token"
done
pass "block data and CSV export: 404 for others' blocks, 403 for tokens not exchanged for the assistant"

# --- One real turn
if [[ ${E2E_ASSISTANT_TURN:-} == 1 ]]; then
  [[ $MODE != off ]] || fail "E2E_ASSISTANT_TURN=1, but the assistant is off: set a provider in its settings"
  call "$ANALYST" GET /tools; expect 200 "the analyst's tools"
  json '"\n".join(t["name"] for t in d["tools"] if t["stage"] in ("read", "view"))' >"$W/readable"
  Q="How many events are in the main catalogue over the last 7 days? Use the tools, and cite where the number comes from."
  curl -s -N -X POST -H "Authorization: Bearer $ANALYST" -H 'Content-Type: application/json' "$API/conversations/$CONV/turns" \
    --data "$(python3 -c 'import json,sys; print(json.dumps({"text": sys.argv[1], "context": {"app": "picker", "route": "/picker"}}))' "$Q")" >"$W/stream" ||
    fail "the turn"
  python3 - "$W/stream" "$W/readable" <<'PY' || fail "the turn"
import json, sys
evs = [json.loads(l[6:]) for l in open(sys.argv[1]) if l.startswith("data: ")]
readable = set(open(sys.argv[2]).read().split())
fin = [e for e in evs if e["type"] == "turn.finished"]
assert fin, "no turn.finished: %s" % [e["type"] for e in evs]
assert fin[-1]["stop"] == "end_turn", "the turn stopped with %s" % fin[-1]["stop"]
called = [e["tool"] for e in evs if e["type"] == "tool.started"]
assert called, "the turn called no tool"
others = [t for t in called if t not in readable]
assert not others, "the turn called tools that are not read tools: %s" % others
assert fin[-1]["citations"], "the answer cites nothing"
assert not [e for e in evs if e["type"] == "block" and e["block"].get("kind") == "draft"], "a read question proposed a draft"
print("PASS: one turn: %d tool calls, all reads; %d citations" % (len(called), len(fin[-1]["citations"])))
PY
  PASSED=$((PASSED + 1))
  call "$ANALYST" GET "/conversations/$CONV"; expect 200 "the turn is stored"
  [[ $(json 'd["turns"][-1]["status"]') == finished && $(json 'all(t["ok"] for t in d["turns"][-1]["tools"])') == True ]] ||
    fail "the stored turn did not finish, or a tool failed"
  call "$ADMIN" GET /usage; expect 200 "usage after the turn"
  [[ $(json 'd["total"]["turns"]') -ge 1 ]] || fail "the turn's usage was not recorded"
  pass "the turn is stored and its usage counted"
else
  echo "SKIP: one real turn (E2E_ASSISTANT_TURN=1 with a provider set; it costs tokens)"
fi

echo "assistant: $PASSED checks passed"
