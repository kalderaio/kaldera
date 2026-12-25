#!/usr/bin/env bash
# Remote access end to end, against OpenBao (dev mode) and a server whose sshd is set up like an office node:
#   - the setup script configures OpenBao (twice, to show it is idempotent and keeps the CAs);
#   - a certificate signed through the access service's AppRole logs in as kaladmin, and sshd logs its key ID;
#   - refused: a key without a certificate, a principal other than kaladmin, an expired certificate, a revoked one
#     (by key ID and by serial, fetched the way nodes fetch it), one from another CA, and keys OpenBao must not sign;
#   - the host certificate is trusted through @cert-authority alone, and a different host CA is not;
#   - the access service itself: a grant logs in with its key ID, is listed, is revoked and refused once the node
#     fetches the service's list (ETag, 304), and the API refuses non-admins, RSA keys and too long a duration.
#   - a server renews its host certificate with its own AppRole, which can sign only that server's names.
# Starts only the openbao and sshd containers and stops them at the end.
set -euo pipefail
cd "$(dirname "$0")/../.."
COMPOSE=(docker compose -f deploy/local/docker-compose.yml --profile access)
W=$(mktemp -d /tmp/kalaccess.XXXX)
ROOT_TOKEN=${BAO_DEV_ROOT_TOKEN:-kal-dev-root}
SSH_PORT=2222
KRL_PORT=${KRL_PORT:-18399}
HOST_NAME=node1.office.example.lan
DOMAINS=office.example.lan
HTTP_PID=
ACCESS_PID=
ACCESS_PORT=${ACCESS_PORT:-18108}

cleanup() {
  [[ -n $HTTP_PID ]] && kill "$HTTP_PID" 2>/dev/null || true
  [[ -n $ACCESS_PID ]] && kill "$ACCESS_PID" 2>/dev/null || true
  "${COMPOSE[@]}" stop openbao sshd >/dev/null 2>&1 || true
}
trap cleanup EXIT

step() { printf '\n== %s\n' "$*"; }
ok() { echo "ok: $*"; }
fail() { echo "FAIL: $*" >&2; echo "--- files in $W" >&2; exit 1; }

bao_as() {
  local token=$1
  shift
  "${COMPOSE[@]}" exec -T -e BAO_ADDR=http://127.0.0.1:8200 -e BAO_TOKEN="$token" -e SSH_HOST_DOMAINS=$DOMAINS \
    openbao "$@"
}
bao() { bao_as "$ROOT_TOKEN" bao "$@"; }
setup() { bao_as "$ROOT_TOKEN" sh /setup/ssh-setup.sh "$@"; }
on_server() { "${COMPOSE[@]}" exec -T sshd "$@"; }

# ssh with nothing from the user's own configuration, agent or known hosts.
kalssh() {
  local key=$1 user=$2
  shift 2
  ssh -F /dev/null -p $SSH_PORT -i "$key" -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes \
    -o PreferredAuthentications=publickey -o UserKnownHostsFile="$W/known_hosts" -o GlobalKnownHostsFile=/dev/null \
    -o StrictHostKeyChecking=yes -o HostKeyAlias=$HOST_NAME -o ConnectTimeout=5 "$@" "$user@127.0.0.1" "${KAL_CMD:-id}"
}
# refused <what> <pattern in sshd's log, or -> <key> <user> [ssh options]
refused() {
  local what=$1 reason=$2
  shift 2
  if kalssh "$@" >"$W/out" 2>&1; then fail "$what: logged in"; fi
  grep -q 'Permission denied' "$W/out" || { cat "$W/out" >&2; fail "$what: not an authentication refusal"; }
  if [[ $reason != - ]]; then
    for _ in $(seq 1 20); do
      "${COMPOSE[@]}" logs --no-log-prefix sshd >"$W/sshd.log" 2>&1
      grep -qE -- "$reason" "$W/sshd.log" && break
      sleep 0.2
    done
    grep -qE -- "$reason" "$W/sshd.log" || fail "$what: sshd did not log: $reason"
  fi
  ok "refused: $what"
}
fp() { ssh-keygen -lf "$W/$1.pub" | awk '{print $2}' | sed 's/+/\\+/g'; }
newkey() { ssh-keygen -q -t ed25519 -N '' -C "$1" -f "$W/$1"; }
# Signs like the access service: its AppRole token, principal kaladmin, the key ID it chooses.
sign() {
  local key=$1 key_id=$2 ttl=${3:-1h}
  bao_as "$ACCESS_TOKEN" bao write -field=signed_key ssh-client-signer/sign/platform-admin public_key=- \
    valid_principals=kaladmin key_id="$key_id" ttl="$ttl" <"$W/$key.pub" >"$W/$key-cert.pub"
}

step "Headscale: configuration and access policy (headscale configtest, no network)"
HS_IMAGE=$(sed -n 's/^ *image: \(docker.io\/headscale\/headscale:.*\)$/\1/p' deploy/remote-access/headscale/workload.yaml)
mkdir -p "$W/hs-tls"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 -subj /CN=headscale \
  -keyout "$W/hs-tls/tls.key" -out "$W/hs-tls/tls.crt" 2>/dev/null
chmod 0644 "$W/hs-tls/tls.key"
docker run --rm --network none -v "$PWD/deploy/remote-access/headscale:/etc/headscale:ro" \
  -v "$W/hs-tls:/etc/headscale-tls:ro" --tmpfs /var/lib/headscale --tmpfs /var/run/headscale "$HS_IMAGE" \
  configtest >"$W/headscale.log" 2>&1 || { cat "$W/headscale.log" >&2; fail "headscale configtest"; }
ok "$HS_IMAGE accepts config.yaml and acl.hujson"

step "start openbao and sshd (fresh)"
"${COMPOSE[@]}" build -q sshd
"${COMPOSE[@]}" up -d --force-recreate --wait openbao sshd
for _ in $(seq 1 50); do ssh-keyscan -p $SSH_PORT 127.0.0.1 >/dev/null 2>&1 && break; sleep 0.2; done

step "configure OpenBao with the setup script, twice"
setup >"$W/setup1.log"
cat "$W/setup1.log"
CA1=$(bao read -field=public_key ssh-client-signer/config/ca)
setup >"$W/setup2.log"
grep -q 'ssh-client-signer: CA exists, kept' "$W/setup2.log" || fail "second run did not keep the client CA"
grep -q 'ssh-host-signer: CA exists, kept' "$W/setup2.log" || fail "second run did not keep the host CA"
[[ $(bao read -field=public_key ssh-client-signer/config/ca) == "$CA1" ]] || fail "client CA changed"
ok "second run changed no CA"
[[ $CA1 == ssh-ed25519\ * ]] || fail "client CA is not Ed25519: $CA1"
HOST_CA=$(bao read -field=public_key ssh-host-signer/config/ca)
[[ $HOST_CA == ssh-ed25519\ * ]] || fail "host CA is not Ed25519"
ok "both CAs are Ed25519"

step "log in as the access service (AppRole) and check its policy"
setup print-approle >"$W/approle"
ROLE_ID=$(sed -n 's/^role_id=//p' "$W/approle")
SECRET_ID=$(sed -n 's/^secret_id=//p' "$W/approle")
[[ -n $ROLE_ID && -n $SECRET_ID ]] || fail "print-approle printed no credentials"
ACCESS_TOKEN=$(bao write -field=token auth/approle/login role_id="$ROLE_ID" secret_id="$SECRET_ID")
bao_as "$ACCESS_TOKEN" bao read -field=public_key ssh-host-signer/config/ca >/dev/null || fail "cannot read the host CA"
for denied in "write ssh-host-signer/sign/platform-host public_key=x" "read sys/policies/acl/access-service" \
  "write ssh-client-signer/roles/platform-admin key_type=ca" "read auth/approle/role/access-service/role-id"; do
  # shellcheck disable=SC2086
  if bao_as "$ACCESS_TOKEN" bao $denied >/dev/null 2>&1; then fail "access service may: $denied"; fi
done
ok "the access service's token can sign client certificates and read the CAs only"

step "install the client CA on the server and certify its host key"
printf '%s\n' "$CA1" | on_server sh -c 'cat > /etc/ssh/trusted-user-ca.pub'
on_server cat /etc/ssh/ssh_host_ed25519_key.pub >"$W/host.pub"
bao_as "$ROOT_TOKEN" sh /setup/ssh-setup.sh sign-host /dev/stdin "$HOST_NAME" <"$W/host.pub" >"$W/host-cert.pub"
ssh-keygen -L -f "$W/host-cert.pub" | grep -q 'host certificate' || fail "no host certificate"
on_server sh -c 'cat > /etc/ssh/ssh_host_ed25519_key-cert.pub' <"$W/host-cert.pub"
"${COMPOSE[@]}" restart sshd >/dev/null
for _ in $(seq 1 50); do ssh-keyscan -p $SSH_PORT 127.0.0.1 >/dev/null 2>&1 && break; sleep 0.2; done
echo "@cert-authority *.$DOMAINS $HOST_CA" >"$W/known_hosts"
on_server sshd -T >"$W/sshd-T"
for want in "passwordauthentication no" "kbdinteractiveauthentication no" "permitrootlogin no" \
  "pubkeyauthentication yes" "authorizedkeysfile none" "trustedusercakeys /etc/ssh/trusted-user-ca.pub" \
  "authorizedprincipalsfile /etc/ssh/auth_principals/%u" "revokedkeys /etc/ssh/revoked_keys" "loglevel VERBOSE" \
  "allowusers kaladmin" "hostcertificate /etc/ssh/ssh_host_ed25519_key-cert.pub"; do
  grep -qx "$want" "$W/sshd-T" || fail "sshd -T lacks: $want"
done
ok "sshd's effective settings match the node drop-in"

step "a certificate from the access service logs in"
newkey alice
sign alice "alice@example.org grant-1"
ssh-keygen -L -f "$W/alice-cert.pub" >"$W/alice-cert.txt"
grep -q 'Key ID: "alice@example.org grant-1"' "$W/alice-cert.txt" || fail "wrong key ID"
grep -A3 'Extensions:' "$W/alice-cert.txt" | grep -q 'permit-pty' || fail "no permit-pty"
kalssh "$W/alice" kaladmin -v >"$W/alice.out" 2>"$W/alice.err" || { cat "$W/alice.err" >&2; fail "alice cannot log in"; }
grep -q 'uid=[0-9]*(kaladmin)' "$W/alice.out" || fail "id printed: $(cat "$W/alice.out")"
cat "$W/alice.out"
grep -q 'Server host certificate: ssh-ed25519-cert-v01@openssh.com' "$W/alice.err" || fail "no host certificate shown"
grep -q 'Host .* is known and matches the ED25519-CERT host certificate' "$W/alice.err" ||
  fail "host certificate not trusted through @cert-authority"
ok "host certificate presented and trusted through @cert-authority (StrictHostKeyChecking yes)"
[[ $(KAL_CMD="sudo -n id -u" kalssh "$W/alice" kaladmin 2>/dev/null) == 0 ]] || fail "kaladmin has no sudo"
ok "kaladmin has sudo without a password"
sleep 1
"${COMPOSE[@]}" logs sshd >"$W/sshd.log" 2>&1
grep -q 'Accepted certificate ID "alice@example.org grant-1"' "$W/sshd.log" || fail "key ID not in sshd's log"
grep 'Accepted certificate ID "alice@example.org grant-1"' "$W/sshd.log" | tail -1
ok "sshd logged the key ID"

step "what must be refused"
newkey bob
on_server sh -c 'install -d -o kaladmin -m 700 ~kaladmin/.ssh && cat > ~kaladmin/.ssh/authorized_keys' <"$W/bob.pub"
refused "a key without a certificate, even in authorized_keys" - "$W/bob" kaladmin
on_server rm -f /home/kaladmin/.ssh/authorized_keys

if bao_as "$ACCESS_TOKEN" bao write ssh-client-signer/sign/platform-admin public_key=- valid_principals=root \
  <"$W/bob.pub" >/dev/null 2>&1; then fail "OpenBao signed principal root"; fi
ok "OpenBao refuses to sign principal root"
# A role only this test has, on the same CA, to show sshd itself refuses other principals.
echo '{"key_type":"ca","allow_user_certificates":true,"allowed_users":"*","ttl":"1h","allow_user_key_ids":true}' |
  bao write ssh-client-signer/roles/e2e-any - >/dev/null
newkey eve
bao write -field=signed_key ssh-client-signer/sign/e2e-any public_key=- valid_principals=root key_id="eve root" \
  <"$W/eve.pub" >"$W/eve-cert.pub"
refused "a certificate for principal root, as root" "User root .*not allowed because not listed in AllowUsers" "$W/eve" root
refused "a certificate for principal root, as kaladmin" "Certificate does not contain an authorized principal" "$W/eve" kaladmin
bao delete ssh-client-signer/roles/e2e-any >/dev/null

ssh-keygen -q -t rsa -b 3072 -N '' -f "$W/rsa"
if bao_as "$ACCESS_TOKEN" bao write ssh-client-signer/sign/platform-admin public_key=- <"$W/rsa.pub" >/dev/null 2>&1; then
  fail "OpenBao signed an RSA key"
fi
ok "OpenBao refuses a key that is not Ed25519"
if bao_as "$ACCESS_TOKEN" bao write ssh-client-signer/sign/platform-admin public_key=- \
  extensions='{"permit-agent-forwarding":""}' <"$W/bob.pub" >/dev/null 2>&1; then
  fail "OpenBao signed an extension outside the role"
fi
ok "OpenBao refuses extensions outside permit-pty and permit-port-forwarding"
if bao_as "$ACCESS_TOKEN" bao write ssh-client-signer/sign/platform-admin public_key=- ttl=9h <"$W/bob.pub" \
  >/dev/null 2>&1; then fail "OpenBao signed a certificate for longer than 8 hours"; fi
ok "OpenBao refuses a validity over 8 hours"

newkey frank
sign frank "frank@example.org grant-2" 5s
sleep 7
refused "an expired certificate (5 s)" "Certificate invalid: expired" "$W/frank" kaladmin

ssh-keygen -q -t ed25519 -N '' -f "$W/other-ca"
newkey mallory
ssh-keygen -q -s "$W/other-ca" -I "mallory@example.org grant-9" -n kaladmin -V +1h "$W/mallory.pub"
refused "a certificate from another CA" "Failed publickey .* ID mallory@example.org grant-9" "$W/mallory" kaladmin

step "revocation, fetched the way nodes fetch it"
newkey carol
newkey dave
sign carol "carol@example.org grant-3"
sign dave "dave@example.org grant-4"
kalssh "$W/carol" kaladmin >/dev/null 2>&1 || fail "carol cannot log in before revocation"
kalssh "$W/dave" kaladmin >/dev/null 2>&1 || fail "dave cannot log in before revocation"
mkdir -p "$W/srv/v1/access"
python3 -m http.server --bind 0.0.0.0 --directory "$W/srv" "$KRL_PORT" >"$W/http.log" 2>&1 &
HTTP_PID=$!
fetch() { on_server env ACCESS_URL="http://host.docker.internal:$KRL_PORT" /usr/local/lib/kaldera/fetch-revoked-keys.sh; }
printf '%s\n' "$CA1" >"$W/client-ca.pub"

# A KRL built with ssh-keygen -k, revoking carol's certificate by serial.
serial=$(ssh-keygen -L -f "$W/carol-cert.pub" | sed -n 's/^ *Serial: //p')
echo "serial: $serial" >"$W/carol.spec"
ssh-keygen -q -k -f "$W/srv/v1/access/revoked-keys" -s "$W/client-ca.pub" "$W/carol.spec"
for _ in $(seq 1 25); do curl -sf "http://127.0.0.1:$KRL_PORT/v1/access/revoked-keys" >/dev/null && break; sleep 0.2; done
fetch || fail "fetching the KRL failed"
refused "a revoked certificate (binary KRL, by serial)" "$(fp carol) revoked by file" "$W/carol" kaladmin
kalssh "$W/dave" kaladmin >/dev/null 2>&1 || fail "dave refused by carol's revocation"

# A KRL specification, revoking by key ID; the node compiles it against its trusted CA.
printf '# revoked grants\nserial: %s\nid: dave@example.org grant-4\n' "$serial" >"$W/srv/v1/access/revoked-keys"
fetch || fail "fetching the KRL specification failed"
refused "a revoked certificate (KRL specification, by key ID)" "$(fp dave) revoked by file" "$W/dave" kaladmin
refused "carol, still revoked" "$(fp carol) revoked by file" "$W/carol" kaladmin
on_server ssh-keygen -Q -l -f /etc/ssh/revoked_keys | grep -q 'grant-4' || fail "KRL on the server lacks dave"

before=$(on_server sha256sum /etc/ssh/revoked_keys)
echo "not a list" >"$W/srv/v1/access/revoked-keys"
if fetch 2>/dev/null; then fail "a malformed list was accepted"; fi
kill "$HTTP_PID"
wait "$HTTP_PID" 2>/dev/null || true
HTTP_PID=
if fetch 2>/dev/null; then fail "fetch succeeded with the service down"; fi
[[ $(on_server sha256sum /etc/ssh/revoked_keys) == "$before" ]] || fail "the list changed after a failed fetch"
refused "dave, after failed fetches" "$(fp dave) revoked by file" "$W/dave" kaladmin
ok "a failed or malformed fetch keeps the previous list"
kalssh "$W/alice" kaladmin >/dev/null 2>&1 || fail "alice refused after the revocations"
ok "alice still logs in"

step "a host CA that is not the platform's is not trusted"
ssh-keygen -q -t ed25519 -N '' -f "$W/other-host-ca"
cp "$W/known_hosts" "$W/known_hosts.good"
echo "@cert-authority *.$DOMAINS $(cat "$W/other-host-ca.pub")" >"$W/known_hosts"
if kalssh "$W/alice" kaladmin >"$W/out" 2>&1; then fail "logged in with an untrusted host CA"; fi
grep -q 'Host key verification failed' "$W/out" || { cat "$W/out" >&2; fail "not a host key failure"; }
ok "refused: host certificate from an unknown CA"
cp "$W/known_hosts.good" "$W/known_hosts"

step "the access service, end to end"
(cd platform && go build -o "$W/access" ./cmd/access)
scripts/local/stack-up.sh authz >/dev/null || fail "authorization store not ready; run make stack-up"
export AUTHZ_URL=http://localhost:18060
setup print-approle >"$W/approle2"
sed -n 's/^role_id=//p' "$W/approle2" >"$W/role-id"
sed -n 's/^secret_id=//p' "$W/approle2" >"$W/secret-id"
ACCESS=http://127.0.0.1:$ACCESS_PORT
ACCESS_ADDR=:$ACCESS_PORT ACCESS_DATA_DIR="$W/access-data" ACCESS_OPENBAO_URL=http://127.0.0.1:18200 \
  ACCESS_OPENBAO_ROLE_ID_FILE="$W/role-id" ACCESS_OPENBAO_SECRET_ID_FILE="$W/secret-id" \
  ACCESS_PLATFORM_HOSTS=$HOST_NAME TOKENS_FILE=deploy/local/config/tokens.json "$W/access" >"$W/access.log" 2>&1 &
ACCESS_PID=$!
for _ in $(seq 1 50); do curl -sf "$ACCESS/readyz" >/dev/null && break; sleep 0.2; done
curl -sf "$ACCESS/readyz" >/dev/null || { cat "$W/access.log" >&2; fail "the access service is not ready"; }
ADMIN=dev-admin-00000000000000000003
ADMIN_SUBJECT=$(python3 -c 'import json,sys; print([t["principal"].split(":", 1)[1] for t in json.load(open(sys.argv[1])) if t["token"]==sys.argv[2]][0])' \
  deploy/local/config/tokens.json "$ADMIN")
api() {
  local method=$1 path=$2 token=$3 body=${4:-}
  local args=(-s -o "$W/resp" -w '%{http_code}' -X "$method" -H "Authorization: Bearer $token")
  [[ -n $body ]] && args+=(-H 'Content-Type: application/json' --data "$body")
  curl "${args[@]}" "$ACCESS$path"
}
request() { python3 -c 'import json,sys; print(json.dumps({"public_key": open(sys.argv[1]).read().strip(), "reason": sys.argv[2], "duration_minutes": int(sys.argv[3])}))' "$@"; }
field() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1]))
for k in sys.argv[2].split("."): d=d[k]
print(d)' "$W/resp" "$1"; }

newkey grace
code=$(api POST /v1/access/ssh-certificates $ADMIN "$(request "$W/grace.pub" "e2e: check the node's disks" 15)")
[[ $code == 201 ]] || fail "grant: status $code: $(cat "$W/resp")"
GRANT=$(field grant.id)
field certificate >"$W/grace-cert.pub"
field known_hosts_line >"$W/known_hosts"
[[ $(field grant.key_id) == "$ADMIN_SUBJECT $GRANT" ]] || fail "grant key ID: $(field grant.key_id)"
[[ $(field login) == kaladmin ]] || fail "login is not kaladmin"
ssh-keygen -L -f "$W/grace-cert.pub" | grep -q "Key ID: \"$ADMIN_SUBJECT $GRANT\"" || fail "certificate key ID"
ok "granted $GRANT: certificate for $ADMIN_SUBJECT, known_hosts line $(cut -c1-40 "$W/known_hosts")..."
out=$(kalssh "$W/grace" kaladmin 2>"$W/out") || { cat "$W/out" >&2; fail "the granted certificate cannot log in"; }
[[ $out == *"(kaladmin)"* ]] || fail "id printed: $out"
for _ in $(seq 1 20); do
  "${COMPOSE[@]}" logs --no-log-prefix sshd >"$W/sshd.log" 2>&1
  grep -q "Accepted certificate ID \"$ADMIN_SUBJECT $GRANT\"" "$W/sshd.log" && break
  sleep 0.2
done
grep "Accepted certificate ID \"$ADMIN_SUBJECT $GRANT\"" "$W/sshd.log" | tail -1 ||
  fail "sshd did not log key ID $ADMIN_SUBJECT $GRANT"
ok "logged in with the service's certificate and its known_hosts line (StrictHostKeyChecking yes); sshd logged the key ID"

code=$(api GET '/v1/access/grants?active=true' $ADMIN)
[[ $code == 200 ]] || fail "list: status $code"
python3 -c 'import json,sys; sys.exit(0 if sys.argv[2] in [g["id"] for g in json.load(open(sys.argv[1]))["grants"]] else 1)' \
  "$W/resp" "$GRANT" || fail "active grants lack $GRANT"
ok "active grants list $GRANT"

fetch_access() { on_server env ACCESS_URL="http://host.docker.internal:$ACCESS_PORT" /usr/local/lib/kaldera/fetch-revoked-keys.sh; }
[[ $(fetch_access) == "revoked-keys: updated" ]] || fail "first fetch from the access service"
[[ $(fetch_access) == "revoked-keys: unchanged" ]] || fail "second fetch was not a 304"
ok "the node fetches the service's list; the next fetch is a 304 on its ETag"
code=$(api POST "/v1/access/grants/$GRANT/revoke" $ADMIN)
[[ $code == 200 ]] || fail "revoke: status $code: $(cat "$W/resp")"
[[ $(field grant.revoked_at) != None ]] || fail "revoked_at not set"
code=$(api GET '/v1/access/grants?active=true' $ADMIN)
python3 -c 'import json,sys; sys.exit(1 if sys.argv[2] in [g["id"] for g in json.load(open(sys.argv[1]))["grants"]] else 0)' \
  "$W/resp" "$GRANT" || fail "a revoked grant is still listed as active"
ok "revoked $GRANT"
for _ in $(seq 1 30); do
  [[ $(fetch_access) == "revoked-keys: updated" ]] && break
  sleep 1
done
on_server ssh-keygen -Q -l -f /etc/ssh/revoked_keys | grep -q "$GRANT" || fail "the node's list lacks $GRANT"
refused "the revoked grant's certificate" "$(fp grace) revoked by file" "$W/grace" kaladmin
[[ $(fetch_access) == "revoked-keys: unchanged" ]] || fail "fetch after revocation was not a 304"
ok "fetch after the revocation: 304, the list kept"

newkey heidi
code=$(api POST /v1/access/ssh-certificates dev-viewer-xz-0000000000000005 "$(request "$W/heidi.pub" "not an admin, should fail" 15)")
[[ $code == 403 ]] || fail "non-admin token: status $code"
ok "non-admin token: 403"
code=$(api POST /v1/access/ssh-certificates $ADMIN "$(request "$W/rsa.pub" "an RSA key, should fail" 15)")
[[ $code == 400 ]] || fail "RSA key: status $code"
ok "RSA key: 400 ($(cat "$W/resp"))"
code=$(api POST /v1/access/ssh-certificates $ADMIN "$(request "$W/heidi.pub" "ten hours, should fail" 600)")
[[ $code == 400 ]] || fail "600 minutes: status $code"
ok "600 minutes: 400 ($(cat "$W/resp"))"
kill "$ACCESS_PID"
wait "$ACCESS_PID" 2>/dev/null || true
ACCESS_PID=

step "host certificate renewal with the server's own AppRole"
setup enrol-host node1 "$HOST_NAME" >"$W/host-approle"
grep -q '^secret_id=.' "$W/host-approle" || fail "enrol-host printed no credentials"
on_server install -d -m 0755 /etc/kaldera
on_server sh -c 'umask 077 && cat > /etc/kaldera/host-approle' <"$W/host-approle"
renew() {
  on_server env BAO_ADDR=http://openbao:8200 HOST_ROLE=host-node1 HOST_PRINCIPALS=$HOST_NAME RENEW_DAYS="$1" \
    SSHD_RELOAD="kill -HUP 1" /usr/local/lib/kaldera/renew-host-cert.sh
}
serial_before=$(on_server ssh-keygen -L -f /etc/ssh/ssh_host_ed25519_key-cert.pub | sed -n 's/^ *Serial: //p')
renew 10 | grep -q 'days left, not renewed' || fail "renewed a certificate with 30 days left"
ok "30 days left: not renewed"
renew 40 >"$W/renew.out" || { cat "$W/renew.out" >&2; fail "renewal failed"; }
cat "$W/renew.out"
on_server ssh-keygen -L -f /etc/ssh/ssh_host_ed25519_key-cert.pub >"$W/host-cert.txt"
[[ $(sed -n 's/^ *Serial: //p' "$W/host-cert.txt") != "$serial_before" ]] || fail "the certificate did not change"
grep -q 'Key ID: "host node1 ' "$W/host-cert.txt" || fail "renewed certificate not from role host-node1"
for _ in $(seq 1 50); do ssh-keyscan -p $SSH_PORT 127.0.0.1 >/dev/null 2>&1 && break; sleep 0.2; done
newkey ivan
sign ivan "ivan@example.org grant-5"
kalssh "$W/ivan" kaladmin -v >/dev/null 2>"$W/ivan.err" || { cat "$W/ivan.err" >&2; fail "login after renewal"; }
grep -q "Server host certificate: .*serial $(sed -n 's/^ *Serial: //p' "$W/host-cert.txt")" "$W/ivan.err" ||
  fail "sshd does not present the renewed certificate"
ok "sshd presents the renewed certificate, trusted through @cert-authority"
host_token() {
  bao write -field=token auth/approle/login role_id="$(sed -n 's/^role_id=//p' "$W/host-approle")" \
    secret_id="$(sed -n 's/^secret_id=//p' "$W/host-approle")"
}
if bao_as "$(host_token)" bao write ssh-host-signer/sign/host-node1 cert_type=host public_key=- \
  valid_principals=node2.office.example.lan <"$W/host.pub" >"$W/out" 2>&1; then
  fail "node1's AppRole signed another server's name"
fi
grep -q 'not a valid value for valid_principals' "$W/out" || { cat "$W/out" >&2; fail "unexpected refusal"; }
if bao_as "$(host_token)" bao write ssh-host-signer/sign/platform-host cert_type=host public_key=- \
  valid_principals="$HOST_NAME" <"$W/host.pub" >"$W/out" 2>&1; then
  fail "node1's AppRole may use the shared host role"
fi
grep -q 'permission denied' "$W/out" || { cat "$W/out" >&2; fail "unexpected refusal"; }
ok "node1's AppRole signs only node1's names"

echo
echo "e2e-access ok"
rm -rf "$W"
