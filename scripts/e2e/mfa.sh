#!/usr/bin/env bash
# Two-step sign-in end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy:
# a person given a high-impact role must set up an authenticator app before getting a session, and gets ten recovery
# codes once; the next sign-in asks for the code (a replay and wrong codes are refused, a recovery code works once);
# a person without a recent second factor is refused a critical change with 403 mfa_required and passes after a
# step-up; the last factor of someone who must have MFA cannot be removed; an administrator resets it (audited);
# too many wrong codes are throttled with 429. Passkeys need a browser and are covered by the unit tests.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
IAM="$BASE/api/iam"
W=$(mktemp -d /tmp/kalmfa.XXXX)
RUN=$RANDOM PASSED=0 ADMIN=""
A="e2e-mfa-a-$RUN@kaldera.local" B="e2e-mfa-b-$RUN@kaldera.local" PW="e2e-mfa-password-$RUN"

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 2000 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }
json() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d}))' "$W/body" "$1"; }

call() { # call <token> <method> <path> [json] -> status in $CODE, body in $W/body
  local tok=$1 method=$2 path=$3 body=${4:-}
  local args=(-s -o "$W/body" -w '%{http_code}' -X "$method")
  [[ -n $tok ]] && args+=(-H "Authorization: Bearer $tok")
  [[ -n $body ]] && args+=(-H 'Content-Type: application/json' --data-binary "$body")
  CODE=$(curl "${args[@]}" "$IAM$path")
}
expect() { [[ $CODE == "$1" ]] || fail "$2: got $CODE, want $1"; }
# totp <base32 secret> <step offset> -> the code an authenticator app shows
totp() {
  python3 -c '
import base64, hashlib, hmac, struct, sys, time
s = sys.argv[1]; key = base64.b32decode(s + "=" * (-len(s) % 8))
h = hmac.new(key, struct.pack(">Q", int(time.time()) // 30 + int(sys.argv[2])), hashlib.sha1).digest()
o = h[-1] & 15
print("%06d" % ((struct.unpack(">I", h[o:o + 4])[0] & 0x7FFFFFFF) % 1000000))' "$1" "$2"
}
login() { call "" POST /v1/auth/login "{\"email\":\"$1\",\"password\":\"$2\"}"; }

cleanup() {
  set +e
  [[ -n $ADMIN ]] && curl -s -o /dev/null -X DELETE -H "Authorization: Bearer $ADMIN" "$IAM/v1/bindings" \
    -d "{\"bindings\":[{\"resource\":\"//iam.openkaldera.org/platform\",\"role\":\"reviewer\",\"principal\":\"user:$A\"}]}"
  rm -rf "$W"
}
trap cleanup EXIT

[[ $(curl -s -o /dev/null -w '%{http_code}' "$IAM/readyz") == 200 ]] || fail "IAM is not ready behind the console"
ADMIN=$(scripts/local/mfa-signin.py "$IAM" admin@kaldera.local dev-admin-password-123 |
  python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') || fail "administrator sign-in"
for who in "$A" "$B"; do
  call "$ADMIN" POST /v1/users "{\"email\":\"$who\",\"display_name\":\"MFA e2e\"}"
  expect 201 "create $who"
  login "$who" "$(json 'd["password"]')"
  [[ $(json 'd.get("mfa")') == password ]] || fail "$who signed in with a temporary password"
  call "" POST /v1/auth/password "{\"ticket\":\"$(json 'd["ticket"]')\",\"password\":\"$PW\"}"
  expect 200 "$who sets their own password"
done
pass "the administrator signed in with a second factor and created two people"

# --- A person with a high-impact role must enrol first
call "$ADMIN" PUT /v1/bindings "{\"bindings\":[{\"resource\":\"//iam.openkaldera.org/platform\",\"role\":\"reviewer\",\"principal\":\"user:$A\"}]}"
[[ $CODE == 200 || $CODE == 204 ]] || fail "grant reviewer: $CODE"
login "$A" "$PW"
expect 200 "sign-in of A"
[[ $(json 'd.get("mfa")') == enrol && $(json '"token" in d') == False ]] || fail "A got a session without a second factor"
TICKET=$(json 'd["ticket"]')
pass "a reviewer's password gives an enrolment ticket, not a session"

call "" POST /v1/me/mfa/totp/options "{\"ticket\":\"$TICKET\"}"
expect 200 "totp options"
SECRET=$(json 'd["secret"]') CH=$(json 'd["challenge_id"]')
[[ $(json 'd["uri"].startswith("otpauth://totp/")') == True ]] || fail "otpauth uri"
call "" POST /v1/me/mfa/totp "{\"ticket\":\"$TICKET\",\"challenge_id\":\"$CH\",\"code\":\"000000\"}"
expect 401 "a wrong first code"
[[ $(json 'd["code"]') == mfa_invalid ]] || fail "wrong code's error code"
FIRST=$(totp "$SECRET" 0)
call "" POST /v1/me/mfa/totp "{\"ticket\":\"$TICKET\",\"challenge_id\":\"$CH\",\"code\":\"$FIRST\"}"
expect 201 "enrol the authenticator app"
[[ $(json 'len(d["recovery_codes"])') == 10 && $(json '"mfa" in d["grant"]["amr"]') == True ]] || fail "enrolment answer"
RECOVERY=$(json 'd["recovery_codes"][0]')
pass "the authenticator app is set up; ten recovery codes shown once; the session carries mfa"

# --- The second step
login "$A" "$PW"
[[ $(json 'd.get("mfa")') == verify ]] || fail "second sign-in did not ask for the code"
TICKET=$(json 'd["ticket"]')
call "" POST /v1/auth/mfa/verify "{\"ticket\":\"$TICKET\",\"method\":\"totp\",\"code\":\"$FIRST\"}"
expect 401 "a replayed code"
call "" POST /v1/auth/mfa/verify "{\"ticket\":\"$TICKET\",\"method\":\"recovery\",\"code\":\"$RECOVERY\"}"
expect 200 "a recovery code"
[[ $(json 'd["recovery_codes_remaining"]') == 9 ]] || fail "recovery codes remaining"
A_TOKEN=$(json 'd["token"]')
login "$A" "$PW"
TICKET=$(json 'd["ticket"]')
call "" POST /v1/auth/mfa/verify "{\"ticket\":\"$TICKET\",\"method\":\"recovery\",\"code\":\"$RECOVERY\"}"
expect 401 "a recovery code used twice"
pass "a replayed TOTP code and a reused recovery code are refused; a fresh recovery code signs in"

call "$A_TOKEN" DELETE /v1/me/mfa/totp
expect 409 "removing the last factor of a reviewer"
[[ $(json 'd["code"]') == mfa_last_factor ]] || fail "last factor's error code"
pass "the last factor of someone who must have MFA is kept"

# --- Step-up: B has no role, signs in with the password alone, and is asked for a recent factor
login "$B" "$PW"
[[ $(json '"token" in d') == True ]] || fail "B, with no high-impact role, should get a session"
B_TOKEN=$(json 'd["token"]')
GRANT="{\"bindings\":[{\"resource\":\"//iam.openkaldera.org/platform\",\"role\":\"viewer\",\"principal\":\"user:$A\"}]}"
call "$B_TOKEN" PUT /v1/bindings "$GRANT"
expect 403 "granting roles without a second factor"
[[ $(json 'd["code"]') == mfa_required ]] || fail "step-up error code"
curl -s -D "$W/headers" -o /dev/null -X PUT -H "Authorization: Bearer $B_TOKEN" "$IAM/v1/bindings" -d "$GRANT"
grep -qi 'insufficient_user_authentication' "$W/headers" || fail "WWW-Authenticate for the step-up"
call "$B_TOKEN" POST /v1/me/mfa/totp/options
SECRET_B=$(json 'd["secret"]') CH=$(json 'd["challenge_id"]')
call "$B_TOKEN" POST /v1/me/mfa/totp "{\"challenge_id\":\"$CH\",\"code\":\"$(totp "$SECRET_B" -1)\"}"
expect 201 "B enrols, phone 30 s slow"
call "$B_TOKEN" POST /v1/auth/mfa/verify "{\"method\":\"totp\",\"code\":\"$(totp "$SECRET_B" 0)\"}"
expect 200 "step-up"
B_STEPPED=$(json 'd["token"]')
[[ $(json '"otp" in d["amr"] and d["auth_time"] is not None') == True ]] || fail "stepped-up token claims"
call "$B_STEPPED" PUT /v1/bindings "$GRANT"
expect 403 "B may not grant roles on the platform even after step-up"
[[ $(json 'd.get("code")') != mfa_required ]] || fail "the step-up was not accepted"
pass "a password-only session is asked for a step-up (403 mfa_required, RFC 9470 header); after it, ordinary permissions decide"

# --- An administrator resets A's factors; it is audited
call "$B_STEPPED" DELETE "/v1/users/$A/mfa"
expect 403 "a non-administrator resets MFA"
call "$ADMIN" DELETE "/v1/users/$A/mfa"
expect 204 "reset A's MFA"
call "$ADMIN" GET "/v1/users"
[[ $(json "[u['mfa_enrolled'] for u in d['users'] if u['email'] == '$A'][0]") == False ]] || fail "A still listed with MFA"
call "$ADMIN" GET "/v1/audit?action=mfa.reset&limit=5"
[[ $(json "any('$A' in e['target'] for e in d['events'])") == True ]] || fail "the reset is not in the audit log"
login "$A" "$PW"
[[ $(json 'd.get("mfa")') == enrol ]] || fail "A should enrol again after the reset"
pass "the administrator's reset is audited, and A enrols again at the next sign-in"

# --- Throttling
for i in $(seq 10); do
  login "$B" "$PW"
  T=$(json 'd["ticket"]')
  call "" POST /v1/auth/mfa/verify "{\"ticket\":\"$T\",\"method\":\"totp\",\"code\":\"000000\"}"
  [[ $CODE == 429 ]] && break
done
login "$B" "$PW"
T=$(json 'd["ticket"]')
call "" POST /v1/auth/mfa/verify "{\"ticket\":\"$T\",\"method\":\"totp\",\"code\":\"$(totp "$SECRET_B" 1)\"}"
expect 429 "second factors after ten wrong codes"
pass "ten wrong codes throttle the person's second factor with 429"

echo "mfa e2e: $PASSED checks passed"
