#!/usr/bin/env bash
# Station remote access end to end, with real components: Headscale, OpenBao (dev mode) set up by its script, a
# station's sshd, the device and access services and the agent as binaries on this machine, and an engineer's
# Tailscale client in a container.
#   1. an administrator asks for a session: the agent joins the private network within seconds, the engineer logs in
#      as kalstation with the issued certificate through it, and sshd logs the certificate's key ID;
#   2. "End now": the agent leaves, its node is gone from Headscale, SSH through the network fails and the
#      certificate is on the revocation list the station fetches;
#   3. a second session runs out by itself: the agent leaves at its end and the access service cleans up.
# Starts only the openbao, headscale, station-sshd and engineer containers and removes them at the end.
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT=$(pwd)
W=$(mktemp -d /tmp/kalstation.XXXX)
export HEADSCALE_ACL=$W/acl.hujson
COMPOSE=(docker compose -f deploy/local/docker-compose.yml --profile station-access)
SERVICES=(openbao headscale station-sshd engineer)
ROOT_TOKEN=${BAO_DEV_ROOT_TOKEN:-kal-dev-root}
ADMIN=dev-admin-00000000000000000003
DEVICE_TOKEN=dev-device-ST01-0000000000000001
OTHER_DEVICE_TOKEN=dev-device-ST02-0000000000000002
DEVICE=http://127.0.0.1:18185
ACCESS_PORT=18109
ACCESS=http://127.0.0.1:$ACCESS_PORT
STATION_SSH=127.0.0.1:2223
HOST=station-st01
PIDS=()
ACCESS_PID=

cleanup() {
  [[ -n $ACCESS_PID ]] && kill "$ACCESS_PID" 2>/dev/null || true
  for p in "${PIDS[@]:-}"; do [[ -n $p ]] && kill "$p" 2>/dev/null || true; done
  wait 2>/dev/null || true
  "${COMPOSE[@]}" rm -sf "${SERVICES[@]}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

step() { printf '\n== %s\n' "$*"; }
ok() { echo "ok: $*"; }
fail() {
  echo "FAIL: $*" >&2
  "${COMPOSE[@]}" logs --no-log-prefix headscale >"$W/headscale.log" 2>&1 || true
  "${COMPOSE[@]}" logs --no-log-prefix station-sshd >"$W/sshd.log" 2>&1 || true
  echo "--- logs in $W" >&2
  exit 1
}
hs() { "${COMPOSE[@]}" exec -T headscale headscale "$@"; }
eng() { "${COMPOSE[@]}" exec -T engineer tailscale --socket=/tmp/tailscaled.sock "$@"; }
bao_setup() {
  "${COMPOSE[@]}" exec -T -e BAO_ADDR=http://127.0.0.1:8200 -e BAO_TOKEN="$ROOT_TOKEN" -e SSH_HOST_DOMAINS=office.example.lan \
    openbao sh /setup/ssh-setup.sh "$@"
}
api() {
  local method=$1 path=$2 token=$3 body=${4:-}
  local args=(-s -o "$W/resp" -w '%{http_code}' -X "$method" -H "Authorization: Bearer $token")
  [[ -n $body ]] && args+=(-H 'Content-Type: application/json' --data "$body")
  curl "${args[@]}" "$ACCESS$path"
}
field() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1]))
for k in sys.argv[2].split("."): d=d[k]
print(d)' "$W/resp" "$1"; }
# The station's remote_access status and desired request as the device service reports them: state|session|desired.
remote() {
  curl -sf -H "Authorization: Bearer $ADMIN" "$DEVICE/v1/stations/status" | python3 -c '
import json,sys
s=[x for x in json.load(sys.stdin)["stations"] if x["station_id"]=="ST01"][0]
r=s.get("remote_access") or {}
d=s.get("desired_remote_access") or {}
print("%s|%s|%s|%s" % (r.get("state",""), r.get("session_id",""), d.get("session_id",""), "key" if r.get("host_key") else ""))'
}
wait_state() {
  local want=$1 secs=$2 i
  for ((i = 0; i < secs * 2; i++)); do
    [[ $(remote | cut -d'|' -f1) == "$want" ]] && return 0
    sleep 0.5
  done
  fail "remote access did not reach $want in ${secs}s (now: $(remote))"
}
station_nodes() { hs nodes list -o json | python3 -c 'import json,sys
print(" ".join(n.get("given_name") or n.get("name","") for n in (json.load(sys.stdin) or []) if "tag:station" in (n.get("tags") or [])))'; }
newkey() { ssh-keygen -q -t ed25519 -N '' -C "$1" -f "$W/$1"; }
# ssh as kalstation through the engineer's node on the private network; nothing from the user's own configuration.
engineer_ssh() {
  local key=$1
  shift
  ssh -F /dev/null -i "$W/$key" -o CertificateFile="$W/$key-cert.pub" -o IdentitiesOnly=yes -o IdentityAgent=none \
    -o BatchMode=yes -o PreferredAuthentications=publickey -o UserKnownHostsFile="$W/known_hosts" \
    -o GlobalKnownHostsFile=/dev/null -o StrictHostKeyChecking=yes -o ConnectTimeout=15 \
    -o ProxyCommand="${COMPOSE[*]} exec -T engineer tailscale --socket=/tmp/tailscaled.sock nc %h %p" \
    "$@" "kalstation@$HOST" id
}
session_request() {
  python3 -c 'import json,sys; print(json.dumps({"station": "ST01", "public_key": open(sys.argv[1]).read().strip(),
  "reason": sys.argv[2], "duration_minutes": int(sys.argv[3])}))' "$@"
}
start_access() {
  env ACCESS_ADDR=:$ACCESS_PORT ACCESS_DATA_DIR="$W/access-data" ACCESS_OPENBAO_URL=http://127.0.0.1:18200 \
    ACCESS_OPENBAO_ROLE_ID_FILE="$W/role-id" ACCESS_OPENBAO_SECRET_ID_FILE="$W/secret-id" \
    ACCESS_PLATFORM_HOSTS=node1.office.example.lan ACCESS_PLATFORM_DOMAINS=office.example.lan \
    ACCESS_HEADSCALE_URL=http://127.0.0.1:18080 ACCESS_HEADSCALE_API_KEY_FILE="$W/hs-api-key" \
    ACCESS_HEADSCALE_BASE_DOMAIN=ts.e2e.test ACCESS_DEVICE_URL=$DEVICE ACCESS_DEVICE_TOKEN=dev-svc-access-0000000000000012 \
    TOKENS_FILE="$ROOT/deploy/local/config/tokens.json" "$@" "$W/access" >>"$W/access.log" 2>&1 &
  ACCESS_PID=$!
  for _ in $(seq 1 50); do curl -sf "$ACCESS/readyz" >/dev/null && return 0; sleep 0.2; done
  fail "the access service is not ready"
}
stop_access() {
  kill "$ACCESS_PID"
  wait "$ACCESS_PID" 2>/dev/null || true
  ACCESS_PID=
}

scripts/local/stack-up.sh authz >/dev/null || { echo "authorization store not ready; run make stack-up"; exit 1; }
export AUTHZ_URL=http://localhost:18060

step "build the device and access services and the agent (with the release build's tags)"
(cd platform && go build -o "$W/device" ./cmd/device && go build -o "$W/access" ./cmd/access && go build -o "$W/registry" ./cmd/registry)
(cd edge && go build -tags "$(make -s -C "$ROOT" --no-print-directory edge-tags)" -o "$W/agent" ./cmd/agent)
ok "built in $W"

step "start OpenBao, Headscale (policy: the repository's, with the engineer as an administrator), the station's sshd"
python3 - "$ROOT/deploy/remote-access/headscale/acl.hujson" "$HEADSCALE_ACL" <<'PY'
import re, sys
src = open(sys.argv[1]).read()
out, n = re.subn(r'("group:platform-admins":\s*)\[\]', r'\1["e2e-admin@"]', src)
assert n == 1, "group:platform-admins not found"
open(sys.argv[2], "w").write(out)
PY
"${COMPOSE[@]}" build -q station-sshd
"${COMPOSE[@]}" up -d --force-recreate --wait openbao headscale station-sshd
"${COMPOSE[@]}" up -d --force-recreate engineer
for _ in $(seq 1 50); do ssh-keyscan -p "${STATION_SSH#*:}" 127.0.0.1 >/dev/null 2>&1 && break; sleep 0.2; done

step "configure OpenBao (station-admin role) and trust its client CA on the station"
bao_setup >"$W/bao-setup.log"
grep -q 'ssh-client-signer/roles/station-admin written' "$W/bao-setup.log" || fail "no station-admin role"
bao_setup print-approle >"$W/approle"
sed -n 's/^role_id=//p' "$W/approle" >"$W/role-id"
sed -n 's/^secret_id=//p' "$W/approle" >"$W/secret-id"
rm -f "$W/approle"
"${COMPOSE[@]}" exec -T openbao env BAO_ADDR=http://127.0.0.1:8200 BAO_TOKEN="$ROOT_TOKEN" \
  bao read -field=public_key ssh-client-signer/config/ca | "${COMPOSE[@]}" exec -T station-sshd sh -c 'cat > /etc/ssh/trusted-user-ca.pub'
"${COMPOSE[@]}" exec -T station-sshd cat /etc/ssh/ssh_host_ed25519_key.pub >"$W/station-host.pub"
ok "client CA installed; station host key $(ssh-keygen -lf "$W/station-host.pub" | awk '{print $2}')"

step "Headscale: an administrator user for the engineer, an API key for the access service"
hs users create e2e-admin >/dev/null
ADMIN_UID=$(hs users list -o json | python3 -c 'import json,sys; print([u["id"] for u in json.load(sys.stdin) if u["name"]=="e2e-admin"][0])')
(umask 077 && hs apikeys create -e 1h | tail -1 >"$W/hs-api-key")
[[ -s $W/hs-api-key ]] || fail "no API key"
hs preauthkeys create -u "$ADMIN_UID" -e 10m | tail -1 | "${COMPOSE[@]}" exec -T engineer sh -c 'umask 077; cat > /tmp/authkey'
eng up --login-server=http://127.0.0.1:18080 --auth-key=file:/tmp/authkey --hostname=engineer --timeout=60s >/dev/null
"${COMPOSE[@]}" exec -T engineer rm -f /tmp/authkey
ok "engineer joined as $(eng ip -4)"

step "start the device service, the access service and ST01's agent (remote access on)"
REGISTRY_ADDR=:18182 REGISTRY_DATA_DIR="$W/registry-data" TOKENS_FILE=$ROOT/deploy/local/config/tokens.json "$W/registry" >"$W/registry.log" 2>&1 &
PIDS+=($!)
for _ in $(seq 1 50); do curl -sf http://127.0.0.1:18182/readyz >/dev/null && break; sleep 0.2; done
export STATIONS_REGISTRY_URL=http://127.0.0.1:18182 STATIONS_REGISTRY_TOKEN=dev-svc-stations-reader-000000014
DEVICE_ADDR=:18185 DEVICE_STATE_FILE="$W/device.json" TOKENS_FILE="$ROOT/deploy/local/config/tokens.json" \
  "$W/device" >"$W/device.log" 2>&1 &
PIDS+=($!)
for _ in $(seq 1 50); do curl -sf "$DEVICE/healthz" >/dev/null && break; sleep 0.2; done
start_access
mkdir -p "$W/st01"
STATION_ID=ST01 DEVICE_TOKEN=$DEVICE_TOKEN DEVICE_URL=$DEVICE INGEST_URL=http://127.0.0.1:9 DATA_DIR="$W/st01" \
  AGENT_DRIVER=none AGENT_SOCKET=off AGENT_POLL=2s AGENT_REMOTE_ACCESS=on AGENT_ACCESS_URL=$ACCESS \
  AGENT_REMOTE_SSH_ADDR=$STATION_SSH AGENT_REMOTE_HOST_KEY="$W/station-host.pub" "$W/agent" >"$W/agent.log" 2>&1 &
PIDS+=($!)
for _ in $(seq 1 40); do [[ $(remote) == "off|||key" ]] && break; sleep 0.5; done
[[ $(remote) == "off|||key" ]] || fail "the agent does not report remote access off with its host key: $(remote)"
ok "agent reports remote access off and its host key"

step "1. an administrator asks for a session"
newkey engineer
code=$(api POST /v1/access/station-sessions dev-viewer-xz-0000000000000005 "$(session_request "$W/engineer.pub" "e2e: not an admin" 15)")
[[ $code == 403 ]] || fail "non-admin: status $code"
code=$(api POST /v1/access/station-sessions $ADMIN "$(session_request "$W/engineer.pub" "e2e: too long a session" 121)")
[[ $code == 400 ]] || fail "121 minutes: status $code"
code=$(api POST /v1/access/station-sessions $ADMIN "$(session_request "$W/engineer.pub" "e2e: check the digitiser" 15)")
[[ $code == 201 ]] || fail "session: status $code: $(cat "$W/resp")"
asked=$(date +%s)
SESSION=$(field session.id)
GRANT=$(field grant.id)
KEY_ID=$(field grant.key_id)
field certificate >"$W/engineer-cert.pub"
field known_hosts_line >"$W/known_hosts"
echo "session $SESSION, grant $GRANT, key ID \"$KEY_ID\", until $(field expires_at)"
echo "ssh command: $(field ssh_command)"
echo "known_hosts: $(cut -c1-60 "$W/known_hosts")..."
[[ $(field grant.target) == station:ST01 && $(field login) == kalstation && $(field hostname) == "$HOST" ]] ||
  fail "unexpected grant: $(cat "$W/resp")"
ssh-keygen -L -f "$W/engineer-cert.pub" | grep -A1 Principals: | grep -q kalstation || fail "certificate principal"
[[ $(awk '{print $2" "$3}' "$W/known_hosts") == "$(awk '{print $1" "$2}' "$W/station-host.pub")" ]] ||
  fail "known_hosts does not pin the station's host key"
grep -q "^$HOST,$HOST.ts.e2e.test " "$W/known_hosts" || fail "known_hosts names: $(cut -d' ' -f1 "$W/known_hosts")"
code=$(api POST /v1/access/station-sessions $ADMIN "$(session_request "$W/engineer.pub" "e2e: a second session" 15)")
[[ $code == 409 ]] || fail "a second active session: status $code"
code=$(api POST "/v1/access/station-sessions/$SESSION/join" $OTHER_DEVICE_TOKEN '{}')
[[ $code == 403 ]] || fail "another station's token joined: status $code"
ok "certificate for kalstation, host key pinned, a second session and another station's join refused"

wait_state connected 30
echo "connected $(($(date +%s) - asked)) s after the request"
[[ $(station_nodes) == "$HOST" ]] || fail "Headscale's station nodes: $(station_nodes)"
ok "the agent joined as $HOST, tagged tag:station"

out=
for _ in $(seq 1 10); do
  out=$(engineer_ssh engineer 2>"$W/ssh.err") && break
  sleep 2
done
[[ $out == *"(kalstation)"* ]] || { cat "$W/ssh.err" >&2; fail "ssh through the private network: $out"; }
echo "$out"
ok "the engineer logged in as kalstation through the private network (host key checked)"
for _ in $(seq 1 20); do
  "${COMPOSE[@]}" logs --no-log-prefix station-sshd >"$W/sshd.log" 2>&1
  grep -q "Accepted certificate ID \"$KEY_ID\"" "$W/sshd.log" && break
  sleep 0.2
done
grep "Accepted certificate ID \"$KEY_ID\"" "$W/sshd.log" | tail -1 || fail "sshd did not log key ID $KEY_ID"
grep -q 'remote access: connection opened' "$W/agent.log" || fail "the agent did not log the connection"
ok "sshd logged the key ID; the agent logged the forwarded connection"

step "2. End now"
code=$(api POST "/v1/access/station-sessions/$SESSION/end" $ADMIN)
[[ $code == 200 && $(field session.state) == ended ]] || fail "end: status $code: $(cat "$W/resp")"
wait_state off 20
[[ -z $(station_nodes) ]] || fail "node still in Headscale: $(station_nodes)"
[[ $(remote | cut -d'|' -f3) == "" ]] || fail "desired state still names a session"
ok "the agent left, its node is gone and the desired state is cleared"
if engineer_ssh engineer -o ConnectTimeout=8 >"$W/out" 2>&1; then fail "ssh still works after the end"; fi
ok "ssh through the private network fails"
code=$(api POST "/v1/access/station-sessions/$SESSION/join" $DEVICE_TOKEN '{}')
[[ $code == 409 ]] || fail "join after the end: status $code"
ok "joining the ended session: 409"
"${COMPOSE[@]}" exec -T station-sshd env ACCESS_URL="http://host.docker.internal:$ACCESS_PORT" \
  /usr/local/lib/kaldera/fetch-revoked-keys.sh >/dev/null || fail "the station cannot fetch the revocation list"
"${COMPOSE[@]}" exec -T station-sshd ssh-keygen -Q -l -f /etc/ssh/revoked_keys | grep -q "$GRANT" || fail "grant not revoked"
if ssh -F /dev/null -p "${STATION_SSH#*:}" -i "$W/engineer" -o CertificateFile="$W/engineer-cert.pub" -o IdentitiesOnly=yes \
  -o IdentityAgent=none -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
  kalstation@127.0.0.1 id >"$W/out" 2>&1; then fail "the revoked certificate still logs in at the station"; fi
ok "the certificate is revoked: refused even on the station's own address"

step "3. a session that runs out by itself (the access service restarted with sessions cut to 30 s)"
stop_access
start_access ACCESS_DEV_MAX_STATION_SESSION=30s
newkey engineer2
code=$(api POST /v1/access/station-sessions $ADMIN "$(session_request "$W/engineer2.pub" "e2e: a session left to run out" 5)")
[[ $code == 201 ]] || fail "session: status $code: $(cat "$W/resp")"
SESSION2=$(field session.id)
field certificate >"$W/engineer2-cert.pub"
field known_hosts_line >"$W/known_hosts"
until=$(field expires_at)
echo "session $SESSION2 until $until"
wait_state connected 30
out=
for _ in $(seq 1 10); do
  out=$(engineer_ssh engineer2 2>"$W/ssh.err") && break
  sleep 2
done
[[ $out == *"(kalstation)"* ]] || { cat "$W/ssh.err" >&2; fail "ssh in the second session: $out"; }
ok "logged in during the second session"
wait_state off 45
ok "the agent reported leaving at $(date -u +%H:%M:%S) (until $until, then the next heartbeat)"
for _ in $(seq 1 40); do
  code=$(api GET "/v1/access/station-sessions?station=ST01" $ADMIN)
  python3 -c 'import json,sys
s=[x for x in json.load(open(sys.argv[1]))["sessions"] if x["id"]==sys.argv[2]][0]
sys.exit(0 if s["state"]=="expired" and s["cleaned_at"] else 1)' "$W/resp" "$SESSION2" && break
  sleep 0.5
done
python3 -c 'import json,sys
s={x["id"]: x for x in json.load(open(sys.argv[1]))["sessions"]}
print("sessions:", ", ".join("%s %s" % (k, v["state"]) for k, v in s.items()))
sys.exit(0 if s[sys.argv[2]]["state"]=="expired" and s[sys.argv[2]]["cleaned_at"] else 1)' "$W/resp" "$SESSION2" ||
  fail "the expired session was not cleaned up"
[[ -z $(station_nodes) && $(remote | cut -d'|' -f3) == "" ]] || fail "after expiry: nodes '$(station_nodes)', $(remote)"
ok "expired by itself: desired state cleared and no node left"
code=$(api POST "/v1/access/station-sessions/$SESSION2/join" $DEVICE_TOKEN '{}')
[[ $code == 409 ]] || fail "join after expiry: status $code"
code=$(api GET "/v1/access/grants?target=station:ST01" $ADMIN)
python3 -c 'import json,sys; print("grants:", ", ".join("%s %s revoked=%s" % (g["id"], g["principal"], bool(g["revoked_at"])) for g in json.load(open(sys.argv[1]))["grants"]))' "$W/resp"

step "no secret in the logs"
for f in access device agent; do
  grep -qF -f "$W/hs-api-key" "$W/$f.log" && fail "the Headscale API key is in $f.log"
  grep -qE 'hskey-|tskey-' "$W/$f.log" && fail "a join key is in $f.log"
  grep -qF -f "$W/secret-id" "$W/$f.log" && fail "the AppRole secret is in $f.log"
done
ok "no API key, join key or AppRole secret in the services' or the agent's logs"
grep -E 'remote access: (joined|left|connection)' "$W/agent.log" | sed -E 's/^.*msg="([^"]*)".*$/\1/' | sort | uniq -c

echo
echo "e2e-station-access ok"
rm -rf "$W"
