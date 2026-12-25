#!/usr/bin/env bash
# Alert routing as settings, end to end against the running demo (scripts/local/demo.sh up), through the console's proxy with
# sign-ins exchanged for the Settings app:
#   - an admin writes the routing document (channels naming their secrets, routes) as a new version; the dispatcher's
#     view follows within seconds;
#   - a secret is a name in the secret store: a path or a missing target is refused, and a test send names the
#     secret it could not read, never a path or a value;
#   - a viewer may neither read nor change the routing; a reviewer reads it but may not change it.
# The routing in place before the test is restored at the end.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/events/v1"
W=$(mktemp -d /tmp/kalrouting.XXXX)
PASSED=0 BEFORE="" WROTE=""

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 2000 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }
json() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d, "len": len, "any": any, "all": all}))' "$W/body" "$1"; }
call() { # call <token> <method> <path> [body] -> status in $CODE, body in $W/body
  local args=(-s -o "$W/body" -w '%{http_code}' -X "$2" -H "Authorization: Bearer $1")
  [[ -n ${4:-} ]] && args+=(-H 'Content-Type: application/json' --data "$4")
  CODE=$(curl "${args[@]}" "$API$3")
}
expect() { [[ $CODE == "$1" ]] || fail "$2: got $CODE, want $1"; }
session() {
  scripts/local/mfa-signin.py "$BASE/api/iam" -d "{\"email\":\"$1\",\"password\":\"$2\"}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "sign-in of $1"
}
signin() {
  local user
  user=$(session "$1" "$2")
  curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" -d '{"audience":"settings","ttl_seconds":900}' |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "token exchange of $1"
}
cleanup() {
  set +e
  if [[ -n $WROTE ]]; then
    call "$ADMIN" GET /alert-routing/settings/routing
    local cur
    cur=$(json 'd["version"]')
    if [[ -n $BEFORE ]]; then
      call "$ADMIN" POST /alert-routing/settings/routing/rollback "{\"to\":$BEFORE,\"version\":$cur}"
    else
      call "$ADMIN" PUT /alert-routing/settings/routing "{\"version\":$cur,\"doc\":null,\"note\":\"e2e cleanup\"}"
    fi
  fi
  rm -rf "$W"
}
trap cleanup EXIT

ADMIN=$(signin admin@kaldera.local dev-admin-password-123)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123)
REVIEWER=$(signin reviewer@kaldera.local dev-reviewer-password-123)
pass "admin, reviewer and viewer signed in for Settings"

call "$ADMIN" GET /alert-routing/settings; expect 200 "list"
BEFORE=$(json 'next((str(e["version"]) for e in d["scopes"] if e["scope"] == "routing"), "")')
VERSION=${BEFORE:-0}
call "$VIEWER" GET /alert-routing/settings; expect 403 "a viewer reads the routing"
call "$REVIEWER" GET /alert-routing/settings; expect 200 "a reviewer reads the routing"
pass "the routing is at version ${BEFORE:-none}; a viewer may not read it (403), a reviewer may"

DOC='{"language":"en","console_url":"https://console.example.org","channels":{"e2e-hook":{"kind":"webhook","secret":"e2e-hook-url"}},"routes":[{"name":"e2e-critical","severities":["critical"],"channels":["e2e-hook"]}]}'
call "$REVIEWER" PUT /alert-routing/settings/routing "{\"version\":$VERSION,\"doc\":$DOC,\"note\":\"e2e\"}"; expect 403 "a reviewer changes the routing"
call "$ADMIN" PUT /alert-routing/settings/routing "{\"version\":$VERSION,\"doc\":{\"channels\":{\"x\":{\"kind\":\"webhook\",\"secret\":\"../../etc/passwd\"}}},\"note\":\"e2e\"}"
expect 400 "a secret given as a path"
call "$ADMIN" PUT /alert-routing/settings/routing "{\"version\":$VERSION,\"doc\":{\"channels\":{\"x\":{\"kind\":\"webhook\",\"url\":\"https://hooks.example.org/s3cr3t\"}}},\"note\":\"e2e\"}"
expect 400 "a webhook URL in the document"
call "$ADMIN" PUT /alert-routing/settings/routing "{\"version\":$VERSION,\"doc\":$DOC,\"note\":\"e2e\"}"; expect 200 "the admin writes the routing"
WROTE=1
[[ $(json 'd["version"] > '"$VERSION"' and d["doc"]["routes"][0]["transitions"] == ["firing", "resolved"]') == True ]] || fail "the new version, normalised"
call "$ADMIN" PUT /alert-routing/settings/routing "{\"version\":$VERSION,\"doc\":$DOC}"; expect 409 "a stale version"
pass "only an admin changes the routing; a path for a secret or a URL in the document is refused (400), a stale version 409"

# The dispatcher's view is not the Settings app's to read (events.alerts.read): the admin's own session reads it.
OPS=$(session admin@kaldera.local dev-admin-password-123)
for _ in $(seq 1 15); do
  call "$OPS" GET /alert-routing
  [[ $CODE == 200 && $(json 'any(c["name"] == "e2e-hook" for c in d["channels"])') == True ]] && break
  sleep 1
done
[[ $(json 'next(c["target"] for c in d["channels"] if c["name"] == "e2e-hook")') == "(URL in secret e2e-hook-url)" ]] || fail "the dispatcher's view"
pass "the dispatcher follows the new routing within seconds; its view names the secret, not a URL"

call "$ADMIN" POST /alert-routing/test '{"channel":"e2e-hook"}'; expect 200 "test send"
[[ $(json 'd["ok"] == False and d["error"] == "secret e2e-hook-url cannot be read"') == True ]] || fail "a missing secret is reported by name only"
pass "a test send through a channel whose secret is missing reports the secret's name only"

echo "alert routing e2e: $PASSED passed"
