#!/usr/bin/env bash
# Identity smoke test. Starts IAM and the data API against the local PostgreSQL and OpenFGA, then checks:
#   - sign-in by email: right password accepted, wrong password and unknown address refused (same answer)
#   - admin creates users with their first bindings and issues service tokens; a non-admin cannot
#   - a viewer of ST01 reads ST01 and is refused ST02; a group's grant reaches its members at once
#   - bindings are validated, so a role the resource does not have is refused instead of granting nothing
#   - "Who has access", "Can X do Y on Z?" and the caller's own permissions answer from the bindings
#   - addresses are validated and case-insensitive
#   - an app token is narrowed to the person's app access and to what the app declared
#   - every administrative action is in the audit trail
# Requires: make stack-up (PostgreSQL, Kafka, ClickHouse, OpenFGA) and the signing key pair it generates.
set -uo pipefail
cd "$(dirname "$0")/../.."
ROOT=$(pwd)
STATE="$ROOT/.state/iam-smoke"
mkdir -p "$STATE"
rm -f "$STATE"/*.pid "$STATE"/body

IAM=http://localhost:8091
DATAAPI=http://localhost:8085
DSN="postgres://iam:iam-dev@localhost:15432/iam?sslmode=disable"
PRIV="$ROOT/deploy/local/config/iam-signing-ed25519.key"
PUB="$ROOT/deploy/local/config/iam-signing-public.json"
ADMIN_EMAIL="admin@kaldera.local"
ADMIN_PW="dev-admin-password-123"
# A new person and group each run: their grants live in OpenFGA, which this test does not reset.
RUN=$(date +%s)
ALICE_EMAIL="alice-$RUN@kaldera.local"
ALICE_PW="alice-long-password-42"
GROUP="smoke-$RUN"
STATION() { echo "//registry.openkaldera.org/volcanoes/volcano1/stations/$1"; }
PASS=0
FAILS=0
pass() { PASS=$((PASS + 1)); echo "PASS  $*"; }
fail() { FAILS=$((FAILS + 1)); echo "FAIL  $*"; }
check() { if [[ "$1" == "1" ]]; then pass "$2"; else fail "$2"; fi; }

(cd platform && for n in iam registry dataapi projector; do go build -o "$ROOT/bin/$n" "./cmd/$n" || exit 1; done) || { echo "build failed"; exit 1; }
scripts/local/stack-up.sh authz >/dev/null || { echo "authorization store not ready; run make stack-up"; exit 1; }
export AUTHZ_URL=http://localhost:18060

# A fresh database each run, so the bootstrap administrator is recreated and the audit trail starts clean.
docker compose -f deploy/local/docker-compose.yml exec -T postgres psql -U iam -d iam -q \
  -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" >/dev/null 2>&1 || { echo "postgres not reachable; run make stack-up"; exit 1; }

stop() { for n in iam registry dataapi projector; do pkill -F "$STATE/$n.pid" 2>/dev/null || true; done; }
trap stop EXIT
# Stop anything left from an earlier run of these binaries.
for n in iam registry dataapi projector; do pkill -f "$ROOT/bin/$n" 2>/dev/null || true; done
sleep 1

# A fresh MFA key and no remembered authenticators, with the fresh database.
rm -rf "$STATE/mfa" && (umask 077 && openssl rand -hex 32 >"$STATE/mfa.key")
env IAM_ADDR=:8091 IAM_DATABASE_URL="$DSN" IAM_SIGNING_PRIVATE_KEY_FILE="$PRIV" SIGNING_PUBLIC_KEYS_FILE="$PUB" \
  IAM_BOOTSTRAP_EMAIL="$ADMIN_EMAIL" IAM_BOOTSTRAP_PASSWORD="$ADMIN_PW" IAM_MFA_KEY_FILE="$STATE/mfa.key" \
  "$ROOT/bin/iam" >"$STATE/iam.log" 2>&1 &
echo $! >"$STATE/iam.pid"
# The data API reads the stations from the registry, seeded from deploy/local/config/network.json.
rm -rf "$STATE/registry"
env REGISTRY_ADDR=:8082 REGISTRY_DATA_DIR="$STATE/registry" TOKENS_FILE=deploy/local/config/tokens.json SIGNING_PUBLIC_KEYS_FILE="$PUB" \
  "$ROOT/bin/registry" >"$STATE/registry.log" 2>&1 &
echo $! >"$STATE/registry.pid"
for _ in $(seq 1 100); do curl -sf -o /dev/null http://localhost:8082/readyz && break; sleep 0.2; done
env DATAAPI_ADDR=:8085 TOKENS_FILE=deploy/local/config/tokens.json \
  STATIONS_REGISTRY_URL=http://localhost:8082 STATIONS_REGISTRY_TOKEN=dev-svc-stations-reader-000000014 \
  SIGNING_PUBLIC_KEYS_FILE="$PUB" CLICKHOUSE_URL=http://localhost:18123 CLICKHOUSE_USER=kaldera CLICKHOUSE_PASSWORD=kaldera-dev \
  "$ROOT/bin/dataapi" >"$STATE/dataapi.log" 2>&1 &
echo $! >"$STATE/dataapi.pid"
# The projector creates the observations table the data API reads.
env PROJECTOR_ADDR=:8086 KAFKA_BROKERS=localhost:9092 CLICKHOUSE_URL=http://localhost:18123 CLICKHOUSE_USER=kaldera \
  CLICKHOUSE_PASSWORD=kaldera-dev "$ROOT/bin/projector" >"$STATE/projector.log" 2>&1 &
echo $! >"$STATE/projector.pid"

for _ in $(seq 1 100); do
  curl -sf -o /dev/null "$IAM/healthz" && curl -sf -o /dev/null "$DATAAPI/healthz" && curl -sf -o /dev/null http://localhost:8086/readyz && break
  sleep 0.2
done

# call METHOD URL TOKEN [JSON] -> status code in $code, body in $STATE/body
call() {
  local method=$1 url=$2 token=$3 data=${4:-}
  local args=(-s -o "$STATE/body" -w '%{http_code}' -X "$method")
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(-H 'Content-Type: application/json' --data "$data")
  code=$(curl "${args[@]}" "$url")
}
field() { python3 -c "import json,sys; print(json.load(open('$STATE/body')).get('$1',''))" 2>/dev/null; }
body() { python3 -c "import json,sys; d=json.load(open('$STATE/body')); print($1)" 2>/dev/null; }
login() { printf '{"email":"%s","password":"%s"}' "$1" "$2"; }
q() { python3 -c "import sys,urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=''))" "$1"; }

echo "== sign-in"
call POST "$IAM/v1/auth/login" "" "$(login $ADMIN_EMAIL $ADMIN_PW)"
check "$([[ $code == 200 && $(field mfa) == enrol && -z $(field token) ]] && echo 1)" \
  "admin's right password asks for a second factor to be set up before any token (HTTP $code)"
ADMIN=$(MFA_STATE_DIR="$STATE/mfa" scripts/local/mfa-signin.py "$IAM" "$ADMIN_EMAIL" "$ADMIN_PW" |
  python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' 2>/dev/null)
check "$([[ -n $ADMIN ]] && echo 1)" "admin sets up an authenticator app and signs in with it"

call POST "$IAM/v1/auth/login" "" "$(login $ADMIN_EMAIL wrong-password-here)"
wrong_code=$code; wrong_body=$(cat "$STATE/body")
call POST "$IAM/v1/auth/login" "" "$(login nobody@kaldera.local wrong-password-here)"
unknown_code=$code; unknown_body=$(cat "$STATE/body")
check "$([[ $wrong_code == 401 && $unknown_code == 401 && "$wrong_body" == "$unknown_body" ]] && echo 1)" \
  "wrong password and unknown address get the same answer (HTTP $wrong_code / $unknown_code)"

call POST "$IAM/v1/auth/login" "" "$(login ADMIN@Kaldera.Local $ADMIN_PW)"
check "$([[ $code == 200 ]] && echo 1)" "email is case-insensitive at sign-in (HTTP $code)"

call POST "$IAM/v1/auth/login" "" "$(login not-an-email $ADMIN_PW)"
check "$([[ $code == 401 ]] && echo 1)" "a malformed address is refused like a wrong password (HTTP $code)"

call GET "$IAM/v1/me" "$ADMIN"
check "$([[ $code == 200 && $(field principal) == "user:$ADMIN_EMAIL" && $(body "d['apps']") == "['*']" ]] && echo 1)" \
  "/v1/me names the admin's principal and every app ($(field principal), $(body "d.get('apps')"))"

echo "== signing keys"
KID=$(python3 -c 'import sys; p=sys.argv[1].split("."); print(p[2] if len(p) == 4 and p[1] == "v1" else "")' "$ADMIN")
call GET "$IAM/v1/keys" ""
check "$([[ $code == 200 && -n $KID ]] && body "[k['kid'] for k in d['keys'] if k['kty'] == 'OKP' and k['crv'] == 'Ed25519']" | grep -q "'$KID'" && echo 1)" \
  "IAM signs v1 tokens with Ed25519 and publishes the key that verifies them (HTTP $code)"
# Tokens for the admin signed with keys IAM did not publish: an HMAC-style one, and an Ed25519 one under IAM's key id.
b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
CLAIMS=$(printf '{"sub":"%s","kind":"user","iat":%d,"exp":%d}' "$ADMIN_EMAIL" "$(date +%s)" "$(($(date +%s) + 3600))" | b64url)
HMAC_TOKEN="$CLAIMS.$(printf '%s' "$CLAIMS" | openssl dgst -sha256 -binary -hmac "$(openssl rand -hex 32)" | b64url)"
openssl genpkey -algorithm ed25519 -out "$STATE/other.pem" 2>/dev/null
printf '%s' "$CLAIMS.v1.$KID" >"$STATE/other.in"
OTHER_TOKEN="$CLAIMS.v1.$KID.$(openssl pkeyutl -sign -rawin -inkey "$STATE/other.pem" -in "$STATE/other.in" | b64url)"
# Control: the same claims signed the same way with IAM's own key are accepted, so the refusals below are the key's.
CONTROL="$CLAIMS.v1.$KID.$(openssl pkeyutl -sign -rawin -inkey "$PRIV" -in "$STATE/other.in" | b64url)"
rm -f "$STATE/other.pem" "$STATE/other.in"
call GET "$IAM/v1/me" "$CONTROL"
check "$([[ $code == 200 ]] && echo 1)" "a token built by this test and signed with IAM's key is accepted (HTTP $code)"
for t in HMAC OTHER; do
  tok=${t}_TOKEN
  call GET "$IAM/v1/me" "${!tok}"; iam_code=$code
  call GET "$DATAAPI/v1/observations?station=ST01&channel=tilt-x&limit=1" "${!tok}"
  check "$([[ $iam_code == 401 && $code == 401 ]] && echo 1)" \
    "a token signed with a key IAM did not publish ($t) is refused by IAM and the data API (HTTP $iam_code / $code)"
done

echo "== administration"
call POST "$IAM/v1/users" "$ADMIN" "{\"email\":\"$ALICE_EMAIL\",\"display_name\":\"Alice\",
  \"bindings\":[{\"resource\":\"$(STATION ST01)\",\"role\":\"viewer\",\"principal\":\"user:$ALICE_EMAIL\"}]}"
check "$([[ $code == 201 && $(field principal) == "user:$ALICE_EMAIL" ]] && echo 1)" "admin creates alice as a viewer of ST01 (HTTP $code)"
call POST "$IAM/v1/auth/login" "" "$(login $ALICE_EMAIL "$(field password)")"
check "$([[ $code == 200 && $(field mfa) == password && -z $(field token) ]] && echo 1)" \
  "alice's temporary password only opens the step to set her own (HTTP $code)"
call POST "$IAM/v1/auth/password" "" "{\"ticket\":\"$(field ticket)\",\"password\":\"$ALICE_PW\"}"
check "$([[ $code == 200 ]] && echo 1)" "alice sets her own password (HTTP $code)"

call POST "$IAM/v1/users" "$ADMIN" "{\"email\":\"bad-role-$RUN@kaldera.local\",
  \"bindings\":[{\"resource\":\"$(STATION ST01)\",\"role\":\"reader\",\"principal\":\"user:x\"}]}"
check "$([[ $code == 400 ]] && echo 1)" "a role the station does not have is refused, not granted silently (HTTP $code)"
call POST "$IAM/v1/auth/login" "" "$(login bad-role-$RUN@kaldera.local long-enough-password-1)"
check "$([[ $code == 401 ]] && echo 1)" "the refused user was not created (HTTP $code)"

call POST "$IAM/v1/users" "$ADMIN" "{\"email\":\"chosenpw-$RUN@kaldera.local\",\"password\":\"chosen-by-the-admin\"}"
check "$([[ $code == 400 ]] && echo 1)" "an administrator cannot choose the password (HTTP $code)"

call POST "$IAM/v1/users" "$ADMIN" '{"email":"not-an-address"}'
check "$([[ $code == 400 ]] && echo 1)" "a malformed email address is refused (HTTP $code)"

call POST "$IAM/v1/users" "$ADMIN" "{\"email\":\"$ALICE_EMAIL\"}"
check "$([[ $code == 409 ]] && echo 1)" "a second account with the same email is refused (HTTP $code)"

call POST "$IAM/v1/auth/login" "" "$(login $ALICE_EMAIL $ALICE_PW)"
ALICE=$(field token)
check "$([[ $code == 200 && -n $ALICE ]] && echo 1)" "alice signs in (HTTP $code)"

call POST "$IAM/v1/users" "$ALICE" "{\"email\":\"mallory-$RUN@kaldera.local\"}"
check "$([[ $code == 403 ]] && echo 1)" "alice cannot create users (HTTP $code)"

call PUT "$IAM/v1/bindings" "$ALICE" "{\"bindings\":[{\"resource\":\"//iam.openkaldera.org/platform\",\"role\":\"admin\",\"principal\":\"user:$ALICE_EMAIL\"}]}"
check "$([[ $code == 403 ]] && echo 1)" "alice cannot grant herself admin (HTTP $code)"

call PUT "$IAM/v1/bindings" "$ALICE" "{\"bindings\":[{\"resource\":\"$(STATION ST02)\",\"role\":\"viewer\",\"principal\":\"user:$ALICE_EMAIL\"}]}"
check "$([[ $code == 403 ]] && echo 1)" "a viewer cannot share a station she does not own (HTTP $code)"

call POST "$IAM/v1/groups" "$ADMIN" "{\"id\":\"$GROUP\",\"display_name\":\"Smoke test\",
  \"members\":[{\"user\":\"$ALICE_EMAIL\",\"expires_at\":\"$(date -u -v+1d +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d '+1 day' +%Y-%m-%dT%H:%M:%SZ)\"}]}"
check "$([[ $code == 201 ]] && echo 1)" "admin creates a group with alice as a member until tomorrow (HTTP $code)"
call PUT "$IAM/v1/bindings" "$ADMIN" "{\"bindings\":[{\"resource\":\"$(STATION ST03)\",\"role\":\"viewer\",\"principal\":\"group:$GROUP\"}]}"
check "$([[ $code == 200 ]] && echo 1)" "admin makes the group a viewer of ST03 (HTTP $code)"

echo "== access"
call GET "$DATAAPI/v1/observations?station=ST01&channel=tilt-x&limit=1" "$ALICE"
check "$([[ $code == 200 ]] && echo 1)" "alice reads ST01 through the data API (HTTP $code)"

call GET "$DATAAPI/v1/observations?station=ST02&channel=tilt-x&limit=1" "$ALICE"
check "$([[ $code == 403 ]] && echo 1)" "alice is refused ST02 (HTTP $code)"

call GET "$DATAAPI/v1/observations?station=ST03&channel=tilt-x&limit=1" "$ALICE"
check "$([[ $code == 200 ]] && echo 1)" "alice reads ST03 through her group (HTTP $code)"

call GET "$DATAAPI/v1/observations?station=ST01&channel=tilt-x&limit=1" "$ADMIN"
check "$([[ $code == 200 ]] && echo 1)" "the admin reads ST01 through the data API (HTTP $code)"

call GET "$IAM/v1/me" "$ALICE"
check "$(body "'$GROUP' in d['groups']" | grep -q True && echo 1)" "/v1/me lists alice's group ($(body "d.get('groups')"))"

echo "== who has access, and why"
call GET "$IAM/v1/bindings?resource=$(q "$(STATION ST03)")" "$ADMIN"
check "$([[ $code == 200 ]] && body "any(g['principal'] == 'group:$GROUP' for g in d['grants'])" | grep -q True && echo 1)" \
  "who has access to ST03 lists the group (HTTP $code)"
check "$(body "any(g['principal'] == 'user:$ADMIN_EMAIL' and g.get('source', {}).get('inherited') for g in d['grants'])" | grep -q True && echo 1)" \
  "and the admin, inherited from the platform"
call GET "$IAM/v1/bindings?principal=$(q "user:$ALICE_EMAIL")" "$ADMIN"
check "$([[ $code == 200 ]] && body "sorted(b['resource'].rsplit('/', 1)[1] for b in d['bindings'] if b['role'] == 'viewer')" | grep -q "'ST01', 'ST03'" && echo 1)" \
  "alice's bindings: ST01 directly and ST03 through the group ($(body "[b['resource'].rsplit('/', 1)[1] + ':' + b['role'] for b in d['bindings']]"))"
call GET "$IAM/v1/check?principal=$(q "user:$ALICE_EMAIL")&permission=dataapi.observations.read&resource=$(q "$(STATION ST02)")" "$ADMIN"
check "$([[ $code == 200 && $(field allowed) == False && $(field relation) == viewer ]] && echo 1)" \
  "the admin asks whether alice may read ST02: no, she is not its viewer (HTTP $code)"
call GET "$IAM/v1/check?permission=dataapi.observations.read&resource=$(q "$(STATION ST01)")" "$ALICE"
check "$([[ $code == 200 && $(field allowed) == True ]] && echo 1)" "alice asks about herself: she may read ST01 (HTTP $code)"
call GET "$IAM/v1/check?principal=$(q "user:$ADMIN_EMAIL")&permission=dataapi.observations.read&resource=$(q "$(STATION ST01)")" "$ALICE"
check "$([[ $code == 403 ]] && echo 1)" "alice may not ask about others (HTTP $code)"
call GET "$IAM/v1/me/permissions?resource=$(q "$(STATION ST01)")&resource=$(q "$(STATION ST02)")&permission=dataapi.observations.read&permission=device.desiredState.update" "$ALICE"
check "$([[ $code == 200 ]] && [[ $(body "[r['allowed'] for r in d['results']]") == "[True, False, False, False]" ]] && echo 1)" \
  "alice's own permissions: reads ST01 only, changes neither ($(body "[r['allowed'] for r in d['results']]"))"

echo "== service tokens"
call POST "$IAM/v1/service-tokens" "$ADMIN" '{"kind":"device","subject":"ST01","ttl_hours":24}'
DEVICE=$(field token)
check "$([[ $code == 201 && -n $DEVICE && $(field principal) == device:ST01 ]] && echo 1)" "admin issues a token for device:ST01 (HTTP $code)"
call GET "$DATAAPI/v1/observations?station=ST01&channel=tilt-x&limit=1" "$DEVICE"
check "$([[ $code == 403 ]] && echo 1)" "a station's own device token does not read its data (HTTP $code)"

call POST "$IAM/v1/service-tokens" "$ADMIN" '{"kind":"device","subject":"NOPE NOPE"}'
check "$([[ $code == 400 ]] && echo 1)" "a token for a malformed subject is refused (HTTP $code)"

call POST "$IAM/v1/service-tokens" "$ALICE" '{"kind":"device","subject":"ST02"}'
check "$([[ $code == 403 ]] && echo 1)" "alice cannot mint device tokens (HTTP $code)"

echo "== token exchange (console apps)"
call POST "$IAM/v1/tokens:exchange" "$ALICE" '{"audience":"stations","ttl_seconds":300}'
check "$([[ $code == 403 ]] && echo 1)" "alice may not open the stations app before it is granted (HTTP $code)"
call PUT "$IAM/v1/bindings" "$ADMIN" "{\"bindings\":[{\"resource\":\"//iam.openkaldera.org/apps/stations\",\"role\":\"app_user\",\"principal\":\"user:$ALICE_EMAIL\"},
  {\"resource\":\"//iam.openkaldera.org/apps/help\",\"role\":\"app_user\",\"principal\":\"user:$ALICE_EMAIL\"}]}"
check "$([[ $code == 200 ]] && echo 1)" "admin lets alice open the stations and help apps (HTTP $code)"
call POST "$IAM/v1/tokens:exchange" "$ALICE" '{"audience":"stations","ttl_seconds":300}'
APP=$(field token)
check "$([[ $code == 200 && -n $APP ]] && body "'dataapi.observations.read' in d['permissions']" | grep -q True && echo 1)" \
  "alice exchanges her token for the stations app, which declared reading observations (HTTP $code)"
call GET "$DATAAPI/v1/observations?station=ST01&channel=tilt-x&limit=1" "$APP"
check "$([[ $code == 200 ]] && echo 1)" "the app token reads ST01 (HTTP $code)"
call GET "$DATAAPI/v1/observations?station=ST02&channel=tilt-x&limit=1" "$APP"
check "$([[ $code == 403 ]] && echo 1)" "the app token cannot read ST02 (HTTP $code)"
call POST "$IAM/v1/tokens:exchange" "$ALICE" '{"audience":"help","ttl_seconds":300}'
HELP=$(field token)
call GET "$DATAAPI/v1/observations?station=ST01&channel=tilt-x&limit=1" "$HELP"
check "$([[ $code == 403 ]] && echo 1)" "a help app token cannot read ST01: the app did not declare it (HTTP $code)"
call POST "$IAM/v1/tokens:exchange" "$ALICE" '{"audience":"evil-app"}'
check "$([[ $code == 400 ]] && echo 1)" "an app that is not registered gets no token (HTTP $code)"
call POST "$IAM/v1/tokens:exchange" "$APP" '{"audience":"stations"}'
check "$([[ $code == 403 ]] && echo 1)" "an app token cannot be exchanged again (HTTP $code)"
call PUT "$IAM/v1/bindings" "$APP" "{\"bindings\":[{\"resource\":\"$(STATION ST02)\",\"role\":\"viewer\",\"principal\":\"user:$ALICE_EMAIL\"}]}"
check "$([[ $code == 403 ]] && echo 1)" "an app token cannot manage bindings (HTTP $code)"

echo "== audit"
call GET "$IAM/v1/audit" "$ADMIN"
actions=$(python3 -c "import json; print(' '.join(e['action'] + ':' + e['actor'] for e in json.load(open('$STATE/body'))['events']))" 2>/dev/null)
targets=$(python3 -c "import json; print(' '.join(e['target'] for e in json.load(open('$STATE/body'))['events'] if e['action'] == 'binding.set'))" 2>/dev/null)
check "$(grep -q 'user.create' <<<"$actions" && grep -q 'token.issue' <<<"$actions" && grep -q 'group.create' <<<"$actions" &&
  grep -q 'binding.set' <<<"$actions" && grep -q "$ADMIN_EMAIL" <<<"$actions" && echo 1)" \
  "the audit trail records each change with the administrator as actor"
check "$(grep -q "stations/ST03" <<<"$targets" && echo 1)" "a binding's audit entry names the resource by its full name"

echo "== login throttling"
# Ten failed sign-ins for one address, then even the right password is refused until the window ends.
for _ in $(seq 1 10); do
  call POST "$IAM/v1/auth/login" "" "$(login $ALICE_EMAIL wrong-password-guess)"
done
call POST "$IAM/v1/auth/login" "" "$(login $ALICE_EMAIL $ALICE_PW)"
check "$([[ $code == 429 ]] && echo 1)" "an address with 10 failed sign-ins is throttled, even with the right password (HTTP $code)"
call POST "$IAM/v1/auth/login" "" "$(login $ADMIN_EMAIL $ADMIN_PW)"
check "$([[ $code == 200 ]] && echo 1)" "other addresses are not affected (HTTP $code)"

echo
echo "passed: $PASS   failed: $FAILS"
[[ $FAILS == 0 ]] && echo "IAM SMOKE: PASSED" || { echo "IAM SMOKE: FAILED (logs in $STATE)"; exit 1; }
