#!/usr/bin/env bash
# The picker's classification evidence end to end, against the running demo (scripts/local/demo.sh up):
#   - classifier POST /v1/measure with a delegated token for the assistant: measures, band energies and a suggestion
#     for a recent event's window, written nowhere (the event's version is unchanged); a bad body is 400, an unknown
#     volcano 404, a missing token 401;
#   - events GET /v1/events?ids=: only those events, at any time, at most 50;
#   - the assistant offers classification_evidence and show_classification to an analyst.
# Screenshots for the verifier (scripts/e2e/capture.sh): /picker?event=<id>&type=<code> (the preselected type and its
# notice), /picker?volcano=<id>&start=…&end=…&spec=1, and a conversation with a classification card.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
IAM=${IAM_URL:-http://localhost:8091}
CLASSIFIER=${CLASSIFIER_URL:-http://localhost:8106}
EVENTS="$BASE/api/events/v1"
SERVICE_TOKEN_FILE=${E2E_ASSISTANT_TOKEN_FILE:-.state/demo/assistant.token}
W=$(mktemp -d /tmp/kalclassify.XXXX)
trap 'rm -rf "$W"' EXIT

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 2000 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; }
json() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d}))' "$W/body" "$1"; }
call() { # call <token> <method> <url> [body] -> status in $CODE, body in $W/body
  local args=(-s -o "$W/body" -w '%{http_code}' -X "$2")
  [[ -n $1 ]] && args+=(-H "Authorization: Bearer $1")
  [[ -n ${4:-} ]] && args+=(-H 'Content-Type: application/json' --data "$4")
  CODE=$(curl "${args[@]}" "$3")
}
expect() { [[ $CODE == "$1" ]] || fail "$2: got $CODE, want $1"; }
session() {
  scripts/local/mfa-signin.py "$BASE/api/iam" -d "{\"email\":\"$1\",\"password\":\"$2\"}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "sign-in of $1"
}
exchange() {
  curl -sf -X POST -H "Authorization: Bearer $1" "$BASE/api/iam/v1/tokens:exchange" -d "{\"audience\":\"$2\",\"ttl_seconds\":900}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "token exchange for $2"
}
delegate() {
  curl -sf -X POST -H "Authorization: Bearer $(cat "$SERVICE_TOKEN_FILE")" "$IAM/v1/tokens:delegate" \
    -d "{\"subject_token\":\"$1\",\"ttl_seconds\":120}" | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' ||
    fail "IAM did not delegate for the assistant"
}

[[ -s $SERVICE_TOKEN_FILE ]] || fail "no assistant service token at $SERVICE_TOKEN_FILE (demo.sh issues it)"
ANALYST_S=$(session analyst@kaldera.local dev-analyst-password-123)
ANALYST=$(exchange "$ANALYST_S" assistant)
ANALYST_D=$(delegate "$ANALYST")

# --- Events: the ids filter
call "$ANALYST_S" GET "$EVENTS/events?limit=3"
expect 200 "recent events"
VOLCANO=$(json 'd["events"][0]["volcano"]')
EVENT=$(json 'd["events"][0]["id"]')
TIME=$(json 'd["events"][0]["time"]')
VERSION=$(json 'd["events"][0]["version"]')
IDS=$(json '",".join(e["id"] for e in d["events"][:2])')
call "$ANALYST_S" GET "$EVENTS/events?volcano=$VOLCANO&ids=$IDS"
expect 200 "events by ids"
[[ $(json 'sorted(e["id"] for e in d["events"])') == $(python3 -c 'import sys; print(sorted(sys.argv[1].split(",")))' "$IDS") ]] || fail "ids returned other events"
pass "events ?ids= gives only those events"
call "$ANALYST_S" GET "$EVENTS/events?volcano=$VOLCANO&ids=not-an-id"
expect 400 "a malformed id"
MANY=$(python3 -c 'print(",".join(["0b9e3c2a-6f39-4c51-9a55-2d2f6a0e9a10"]*51))')
call "$ANALYST_S" GET "$EVENTS/events?volcano=$VOLCANO&ids=$MANY"
expect 400 "more than 50 ids"
pass "events ?ids= refuses malformed ids and more than 50"

# --- Classifier: measures of a window, written nowhere
END=$(python3 -c 'import sys,datetime as d; t=d.datetime.fromisoformat(sys.argv[1].replace("Z","+00:00")); print((t+d.timedelta(seconds=30)).isoformat().replace("+00:00","Z"))' "$TIME")
call "" POST "$CLASSIFIER/v1/measure" "{\"volcano\":\"$VOLCANO\",\"start\":\"$TIME\",\"end\":\"$END\"}"
expect 401 "measure without a token"
call "$ANALYST_D" POST "$CLASSIFIER/v1/measure" "{\"volcano\":\"$VOLCANO\",\"start\":\"$TIME\",\"end\":\"$END\",\"colour\":1}"
expect 400 "an unknown field"
call "$ANALYST_D" POST "$CLASSIFIER/v1/measure" "{\"volcano\":\"no-such-volcano\",\"start\":\"$TIME\",\"end\":\"$END\"}"
expect 404 "an unknown volcano"
call "$ANALYST_D" POST "$CLASSIFIER/v1/measure" "{\"volcano\":\"$VOLCANO\",\"start\":\"$TIME\",\"end\":\"$END\"}"
if [[ $CODE == 422 ]]; then
  pass "measure: no channel has data in the demo window (422)"
else
  expect 200 "measure with a delegated token"
  [[ $(json 'len(d["stations"]) > 0 and "features" in d and isinstance(d["bands"], list)') == True ]] || fail "measures without stations"
  [[ $(json 'all(len(s.get("envelope", {}).get("max", [])) <= 200 for s in d["stations"])') == True ]] || fail "an envelope over 200 buckets"
  pass "measure gives features, band energies and envelopes for $(json 'len(d["stations"])') channels"
fi
call "$ANALYST_S" GET "$EVENTS/events/$EVENT"
expect 200 "the event again"
[[ $(json 'd["version"]') == "$VERSION" ]] || fail "measuring changed the event"
pass "measuring wrote nothing"

# --- The assistant offers the classification tools
call "$ANALYST" GET "$BASE/api/assistant/v1/tools"
expect 200 "the assistant's tools"
[[ $(json '{t["name"] for t in d["tools"]} >= {"classification_evidence", "show_classification", "classifier_measure"}') == True ]] ||
  fail "classification tools not offered"
pass "the assistant offers classification_evidence, classifier_measure and show_classification"
echo "all classification checks passed"
