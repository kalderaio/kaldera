#!/usr/bin/env bash
# Assistant view blocks end to end, against the running demo (scripts/local/demo.sh up) with the assistant's provider
# on, through the console's proxy:
#   - a turn asked for a chart and a table streams block events with rows, each block carrying a hash and an open route;
#   - GET .../blocks/{b}/data re-runs the block under the person's token and matches the answer's hash;
#   - the CSV export has the view's headings and no deny-listed column;
#   - another person cannot read the block (404), and the text block has no data (404).
# The model decides whether it shows a view; when the turn holds none the script says so and fails.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/assistant"
W=$(mktemp -d /tmp/kalviews.XXXX)
trap 'rm -rf "$W"' EXIT
PASSED=0

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 2000 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }
signin() { # signin <email> <password> -> a token for the assistant app
  local user
  user=$(scripts/local/mfa-signin.py "$BASE/api/iam" -d "{\"email\":\"$1\",\"password\":\"$2\"}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') || fail "sign-in of $1"
  curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" -d '{"audience":"assistant","ttl_seconds":1800}' |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "token exchange for $1"
}
call() { # call <token> <method> <path> [json] -> status in $CODE, body in $W/body
  local args=(-s -o "$W/body" -w '%{http_code}' -X "$2" -H "Authorization: Bearer $1")
  [[ -n ${4:-} ]] && args+=(-H 'Content-Type: application/json' --data-binary "$4")
  CODE=$(curl "${args[@]}" "$API$3")
}
expect() { [[ $CODE == "$1" ]] || fail "$2: got $CODE, want $1"; }

admin=$(signin admin@kaldera.local dev-admin-password-123)
other=$(signin "${E2E_OTHER_EMAIL:-analyst@kaldera.local}" "${E2E_OTHER_PASSWORD:-dev-analyst-password-123}")

call "$admin" GET /v1/status
expect 200 "status"
mode=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["mode"])' "$W/body")
[[ $mode != off ]] || fail "the assistant's provider is off; turn it on in its settings first"
pass "assistant on ($mode)"

call "$admin" POST /v1/conversations '{"app":"rsam"}'
expect 201 "create conversation"
conv=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["id"])' "$W/body")
q='{"text":"Show a chart of RSAM at one station over the last 24 hours, and a table of catalogue events by type for the same window."}'
curl -sN -X POST -H "Authorization: Bearer $admin" -H 'Content-Type: application/json' --data-binary "$q" \
  --max-time 300 "$API/v1/conversations/$conv/turns" >"$W/stream" || fail "the turn's stream"
python3 - "$W/stream" "$W/blocks" <<'PY' || fail "block events"
import json, sys
blocks = []
for chunk in open(sys.argv[1]).read().split("\n\n"):
    data = [l[6:] for l in chunk.splitlines() if l.startswith("data: ")]
    if data and chunk.startswith("event: block"):
        e = json.loads(data[0])
        b, rows = e["block"], e.get("rows")
        if b["kind"] in ("table", "chart", "event_list", "map"):
            assert b["hash"] and rows is not None, b
            assert rows["data"] or rows.get("layers"), b["id"]
            blocks.append(b)
assert blocks, "the turn showed no view"
json.dump(blocks, open(sys.argv[2], "w"))
PY
pass "the turn streamed $(python3 -c 'import json,sys; print(len(json.load(open(sys.argv[1]))))' "$W/blocks") view block(s) with rows"

for row in $(python3 -c 'import json,sys; [print(b["id"] + "," + b["hash"] + "," + b["kind"]) for b in json.load(open(sys.argv[1]))]' "$W/blocks"); do
  IFS=, read -r id hash kind <<<"$row"
  call "$admin" GET "/v1/conversations/$conv/blocks/$id/data"
  expect 200 "data of $id"
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert d["hash"] == sys.argv[2] and d["changed_since"] is None, d["hash"]' "$W/body" "$hash" ||
    fail "$kind $id: the re-run differs from the answer right after it"
  pass "$kind $id re-runs to the answer's hash"
  call "$admin" GET "/v1/conversations/$conv/blocks/$id/export.csv"
  expect 200 "CSV of $id"
  python3 -c '
import csv, sys
rows = list(csv.reader(open(sys.argv[1])))
deny = ("token", "secret", "password", "phone", "email")
assert rows and not any(h.lower().endswith(deny) for h in rows[0]), rows[:1]' "$W/body" || fail "$kind $id CSV"
  pass "$kind $id exports CSV without deny-listed columns"
  call "$other" GET "/v1/conversations/$conv/blocks/$id/data"
  expect 404 "another person reading $id"
done
pass "another person cannot read the blocks"
call "$admin" GET "/v1/conversations/$conv/blocks/b1/data"
expect 404 "the text block's data"
call "$admin" DELETE "/v1/conversations/$conv"
expect 204 "delete conversation"

echo "e2e-assistant-views: $PASSED passed"
