#!/usr/bin/env bash
# Run the whole platform locally with live data, for the console and for demos.
#
#   scripts/local/demo.sh up      build everything and start it (keeps the database between runs)
#   scripts/local/demo.sh down    stop every demo process (the Docker stack keeps running; make stack-down stops it)
#
# Data: a simulated Scream! server publishes 18 seismic streams at 100 Hz; two gateways deliver them through
# ingest to the archive; FDSN web services and SeedLink serve them; a station agent sends telemetry. A simulated crater
# camera sends stills and clips through the same agent. RSAM and the spectral measures run live when SCI_PYTHON points
# to a Python with ObsPy, NumPy and SciPy.
#
# Console: http://localhost:5173, sign in as admin@kaldera.local / dev-admin-password-123, or as one of the people
# scripts/local/demo-access.py sets up. The second step's code: scripts/local/mfa-signin.py --code <email>.
# SeedLink: 127.0.0.1:18000. FDSN: http://localhost:8088/fdsnws/.
# Remote access (containers in project kaldera-demo): node1.office.example.lan is an sshd on 127.0.0.1:2232
# (ssh -p 2232 -o HostKeyAlias=node1.office.example.lan kaladmin@127.0.0.1); ST01's sessions are reached through the
# engineer container, an administrator on the private network:
#   ssh -o ProxyCommand='docker exec -i kaldera-demo-engineer-1 tailscale --socket=/tmp/tailscaled.sock nc %h %p' ...
set -uo pipefail
cd "$(dirname "$0")/../.."
ROOT=$(pwd)
D="$ROOT/.state/demo"
# The scientific Python (NumPy, SciPy, ObsPy, psycopg) for the analysis services, when one was set up there.
[[ -z ${SCI_PYTHON:-} && -x $ROOT/.state/sci/bin/python ]] && SCI_PYTHON="$ROOT/.state/sci/bin/python"
BIN="$ROOT/bin"
CONFIG="$ROOT/deploy/local/config"

down() {
  local pids="" p i alive
  for f in "$D"/*.pid; do
    [[ -f $f ]] || continue
    p=$(cat "$f")
    pids="$pids $p"
    kill "$p" 2>/dev/null
    rm -f "$f"
  done
  # Wait for them to let go of their ports, so an up right after does not find them taken.
  for i in $(seq 100); do
    alive=0
    for p in $pids; do kill -0 "$p" 2>/dev/null && alive=1; done
    [[ $alive == 0 ]] && break
    sleep 0.2
  done
  pkill -f "vite --port 5173" 2>/dev/null
  scripts/local/notebooks.sh down >/dev/null 2>&1 || true
  echo "demo stopped"
}

start() { # start name env... command...
  local name=$1 a port=""
  shift
  nohup env "$@" >"$D/logs/$name.log" 2>&1 &
  echo $! >"$D/$name.pid"
  # A platform service announces its HTTP address to health (its *_HTTP port, else its *_ADDR port) for the versions;
  # a worker given KALDERA_HEALTH_URL sends health its heartbeats instead, as in a cluster.
  [[ -d platform/cmd/$name || -f services/$name/service.yaml ]] || return 0
  for a in "$@"; do
    [[ $a == KALDERA_HEALTH_URL=* ]] && return 0
    [[ $a =~ ^[A-Z_]+_HTTP=.*:([0-9]+)$ ]] && port=${BASH_REMATCH[1]} && break
    [[ $a =~ ^[A-Z_]+_ADDR=.*:([0-9]+)$ ]] && port=${BASH_REMATCH[1]}
  done
  [[ -z $port ]] || echo "$name=http://127.0.0.1:$port" >>"$D/services"
}

demo_feeds() {
  local admin="Authorization: Bearer dev-admin-00000000000000000003"
  curl -sf -H "$admin" http://localhost:8096/v1/feeds | grep -q '"id"' && return
  curl -sf -X PUT -H "$admin" http://localhost:8096/v1/feeds/st01-crater -d '{"site_id":"site-st01","label":"Crater, live",
    "source_url":"rtsp://127.0.0.1:8554/sim/st01","username":"relay","password":"'"$1"'","transport":"tcp","sub_source_url":"rtsp://127.0.0.1:8554/sim/st01","hls":true}' >/dev/null
  curl -sf -X PUT -H "$admin" http://localhost:8096/v1/feeds/alpha-crater -d '{"site_id":"site-pos-alpha",
    "asset_id":"ast-cam-alpha","label":"Alpha crater view","source_url":"rtsp://127.0.0.1:8554/sim/alpha",
    "username":"relay","password":"'"$1"'","transport":"tcp"}' >/dev/null
  echo "live feeds set up: st01-crater, alpha-crater"
}

# iam_service_tokens signs in as the demo's administrator and has IAM issue the tokens the services list external apps
# with (service:apps-reader) and add to the audit trail with (service:audit-writer); they read the files on every
# request, so they may appear after the services start.
iam_service_tokens() {
  local tok i s
  for i in $(seq 30); do curl -sf http://localhost:8091/readyz >/dev/null && break; sleep 1; done
  tok=$(scripts/local/mfa-signin.py http://localhost:8091 \
    -d '{"email":"admin@kaldera.local","password":"dev-admin-password-123"}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
  [[ -n $tok ]] || { echo "service tokens not issued: IAM sign-in failed"; return; }
  for s in apps-reader audit-writer; do
    curl -sf -X POST -H "Authorization: Bearer $tok" http://localhost:8091/v1/service-tokens \
      -d '{"kind":"service","subject":"'"$s"'","ttl_hours":720}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p' >"$D/$s.token"
    [[ -s $D/$s.token ]] || echo "$s token not issued"
  done
}

# alarms_contacts gives every IAM user a Broadcast contact (email only) when no contact has their email yet, so the
# sample rota's escalation pages reach them.
alarms_contacts() {
  python3 - "$1" <<'PY'
import json, sys, urllib.request
tok = sys.argv[1]
def call(method, url, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Authorization": "Bearer " + tok, "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.load(r)
have = {e["address"].lower() for c in call("GET", "http://localhost:8114/v1/contacts")["contacts"] for e in c.get("emails") or []}
for u in call("GET", "http://localhost:8091/v1/users")["users"]:
    if u.get("disabled") or u["email"].lower() in have:
        continue
    call("POST", "http://localhost:8114/v1/contacts", {"display_name": u.get("display_name") or u["email"], "language": "en",
         "emails": [{"label": "work", "address": u["email"]}], "notes": "Sample contact for the demo's alarm rota.",
         "consent": {"email": {"status": "opted_in", "source": "written"}}})
    print("alarms: Broadcast contact for", u["email"])
PY
}

# Remote access's containers have their own project and ports, so the end-to-end tests' do not replace them.
AX="$D/access-net"
AS="$D/access-secrets"
ACCESS_DC=(env OPENBAO_PORT=18201 SSHD_PORT=2232 STATION_SSHD_PORT=2233 HEADSCALE_PORT=18081 HEADSCALE_STUN_PORT=13479
  "HEADSCALE_CONFIG=$AX/headscale.yaml" "HEADSCALE_ACL=$AX/acl.hujson"
  docker compose -p kaldera-demo -f deploy/local/docker-compose.yml --profile access --profile station-access)
BAO_EXEC=("${ACCESS_DC[@]}" exec -T -e BAO_ADDR=http://127.0.0.1:8200 -e "BAO_TOKEN=${BAO_DEV_ROOT_TOKEN:-kal-dev-root}"
  -e SSH_HOST_DOMAINS=office.example.lan openbao)
hs() { "${ACCESS_DC[@]}" exec -T headscale headscale "$@"; }
eng() { "${ACCESS_DC[@]}" exec -T engineer tailscale --socket=/tmp/tailscaled.sock "$@"; }
bearer() { printf 'Authorization: Bearer %s\n' "$(cat "$1")"; }

# remote_access_up starts and configures OpenBao, Headscale and the demo's SSH servers, keeping what is already set
# up. It sets ACCESS_BAO when OpenBao signs and ACCESS_HS when station sessions can run.
remote_access_up() {
  ACCESS_BAO="" ACCESS_HS=""
  local log="$D/logs/access-setup.log" ca hostca fp
  if ! docker info >/dev/null 2>&1; then
    echo "remote access off: Docker is not running, so OpenBao and Headscale are not (the access service reports it)"
    return
  fi
  mkdir -p "$AX" && (umask 077 && mkdir -p "$AS")
  sed 's/18080/18081/g; s/13478/13479/g; s/ts\.e2e\.test/ts.demo.test/' deploy/local/headscale/config.yaml >"$AX/headscale.yaml"
  sed 's/"group:platform-admins": \[\]/"group:platform-admins": ["demo-admin@"]/' \
    deploy/remote-access/headscale/acl.hujson >"$AX/acl.hujson"
  cat >"$AX/targets.json" <<'EOF'
[{"id":"platform-servers","label":"Platform servers","hosts":["node1.office.example.lan"],"domains":["office.example.lan"],
  "note":"Demo: node1 is a container on this machine, ssh -p 2232 -o HostKeyAlias=node1.office.example.lan kaladmin@127.0.0.1"}]
EOF
  if ! "${ACCESS_DC[@]}" up -d --wait openbao sshd >"$log" 2>&1 || ! "${BAO_EXEC[@]}" sh /setup/ssh-setup.sh >>"$log" 2>&1; then
    echo "remote access off: OpenBao did not start or could not be set up ($log)"
    return
  fi
  if ! [[ -s $AS/secret-id ]] || ! curl -sf -o /dev/null -X POST http://127.0.0.1:18201/v1/auth/approle/login \
    --data @<(printf '{"role_id":"%s","secret_id":"%s"}' "$(cat "$AS/role-id")" "$(cat "$AS/secret-id")"); then
    (umask 077
      "${BAO_EXEC[@]}" sh /setup/ssh-setup.sh print-approle >"$AS/approle" 2>>"$log"
      sed -n 's/^role_id=//p' "$AS/approle" >"$AS/role-id"
      sed -n 's/^secret_id=//p' "$AS/approle" >"$AS/secret-id"
      rm -f "$AS/approle")
  fi
  ca=$("${BAO_EXEC[@]}" bao read -field=public_key ssh-client-signer/config/ca)
  hostca=$("${BAO_EXEC[@]}" bao read -field=public_key ssh-host-signer/config/ca)
  [[ -s $AS/secret-id && -n $ca && -n $hostca ]] || { echo "remote access off: OpenBao set-up incomplete ($log)"; return; }
  ACCESS_BAO=1
  printf '%s\n' "$ca" | "${ACCESS_DC[@]}" exec -T sshd sh -c 'cat > /etc/ssh/trusted-user-ca.pub'
  # node1's host certificate, signed again only when OpenBao has a new host CA (dev mode keeps nothing across restarts).
  fp=$(printf '%s\n' "$hostca" | ssh-keygen -lf - | awk '{print $2}')
  if ! "${ACCESS_DC[@]}" exec -T sshd cat /etc/ssh/ssh_host_ed25519_key-cert.pub 2>/dev/null | ssh-keygen -Lf - 2>/dev/null |
    grep -qF "Signing CA: ED25519 $fp"; then
    "${ACCESS_DC[@]}" exec -T sshd cat /etc/ssh/ssh_host_ed25519_key.pub >"$AX/node1-host.pub"
    "${BAO_EXEC[@]}" sh /setup/ssh-setup.sh sign-host /dev/stdin node1.office.example.lan <"$AX/node1-host.pub" |
      "${ACCESS_DC[@]}" exec -T sshd sh -c 'cat > /etc/ssh/ssh_host_ed25519_key-cert.pub'
    "${ACCESS_DC[@]}" restart sshd >>"$log" 2>&1
  fi

  if ! "${ACCESS_DC[@]}" up -d --wait headscale station-sshd >>"$log" 2>&1; then
    echo "station sessions off: Headscale or ST01's sshd did not start ($log)"
    return
  fi
  printf '%s\n' "$ca" | "${ACCESS_DC[@]}" exec -T station-sshd sh -c 'cat > /etc/ssh/trusted-user-ca.pub'
  "${ACCESS_DC[@]}" exec -T station-sshd cat /etc/ssh/ssh_host_ed25519_key.pub >"$AX/st01-host.pub"
  if ! [[ -s $AS/hs-api-key ]] || ! curl -sf -o /dev/null -H @<(bearer "$AS/hs-api-key") http://127.0.0.1:18081/api/v1/user; then
    (umask 077 && hs apikeys create -e 90d 2>>"$log" | tail -1 >"$AS/hs-api-key")
  fi
  hs users list -o json 2>/dev/null | grep -q '"demo-admin"' || hs users create demo-admin >>"$log" 2>&1
  if ! eng ip -4 >/dev/null 2>&1; then
    local uid
    uid=$(hs users list -o json | python3 -c 'import json,sys; print([u["id"] for u in json.load(sys.stdin) if u["name"]=="demo-admin"][0])')
    "${ACCESS_DC[@]}" up -d --force-recreate engineer >>"$log" 2>&1
    hs preauthkeys create -u "$uid" -e 10m 2>>"$log" | tail -1 |
      "${ACCESS_DC[@]}" exec -T engineer sh -c 'umask 077; cat > /tmp/authkey'
    eng up --login-server=http://127.0.0.1:18081 --auth-key=file:/tmp/authkey --hostname=engineer --timeout=60s >>"$log" 2>&1
    "${ACCESS_DC[@]}" exec -T engineer rm -f /tmp/authkey
    eng ip -4 >/dev/null 2>&1 || echo "remote access: the engineer container did not join the private network ($log)"
  fi
  if [[ -s $AS/hs-api-key && -s $AX/st01-host.pub ]]; then
    ACCESS_HS=http://127.0.0.1:18081
  else
    echo "station sessions off: no Headscale API key or ST01 host key ($log)"
  fi
}

remote_access_down() {
  docker info >/dev/null 2>&1 && "${ACCESS_DC[@]}" stop >/dev/null 2>&1
}

up() {
  down >/dev/null
  mkdir -p "$D/logs" "$BIN"
  : >"$D/services"
  for n in ingest projector dataapi device registry iam wavearchive fdsnws seedlink qc health events live fleet logs access planner broadcast twin aviation lahar obslog alarms gas assistant; do
    (cd platform && go build -o "$BIN/$n" "./cmd/$n") || exit 1
  done
  for n in agent gateway screamsim camsim; do
    (cd edge && go build -o "$BIN/$n" "./cmd/$n") || exit 1
  done
  # The stack's start-up also seeds OpenFGA with the grants of the demo's administrator and principals.
  ./scripts/local/stack-up.sh >/dev/null || { echo "dependencies failed to start"; exit 1; }
  export AUTHZ_URL=http://localhost:18060

  export TOKENS_FILE=deploy/local/config/tokens.json
  export KAFKA_BROKERS=localhost:9092
  export CLICKHOUSE_URL=http://localhost:18123 CLICKHOUSE_USER=kaldera CLICKHOUSE_PASSWORD=kaldera-dev
  # Device, ingest and the data API read the stations from the registry (seeded from network.json).
  export STATIONS_REGISTRY_URL=http://localhost:8082 STATIONS_REGISTRY_TOKEN=dev-svc-stations-reader-000000014
  # Ingest, the data API, FDSN, QC and health follow the registry's stream inventory (seeded from inventory.json).
  export INVENTORY_REGISTRY_URL=http://localhost:8082 INVENTORY_REGISTRY_TOKEN=dev-svc-stations-reader-000000014
  # Every service refuses revoked IAM service tokens, as in production (deploy/k8s/base/kustomization.yaml).
  export AUTH_REVOCATIONS_URL=http://localhost:8091/v1/revocations
  # Only IAM holds the private key; services verify with the public keys file and the keys IAM publishes.
  export SIGNING_PUBLIC_KEYS_FILE=deploy/local/config/iam-signing-public.json AUTH_KEYS_URL=http://localhost:8091/v1/keys
  # Tokens exchanged for external apps are narrowed to what IAM approved for them, as in production.
  export AUTHZ_APPS_URL=http://localhost:8091 AUTHZ_APPS_TOKEN_FILE="$D/apps-reader.token"
  # Every change made through a service reaches the audit trail, as in production.
  export AUDIT_URL=http://localhost:8091 AUDIT_TOKEN_FILE="$D/audit-writer.token"
  # Second factors: TOTP secrets are sealed with a key kept in .state; passkeys work on the console at localhost.
  [[ -s $D/iam-mfa.key ]] || (umask 077 && openssl rand -hex 32 >"$D/iam-mfa.key")
  start iam IAM_ADDR=:8091 "IAM_DATABASE_URL=postgres://iam:iam-dev@localhost:15432/iam?sslmode=disable" \
    IAM_SIGNING_PRIVATE_KEY_FILE=deploy/local/config/iam-signing-ed25519.key IAM_BOOTSTRAP_EMAIL=admin@kaldera.local \
    IAM_BOOTSTRAP_PASSWORD=dev-admin-password-123 "IAM_MFA_KEY_FILE=$D/iam-mfa.key" IAM_WEBAUTHN_RP_ID=localhost \
    IAM_WEBAUTHN_ORIGINS=http://localhost:5173 "$BIN/iam"
  iam_service_tokens
  # Demo only: videos are accepted without metadata removal, so the gallery can be tried with a clip.
  # Production keeps refusing them until removal exists.
  start registry REGISTRY_ADDR=:8082 "REGISTRY_DATA_DIR=$D/registry" REGISTRY_ALLOW_UNSANITISED_VIDEO=true "$BIN/registry"
  for _ in $(seq 30); do curl -sf http://localhost:8082/readyz >/dev/null && break; sleep 1; done
  start device DEVICE_ADDR=:8084 "DEVICE_STATE_FILE=$D/device.json" "$BIN/device"
  start ingest INGEST_ADDR=:8081 SEGMENTS_DIR="$D/segments" SEGMENTS_COLD_DIR="$D/segments-cold" "$BIN/ingest"
  start projector PROJECTOR_ADDR=:8086 "$BIN/projector"
  start dataapi DATAAPI_ADDR=:8085 SEGMENTS_DIR="$D/segments" SEGMENTS_COLD_DIR="$D/segments-cold" "$BIN/dataapi"
  start wavearchive WAVEARCHIVE_ADDR=:8087 "ARCHIVE_DIR=$D/archive" "$BIN/wavearchive"
  start fdsnws FDSNWS_ADDR=:8088 "ARCHIVE_DIR=$D/archive" EVENTS_URL=http://localhost:8099 "$BIN/fdsnws"
  start seedlink SEEDLINK_ADDR=127.0.0.1:18000 SEEDLINK_HTTP=:8089 "$BIN/seedlink"
  # QC reads the archive for the noise backfill as service:qc; its token is issued once IAM is up (below).
  start qc QC_ADDR=:8098 "QC_DATABASE_URL=postgres://qc:qc-dev@localhost:15432/qc?sslmode=disable" \
    QC_FDSNWS_URL=http://localhost:8088 "QC_SERVICE_TOKEN_FILE=$D/qc.token" "$BIN/qc"
  start events EVENTS_ADDR=:8099 "EVENTS_DATABASE_URL=postgres://events:events-dev@localhost:15432/events?sslmode=disable" \
    "$BIN/events"
  start screamsim "$BIN/screamsim" serve -listen 127.0.0.1:15670 -streams "$CONFIG/sim-streams.json" \
    -state "$D/sim-state.json" -skip-live 0.01 -signal volcanic -repeaters 3 -inventory deploy/local/config/inventory.json
  sleep 2
  start gateway-a GATEWAY_TOKEN=dev-gateway-a-00000000000000000a "GATEWAY_DATA_DIR=$D/gw-a" "$BIN/gateway" -config "$CONFIG/gw-dev-a.json"
  start gateway-b GATEWAY_TOKEN=dev-gateway-b-00000000000000000b "GATEWAY_DATA_DIR=$D/gw-b" "$BIN/gateway" -config "$CONFIG/gw-dev-b.json"
  # A simulated GNSS receiver: writes last hour's RINEX file into a directory ST01's agent collects.
  mkdir -p "$D/rinex"
  # Simulated cameras: ST01's agent fetches stills and uploads clips (need ffmpeg); live streams publish to the
  # relay's sim/ paths, standing in for cameras' own RTSP servers.
  local RELAY_PW=dev-relay-password-00000000001
  mkdir -p "$D/live" && printf dev-svc-live-00000000000000000018 >"$D/live/service.token"
  start live LIVE_ADDR=:8096 "LIVE_DATA_DIR=$D/live" "LIVE_SECRET_KEY_FILE=$D/live/secret.key" LIVE_RELAY_USER=relay \
    "LIVE_RELAY_PASSWORD=$RELAY_PW" LIVE_HOOK_KEY=dev-live-hook-key-00000000000001 REGISTRY_URL=http://localhost:8082 \
    "LIVE_SERVICE_TOKEN_FILE=$D/live/service.token" LIVE_DEVICE_URL=http://localhost:8084 LIVE_EVENTS_URL=http://localhost:8099 \
    LIVE_ALARMS_URL=http://localhost:8119 LIVE_RETENTION_FILE="$CONFIG/camera-retention.json" SEGMENTS_DIR="$D/segments" \
    SEGMENTS_COLD_DIR="$D/segments-cold" "$BIN/live"
  local LIVE=""
  if command -v mediamtx >/dev/null; then
    start mediamtx mediamtx "$CONFIG/mediamtx.yml"
    LIVE="rtsp://relay:$RELAY_PW@127.0.0.1:8554/sim"
  else
    echo "live video not started: install MediaMTX (brew install mediamtx)"
  fi
  start camsim "$BIN/camsim" -listen 127.0.0.1:15680 -label ST01 -clips "$D/clips" -clip-every 5m ${LIVE:+-live "$LIVE/st01"}
  [[ -n $LIVE ]] && start camsim-alpha "$BIN/camsim" -listen 127.0.0.1:15681 -label ALPHA -live "$LIVE/alpha"
  # ST01's video: with the relay and ffmpeg, the agent records the simulated camera into a rolling buffer and uploads
  # only requested clips; otherwise it uploads camsim's time-lapse clips as they are written.
  local ST01_REC=() VIDEO_COL=',
 {"sid":"FDSN:XX_ST01_CM_Y_V_V","dir":"'"$D"'/clips","patterns":["*.mp4"],"timing":"name","period":300000000000,
  "stable_after":5000000000,"remove":true,"content_type":"video/mp4"}'
  if [[ -n $LIVE ]] && command -v ffmpeg >/dev/null; then
    VIDEO_COL=""
    printf '[{"sid":"FDSN:XX_ST01_CM_Y_V_V","dir":"%s","record":{"url":"%s","segment":"60s"},"keep":"6h","max_bytes":2000000000}]\n' \
      "$D/rec-st01" "$LIVE/st01" >"$D/recordings.json"
    ST01_REC=(AGENT_RECORDINGS="$D/recordings.json" AGENT_VIDEO_RATE=4Mbit)
  fi
  cat >"$D/segments.json" <<EOF
[{"sid":"FDSN:XX_ST01_GN_R_Y_X","dir":"$D/rinex","stable_after":5000000000},
 {"sid":"FDSN:XX_ST01_CM_Y_I_V","dir":"$D/spool-visible","snapshot":{"url":"http://127.0.0.1:15680/snapshot.jpg","every":30000000000}},
 {"sid":"FDSN:XX_ST01_CM_Y_I_T","dir":"$D/spool-thermal","snapshot":{"url":"http://127.0.0.1:15680/snapshot.jpg?view=thermal","every":60000000000}}$VIDEO_COL]
EOF
  start gnss-sim bash -c 'while true; do
      for h in 1 2 3; do
        t=$(date -u -v-${h}H +%Y%j%H00 2>/dev/null || date -u -d "-$h hour" +%Y%j%H00)
        f="'"$D"'/rinex/ST0100IDN_R_${t}_01H_30S_MO.rnx"
        [ -f "$f" ] || printf "     3.04           OBSERVATION DATA    M                   RINEX VERSION / TYPE\n                                                            END OF HEADER\n> simulated hour %s\n" "$t" >"$f"
      done
      sleep 60
    done'
  # Agent updates: a development release key (the private half signs demo releases with `fleet release sign`), the
  # fleet service, and ST01's agent trusting the key and checking for updates every 30 s.
  [[ -f $D/release.key ]] || "$BIN/fleet" release keygen -out "$D/release.key" | tail -1 >"$D/release.pub"
  start fleet FLEET_ADDR=:8100 "FLEET_DATA_DIR=$D/fleet" "FLEET_RELEASE_KEYS=$D/release.pub" FLEET_DEVICE_URL=http://localhost:8084 \
    FLEET_DEVICE_TOKEN=dev-svc-fleet-00000000000000011 "$BIN/fleet"
  # Remote access: ST01's sessions forward to the station-sshd container when Headscale runs.
  remote_access_up
  # Notebooks: the hub on :8000, once its images were built (scripts/local/notebooks.sh up builds them).
  if docker image inspect kaldera-local-notebook >/dev/null 2>&1; then
    scripts/local/notebooks.sh up >"$D/logs/notebooks.log" 2>&1 || echo "notebooks not started: $D/logs/notebooks.log"
  fi
  local ST01_REMOTE=(AGENT_REMOTE_ACCESS=off)
  [[ -n $ACCESS_HS ]] && ST01_REMOTE=(AGENT_REMOTE_ACCESS=on AGENT_ACCESS_URL=http://localhost:8108
    AGENT_REMOTE_SSH_ADDR=127.0.0.1:2233 "AGENT_REMOTE_HOST_KEY=$AX/st01-host.pub")
  # ST01 also sends its warnings (and full logs on request) to the logs service, started below.
  start agent-st01 FLEET_URL=http://localhost:8100 "AGENT_RELEASE_KEYS=$D/release.pub" AGENT_POLL=30s AGENT_SEGMENTS="$D/segments.json" STATION_ID=ST01 DEVICE_TOKEN=dev-device-ST01-0000000000000001 INGEST_URL=http://localhost:8081 \
    DEVICE_URL=http://localhost:8084 AGENT_LOGS_URL=http://localhost:8103 "DATA_DIR=$D/st01" "${ST01_REMOTE[@]}" ${ST01_REC[@]+"${ST01_REC[@]}"} "$BIN/agent"
  if [[ -n "${SCI_PYTHON:-}" ]]; then
    start rsam KALDERA_TOKEN=dev-app-rsam-00000000000000005 KALDERA_PRODUCER=rsam KALDERA_FDSN_URL=http://localhost:8088 \
      KALDERA_INGEST_URL=http://localhost:8081 KALDERA_EVENTS_URL=http://localhost:8099 KALDERA_HEALTH_URL=http://localhost:8095 "RSAM_STATE=$D/rsam.json" RSAM_HTTP=127.0.0.1:8105 "$SCI_PYTHON" \
      services/rsam/app.py
    # SSAM bands, Frequency Index and DSAR per station.
    start spectral KALDERA_TOKEN=dev-app-spectral-000000000000009 KALDERA_PRODUCER=spectral \
      KALDERA_FDSN_URL=http://localhost:8088 KALDERA_INGEST_URL=http://localhost:8081 KALDERA_EVENTS_URL=http://localhost:8099 \
      KALDERA_HEALTH_URL=http://localhost:8095 "SPECTRAL_STATE=$D/spectral.json" SPECTRAL_HTTP=127.0.0.1:8104 "$SCI_PYTHON" services/spectral/app.py
    # Amplitudes, magnitude and energy for each event; automatic detection from SeedLink.
    start magnitude KALDERA_TOKEN=dev-app-magnitude-0000000000006 KALDERA_FDSN_URL=http://localhost:8088 \
      KALDERA_EVENTS_URL=http://localhost:8099 KALDERA_HEALTH_URL=http://localhost:8095 MAGNITUDE_HTTP=127.0.0.1:8110 "$SCI_PYTHON" services/magnitude/app.py
    # A suggested type for each new or re-picked event.
    start classifier KALDERA_TOKEN=dev-app-classifier-000000000010 KALDERA_FDSN_URL=http://localhost:8088 \
      KALDERA_EVENTS_URL=http://localhost:8099 CLASSIFIER_HTTP=127.0.0.1:8106 CLASSIFIER_IAM_URL=http://localhost:8091 "$SCI_PYTHON" services/classifier/app.py
    start detector DETECTOR_HTTP=127.0.0.1:8109 KALDERA_TOKEN=dev-app-detector-00000000000007 KALDERA_FDSN_URL=http://localhost:8088 \
      KALDERA_EVENTS_URL=http://localhost:8099 KALDERA_HEALTH_URL=http://localhost:8095 KALDERA_ALARMS_URL=http://localhost:8119 DETECTOR_SEEDLINK=127.0.0.1:18000 "$SCI_PYTHON" services/detector/app.py
    # Hypocentres from the picks: NonLinLoc in the layered model (make location-tools builds it); an analyst's trial
    # locations and the console's relocation runs on :8102.
    [[ -x $BIN/location-tools/NLLoc ]] || echo "locator: NonLinLoc not built (make location-tools): events will not be located"
    start locator KALDERA_TOKEN=dev-app-locator-0000000000000008 KALDERA_FDSN_URL=http://localhost:8088 \
      KALDERA_EVENTS_URL=http://localhost:8099 LOCATOR_HTTP=127.0.0.1:8102 LOCATOR_IAM_URL=http://localhost:8091 \
      "LOCATOR_TOOLS=$BIN/location-tools" "LOCATOR_DATA=$D/locator" "$SCI_PYTHON" services/locator/app.py
    # PhaseNet as a second detector; postponed, so only with MLPICKER=1 (and SeisBench installed).
    if [[ "${MLPICKER:-0}" == 1 ]] && "$SCI_PYTHON" -c "import seisbench" 2>/dev/null; then
      start mlpicker KALDERA_TOKEN=dev-app-mlpicker-0000000000013 KALDERA_FDSN_URL=http://localhost:8088 \
        KALDERA_EVENTS_URL=http://localhost:8099 KALDERA_HEALTH_URL=http://localhost:8095 MLPICKER_SEEDLINK=127.0.0.1:18000 "$SCI_PYTHON" services/mlpicker/app.py
    fi
  else
    echo "RSAM, spectral, magnitude, classifier and detector not started: set SCI_PYTHON to a Python with ObsPy, NumPy, SciPy and scikit-learn"
  fi
  # Storage sizes PostgreSQL as the iam role, which owns the dev container; production uses a pg_monitor role.
  start health HEALTH_ADDR=:8095 HEALTH_IAM_URL=http://localhost:8091 HEALTH_TOKEN=dev-service-health-0000000000011 \
    "HEALTH_DATABASE_URL=postgres://health:health-dev@localhost:15432/health?sslmode=disable" \
    "HEALTH_SERVICES=ingest=http://localhost:8081,wavearchive=http://localhost:8087,fdsnws=http://localhost:8088,seedlink=http://localhost:8089,qc=http://localhost:8098" \
    HEALTH_INGEST_URL=http://localhost:8081 HEALTH_ARCHIVE_URL=http://localhost:8087 HEALTH_REGISTRY_URL=http://localhost:8082 \
    HEALTH_FLEET_URL=http://localhost:8084 HEALTH_QC_URL=http://localhost:8098 HEALTH_DATA_URL=http://localhost:8085 HEALTH_LIVE_URL=http://localhost:8096 \
    "HEALTH_GATEWAY_URLS=gw-dev-a=http://127.0.0.1:8092,gw-dev-b=http://127.0.0.1:8093" \
    "HEALTH_VERSION_SERVICES_FILE=$D/services" \
    "STORAGE_POSTGRES_URL=postgres://iam:iam-dev@localhost:15432/iam?sslmode=disable" "$BIN/health"
  start logs LOGS_ADDR=:8103 LOKI_URL=http://localhost:3100 "$BIN/logs"
  # The work plan, with the demo's tasks, plans and maintenance (planner seed keeps what exists). Its own token
  # (service:planner, issued by IAM) reads the registry and asks IAM who holds roles on the platform.
  local PLANNER_DB="postgres://planner:planner-dev@localhost:15432/planner?sslmode=disable" admin_tok
  admin_tok=$(scripts/local/mfa-signin.py http://localhost:8091 \
    -d '{"email":"admin@kaldera.local","password":"dev-admin-password-123"}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
  curl -sf -X POST -H "Authorization: Bearer $admin_tok" http://localhost:8091/v1/service-tokens \
    -d '{"kind":"service","subject":"planner","ttl_hours":720}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p' >"$D/planner.token"
  [[ -s $D/planner.token ]] || echo "planner token not issued: stations and equipment will not be checked"
  PLANNER_DATABASE_URL=$PLANNER_DB "$BIN/planner" seed >"$D/logs/planner-seed.log" 2>&1 || echo "planner seed failed: $D/logs/planner-seed.log"
  start planner PLANNER_ADDR=:8112 "PLANNER_DATABASE_URL=$PLANNER_DB" PLANNER_REGISTRY_URL=http://localhost:8082 \
    PLANNER_IAM_URL=http://localhost:8091 "PLANNER_SERVICE_TOKEN_FILE=$D/planner.token" PLANNER_JOBS_EVERY=5m "$BIN/planner"
  # Broadcast: contacts, templates and broadcasts (broadcast seed keeps what exists). Every channel is simulated, so
  # no message leaves the demo; secrets written in the console are sealed with a key kept in .state, and simulated
  # replies can be posted to /v1/webhooks/simulated signed with broadcast-webhook.secret (scripts/e2e/broadcast.sh).
  local BROADCAST_DB="postgres://broadcast:broadcast-dev@localhost:15432/broadcast?sslmode=disable"
  [[ -s $D/broadcast-secrets.key ]] || (umask 077 && openssl rand -hex 32 >"$D/broadcast-secrets.key")
  [[ -s $D/broadcast-webhook.secret ]] || (umask 077 && openssl rand -hex 24 >"$D/broadcast-webhook.secret")
  BROADCAST_DATABASE_URL=$BROADCAST_DB "$BIN/broadcast" seed >"$D/logs/broadcast-seed.log" 2>&1 || echo "broadcast seed failed: $D/logs/broadcast-seed.log"
  start broadcast BROADCAST_ADDR=:8114 "BROADCAST_DATABASE_URL=$BROADCAST_DB" "BROADCAST_SECRETS_KEY_FILE=$D/broadcast-secrets.key" \
    "BROADCAST_WEBHOOK_SECRET_FILE=$D/broadcast-webhook.secret" "$BIN/broadcast"
  # The digital twin: polls the registry, device, QC, health, the Planner and the events service as service:twin
  # every 15 s and keeps its history in PostgreSQL. The volcano twin also reads deformation (which asks IAM, so the
  # twin's token is issued by IAM) and the RSAM and spectral series.
  curl -sf -X POST -H "Authorization: Bearer $admin_tok" http://localhost:8091/v1/service-tokens \
    -d '{"kind":"service","subject":"twin","ttl_hours":720}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p' >"$D/twin.token"
  local TWIN_TOKEN_ENV=("TWIN_SERVICE_TOKEN_FILE=$D/twin.token")
  [[ -s $D/twin.token ]] || TWIN_TOKEN_ENV=(TWIN_TOKEN=dev-svc-twin-00000000000000000016)
  start twin TWIN_ADDR=:8115 "TWIN_DATABASE_URL=postgres://twin:twin-dev@localhost:15432/twin?sslmode=disable" \
    TWIN_REGISTRY_URL=http://localhost:8082 TWIN_DEVICE_URL=http://localhost:8084 TWIN_QC_URL=http://localhost:8098 \
    TWIN_HEALTH_URL=http://localhost:8095 TWIN_PLANNER_URL=http://localhost:8112 TWIN_EVENTS_URL=http://localhost:8099 \
    TWIN_DEFORMATION_URL=http://localhost:8113 TWIN_FDSNWS_URL=http://localhost:8088 TWIN_THERMAL_URL=http://localhost:8125 "${TWIN_TOKEN_ENV[@]}" \
    TWIN_POLL_EVERY=15s TWIN_FORECAST_EVERY=5m "$BIN/twin"
  # Aviation notices (VONA): its own token (service:aviation, issued by IAM) emails notices through Broadcast and
  # reads the registry's first volcano for the sample notices (aviation seed keeps what exists).
  local AVIATION_DB="postgres://aviation:aviation-dev@localhost:15432/aviation?sslmode=disable"
  curl -sf -X POST -H "Authorization: Bearer $admin_tok" http://localhost:8091/v1/service-tokens \
    -d '{"kind":"service","subject":"aviation","ttl_hours":720}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p' >"$D/aviation.token"
  [[ -s $D/aviation.token ]] || echo "aviation token not issued: notices will not be emailed"
  AVIATION_DATABASE_URL=$AVIATION_DB AVIATION_REGISTRY_URL=http://localhost:8082 AVIATION_TOKEN_FILE="$D/aviation.token" \
    "$BIN/aviation" seed >"$D/logs/aviation-seed.log" 2>&1 || echo "aviation seed failed: $D/logs/aviation-seed.log"
  start aviation AVIATION_ADDR=:8117 "AVIATION_DATABASE_URL=$AVIATION_DB" AVIATION_BROADCAST_URL=http://localhost:8114 \
    "AVIATION_TOKEN_FILE=$D/aviation.token" "$BIN/aviation"
  # Lahar and rain: the sample rivers, gauges and detectors (lahar seed writes them when none exist) with simulated
  # readings, since the demo has no rain gauges or flow monitors. Its own token (service:lahar, issued by IAM) copies
  # the telemetry of gauges and detectors that name a station.
  local LAHAR_DB="postgres://lahar:lahar-dev@localhost:15432/lahar?sslmode=disable"
  curl -sf -X POST -H "Authorization: Bearer $admin_tok" http://localhost:8091/v1/service-tokens \
    -d '{"kind":"service","subject":"lahar","ttl_hours":720}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p' >"$D/lahar.token"
  LAHAR_DATABASE_URL=$LAHAR_DB "$BIN/lahar" seed >"$D/logs/lahar-seed.log" 2>&1 || echo "lahar seed failed: $D/logs/lahar-seed.log"
  start lahar LAHAR_ADDR=:8116 "LAHAR_DATABASE_URL=$LAHAR_DB" LAHAR_SEASON_START_MONTH=11 LAHAR_SIMULATE=true \
    LAHAR_DATA_URL=http://localhost:8085 "LAHAR_SERVICE_TOKEN_FILE=$D/lahar.token" "$BIN/lahar"
  # Gas geochemistry: sample instruments and campaigns, with simulated scans and readings.
  local GAS_DB="postgres://gas:gas-dev@localhost:15432/gas?sslmode=disable"
  curl -sf -X POST -H "Authorization: Bearer $admin_tok" http://localhost:8091/v1/service-tokens \
    -d '{"kind":"service","subject":"gas","ttl_hours":720}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p' >"$D/gas.token"
  curl -sf -X POST -H "Authorization: Bearer $admin_tok" http://localhost:8091/v1/service-tokens \
    -d '{"kind":"service","subject":"qc","ttl_hours":720}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p' >"$D/qc.token"
  GAS_DATABASE_URL=$GAS_DB "$BIN/gas" seed >"$D/logs/gas-seed.log" 2>&1 || echo "gas seed failed: $D/logs/gas-seed.log"
  start gas GAS_ADDR=:8120 "GAS_DATABASE_URL=$GAS_DB" GAS_SIMULATE=true GAS_EVALUATE_EVERY=10s \
    GAS_EVENTS_URL=http://localhost:8099 GAS_FDSNWS_URL=http://localhost:8088 GAS_REGISTRY_URL=http://localhost:8082 \
    GAS_DEFORMATION_URL=http://localhost:8113 "GAS_SERVICE_TOKEN_FILE=$D/gas.token" "$BIN/gas"
  # Sample state of health for the 14 days before the stations' first readings, so the twin can forecast (ST04's
  # battery declines). Runs in the background once the stations report; does nothing when history already exists.
  SOH_SEED_DECLINING=ST04 nohup python3 scripts/local/seed-soh-history.py >"$D/logs/soh-seed.log" 2>&1 &
  # Ground deformation: the demo has no real GNSS data, so its daily solutions, tilt and EDM campaigns are simulated
  # (flagged as such); PRIDE PPP-AR runs only where RINEX and a product mirror exist.
  local DPY=${SCI_PYTHON:-python3}
  if "$DPY" -c "import numpy, scipy, psycopg" 2>/dev/null; then
    start deformation DEFORMATION_ADDR=:8113 \
      "DEFORMATION_DATABASE_URL=postgres://deformation:deformation-dev@localhost:15432/deformation?sslmode=disable" \
      DEFORMATION_SEED=deploy/local/config/deformation.json DEFORMATION_SOURCE=simulation \
      DEFORMATION_IAM_URL=http://localhost:8091 KALDERA_TOKEN=dev-svc-deformation-0000000000015 \
      KALDERA_DATA_URL=http://localhost:8085 KALDERA_REGISTRY_URL=http://localhost:8082 SHUTDOWN_DRAIN_DELAY=1 \
      "$DPY" services/deformation/app.py serve
  else
    echo "deformation not started: set SCI_PYTHON to a Python with NumPy, SciPy and psycopg (services/deformation)"
  fi
  # Waveform similarity: multiplet families of the located events and template matching, as service:similarity.
  if [[ -n "${SCI_PYTHON:-}" ]]; then
    curl -sf -X POST -H "Authorization: Bearer $admin_tok" http://localhost:8091/v1/service-tokens \
      -d '{"kind":"service","subject":"similarity","ttl_hours":720}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p' >"$D/similarity.token"
    start similarity SIMILARITY_ADDR=:8121 \
      "SIMILARITY_DATABASE_URL=postgres://similarity:similarity-dev@localhost:15432/similarity?sslmode=disable" \
      SIMILARITY_IAM_URL=http://localhost:8091 "KALDERA_TOKEN=$(cat "$D/similarity.token")" \
      KALDERA_FDSN_URL=http://localhost:8088 KALDERA_EVENTS_URL=http://localhost:8099 SHUTDOWN_DRAIN_DELAY=1 \
      "$SCI_PYTHON" services/similarity/app.py serve
  fi
  # Moment tensors: waveform inversion of located events, as service:momenttensor; Green's functions cached in $D.
  if [[ -n "${SCI_PYTHON:-}" ]]; then
    curl -sf -X POST -H "Authorization: Bearer $admin_tok" http://localhost:8091/v1/service-tokens \
      -d '{"kind":"service","subject":"momenttensor","ttl_hours":720}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p' >"$D/momenttensor.token"
    start momenttensor MOMENTTENSOR_ADDR=:8127 \
      "MOMENTTENSOR_DATABASE_URL=postgres://momenttensor:momenttensor-dev@localhost:15432/momenttensor?sslmode=disable" \
      MOMENTTENSOR_IAM_URL=http://localhost:8091 "MOMENTTENSOR_DATA=$D/momenttensor" \
      "KALDERA_TOKEN=$(cat "$D/momenttensor.token")" KALDERA_FDSN_URL=http://localhost:8088 \
      KALDERA_EVENTS_URL=http://localhost:8099 SHUTDOWN_DRAIN_DELAY=1 \
      "$SCI_PYTHON" services/momenttensor/app.py serve
  fi
  # Amplitude source location and reduced displacement, as service:asl; DR goes to the stations' DR streams.
  if [[ -n "${SCI_PYTHON:-}" ]]; then
    curl -sf -X POST -H "Authorization: Bearer $admin_tok" http://localhost:8091/v1/service-tokens \
      -d '{"kind":"service","subject":"asl","ttl_hours":720}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p' >"$D/asl.token"
    start asl ASL_ADDR=:8122 "ASL_DATABASE_URL=postgres://asl:asl-dev@localhost:15432/asl?sslmode=disable" \
      ASL_IAM_URL=http://localhost:8091 ASL_TWIN_URL=http://localhost:8115 "ASL_STATE=$D/asl.json" \
      "KALDERA_TOKEN=$(cat "$D/asl.token")" KALDERA_PRODUCER=asl KALDERA_FDSN_URL=http://localhost:8088 \
      KALDERA_EVENTS_URL=http://localhost:8099 KALDERA_INGEST_URL=http://localhost:8081 SHUTDOWN_DRAIN_DELAY=1 \
      "$SCI_PYTHON" services/asl/app.py serve
  fi
  # Forecasting tools: failure forecasts and ambient-noise dv/v, as service:forecast.
  if [[ -n "${SCI_PYTHON:-}" ]]; then
    curl -sf -X POST -H "Authorization: Bearer $admin_tok" http://localhost:8091/v1/service-tokens \
      -d '{"kind":"service","subject":"forecast","ttl_hours":720}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p' >"$D/forecast.token"
    start forecast FORECAST_ADDR=:8124 \
      "FORECAST_DATABASE_URL=postgres://forecast:forecast-dev@localhost:15432/forecast?sslmode=disable" \
      FORECAST_IAM_URL=http://localhost:8091 FORECAST_DEFORMATION_URL=http://localhost:8113 FORECAST_NOISE_EVERY=300 \
      "KALDERA_TOKEN=$(cat "$D/forecast.token")" KALDERA_FDSN_URL=http://localhost:8088 \
      KALDERA_EVENTS_URL=http://localhost:8099 SHUTDOWN_DRAIN_DELAY=1 "$SCI_PYTHON" services/forecast/app.py serve
  fi
  # Infrasound arrays and dome tracking, as service:infrasound. The demo has no infrasound sensors, so the sample
  # array's data is simulated (flagged as such); dome profiles, rockfall and incandescence come from the crater
  # camera's real stills. Arrays and cameras are seeded from deploy/local/config/infrasound.json once.
  if [[ -n "${SCI_PYTHON:-}" ]] && "$SCI_PYTHON" -c "import PIL, psycopg" 2>/dev/null; then
    curl -sf -X POST -H "Authorization: Bearer $admin_tok" http://localhost:8091/v1/service-tokens \
      -d '{"kind":"service","subject":"infrasound","ttl_hours":720}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p' >"$D/infrasound.token"
    start infrasound INFRASOUND_ADDR=:8126 \
      "INFRASOUND_DATABASE_URL=postgres://infrasound:infrasound-dev@localhost:15432/infrasound?sslmode=disable" \
      INFRASOUND_IAM_URL=http://localhost:8091 INFRASOUND_SOURCE=simulation INFRASOUND_SEED=deploy/local/config/infrasound.json \
      "KALDERA_TOKEN=$(cat "$D/infrasound.token")" KALDERA_FDSN_URL=http://localhost:8088 \
      KALDERA_EVENTS_URL=http://localhost:8099 KALDERA_DATA_URL=http://localhost:8085 \
      KALDERA_REGISTRY_URL=http://localhost:8082 SHUTDOWN_DRAIN_DELAY=1 "$SCI_PYTHON" services/infrasound/app.py serve
  fi
  # Thermal cameras, satellite hotspots and InSAR, as service:thermal: ROI temperatures from the thermal camera's
  # stills (ROIs seeded from deploy/local/config/thermal.json), rasters in the local S3 bucket "thermal".
  if "$DPY" -c "import numpy, PIL, psycopg" 2>/dev/null; then
    curl -sf -X POST -H "Authorization: Bearer $admin_tok" http://localhost:8091/v1/service-tokens \
      -d '{"kind":"service","subject":"thermal","ttl_hours":720}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p' >"$D/thermal.token"
    start thermal THERMAL_ADDR=:8125 \
      "THERMAL_DATABASE_URL=postgres://thermal:thermal-dev@localhost:15432/thermal?sslmode=disable" \
      THERMAL_SEED=deploy/local/config/thermal.json THERMAL_IAM_URL=http://localhost:8091 THERMAL_POLL_EVERY=20 \
      S3_ENDPOINT=localhost:18333 S3_ACCESS_KEY=kaldera-dev S3_SECRET_KEY=kaldera-dev-secret S3_BUCKET=thermal \
      "KALDERA_TOKEN=$(cat "$D/thermal.token")" KALDERA_DATA_URL=http://localhost:8085 \
      KALDERA_REGISTRY_URL=http://localhost:8082 SHUTDOWN_DRAIN_DELAY=1 "$DPY" services/thermal/app.py serve
    # Synthetic hotspots and an InSAR series around the registry's first volcano, imported once from files as a
    # site would, so the hotspot and InSAR pages have something to show.
    if [[ ! -e "$D/thermal-samples.done" ]]; then
      (
        for _ in $(seq 60); do curl -sf http://localhost:8125/readyz >/dev/null && break; sleep 2; done
        read -r vid lon lat < <(curl -sf -H "Authorization: Bearer $(cat "$D/thermal.token")" http://localhost:8125/v1/volcanoes |
          python3 -c 'import json,sys; v=json.load(sys.stdin)["volcanoes"][0]; print(v["id"], v["lon"], v["lat"])') || exit 0
        th=("THERMAL_DATABASE_URL=postgres://thermal:thermal-dev@localhost:15432/thermal?sslmode=disable" THERMAL_SEED=
          S3_ENDPOINT=localhost:18333 S3_ACCESS_KEY=kaldera-dev S3_SECRET_KEY=kaldera-dev-secret S3_BUCKET=thermal
          "KALDERA_TOKEN=$(cat "$D/thermal.token")" KALDERA_DATA_URL=http://localhost:8085 KALDERA_REGISTRY_URL=http://localhost:8082)
        env "${th[@]}" "$DPY" services/thermal/app.py samples --lon "$lon" --lat "$lat" --out "$D/thermal-samples" &&
          env "${th[@]}" "$DPY" services/thermal/app.py import-hotspots "$D/thermal-samples/hotspots.csv" &&
          env "${th[@]}" "$DPY" services/thermal/app.py import-insar "$D/thermal-samples/insar.zip" --volcano "$vid" \
            --title "Sentinel-1 descending (synthetic sample)" --direction descending --heading -169 --incidence 39 &&
          touch "$D/thermal-samples.done"
      ) >"$D/logs/thermal-samples.log" 2>&1 &
    fi
  else
    echo "thermal not started: set SCI_PYTHON to a Python with NumPy, Pillow and psycopg (services/thermal)"
  fi
  # Observation log and periodic reports: its own token (service:obslog, issued by IAM) reads each report's data from
  # the owning services and publishes signed reports through Broadcast. obslog seed writes sample posts, observations
  # and reports around the registry's first volcano once.
  local OBSLOG_DB="postgres://obslog:obslog-dev@localhost:15432/obslog?sslmode=disable"
  curl -sf -X POST -H "Authorization: Bearer $admin_tok" http://localhost:8091/v1/service-tokens \
    -d '{"kind":"service","subject":"obslog","ttl_hours":720}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p' >"$D/obslog.token"
  local OBSLOG_ENV=(OBSLOG_EVENTS_URL=http://localhost:8099 OBSLOG_FDSNWS_URL=http://localhost:8088 OBSLOG_REGISTRY_URL=http://localhost:8082
    OBSLOG_DEFORMATION_URL=http://localhost:8113 OBSLOG_LAHAR_URL=http://localhost:8116 OBSLOG_AVIATION_URL=http://localhost:8117
    "OBSLOG_TOKEN_FILE=$D/obslog.token")
  env "OBSLOG_DATABASE_URL=$OBSLOG_DB" "${OBSLOG_ENV[@]}" "$BIN/obslog" seed >"$D/logs/obslog-seed.log" 2>&1 || echo "obslog seed failed: $D/logs/obslog-seed.log"
  start obslog OBSLOG_ADDR=:8118 "OBSLOG_DATABASE_URL=$OBSLOG_DB" OBSLOG_BROADCAST_URL=http://localhost:8114 "${OBSLOG_ENV[@]}" "$BIN/obslog"
  # Alarms and on-call rota: its own token (service:alarms, issued by IAM) polls health, lahar, aviation, the twin and
  # events, follows activity alerts on Kafka and sends escalation pages through Broadcast. alarms seed writes two sample
  # teams from the IAM users once, with short escalation timers; each user gets a Broadcast contact so pages reach them.
  local ALARMS_DB="postgres://alarms:alarms-dev@localhost:15432/alarms?sslmode=disable"
  curl -sf -X POST -H "Authorization: Bearer $admin_tok" http://localhost:8091/v1/service-tokens \
    -d '{"kind":"service","subject":"alarms","ttl_hours":720}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p' >"$D/alarms.token"
  for _ in $(seq 1 20); do curl -sf localhost:8114/readyz >/dev/null && break; sleep 0.5; done
  alarms_contacts "$admin_tok" >"$D/logs/alarms-seed.log" 2>&1 || echo "alarms contacts not set up: $D/logs/alarms-seed.log"
  curl -sf -H "Authorization: Bearer $admin_tok" http://localhost:8091/v1/users | ALARMS_DATABASE_URL=$ALARMS_DB "$BIN/alarms" seed \
    >>"$D/logs/alarms-seed.log" 2>&1 || echo "alarms seed failed: $D/logs/alarms-seed.log"
  start alarms ALARMS_ADDR=:8119 "ALARMS_DATABASE_URL=$ALARMS_DB" ALARMS_TICK=5s ALARMS_POLL_EVERY=15s \
    ALARMS_HEALTH_URL=http://localhost:8095 ALARMS_LAHAR_URL=http://localhost:8116 ALARMS_AVIATION_URL=http://localhost:8117 \
    ALARMS_TWIN_URL=http://localhost:8115 ALARMS_EVENTS_URL=http://localhost:8099 ALARMS_BROADCAST_URL=http://localhost:8114 \
    ALARMS_GAS_URL=http://localhost:8120 ALARMS_SIMILARITY_URL=http://localhost:8121 ALARMS_ASL_URL=http://localhost:8122 ALARMS_THERMAL_URL=http://localhost:8125 \
    ALARMS_INFRASOUND_URL=http://localhost:8126 \
    ALARMS_FDSNWS_URL=http://localhost:8088 ALARMS_REGISTRY_URL=http://localhost:8082 ALARMS_DEFORMATION_URL=http://localhost:8113 \
    ALARMS_FORECAST_URL=http://localhost:8124 ALARMS_CRITERIA_SEED=deploy/local/config/alarms-criteria.json \
    ALARMS_CONSOLE_URL=http://localhost:5173 "ALARMS_SERVICE_TOKEN_FILE=$D/alarms.token" "$BIN/alarms"
  # The AI assistant: its own token (service:assistant, issued by IAM) only asks IAM for each turn's delegated token;
  # the tools read with that. Settings are seeded from deploy/local/config/assistant.json with the provider off. To turn
  # a model on, put its key in .state/assistant/provider.key (never committed) and choose the provider in Assistant,
  # Settings.
  local ASSISTANT_DB="postgres://assistant:assistant-dev@localhost:15432/assistant?sslmode=disable"
  curl -sf -X POST -H "Authorization: Bearer $admin_tok" http://localhost:8091/v1/service-tokens \
    -d '{"kind":"service","subject":"assistant","ttl_hours":720}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p' >"$D/assistant.token"
  [[ -s $D/assistant.token ]] || echo "assistant token not issued: turns will be offered no read tools"
  mkdir -p "$ROOT/.state/assistant"
  start assistant ASSISTANT_ADDR=:8128 "ASSISTANT_DATABASE_URL=$ASSISTANT_DB" ASSISTANT_IAM_URL=http://localhost:8091 \
    "ASSISTANT_TOKEN_FILE=$D/assistant.token" "ASSISTANT_SEED=$CONFIG/assistant.json" \
    "ASSISTANT_PROVIDER_KEY_FILE=$ROOT/.state/assistant/provider.key" \
    "ASSISTANT_SERVICES=alarms=http://localhost:8119,asl=http://localhost:8122,aviation=http://localhost:8117,broadcast=http://localhost:8114,classifier=http://localhost:8106,deformation=http://localhost:8113,events=http://localhost:8099,fdsnws=http://localhost:8088,forecast=http://localhost:8124,gas=http://localhost:8120,health=http://localhost:8095,infrasound=http://localhost:8126,lahar=http://localhost:8116,obslog=http://localhost:8118,platform=http://localhost:8085,qc=http://localhost:8098,registry=http://localhost:8082,similarity=http://localhost:8121,thermal=http://localhost:8125" \
    "$BIN/assistant"
  # The access service starts even without OpenBao or Headscale and reports what is missing in its readiness.
  local BAO_CREDS=("ACCESS_OPENBAO_TOKEN=${BAO_DEV_ROOT_TOKEN:-kal-dev-root}") HS_ENV=()
  [[ -n $ACCESS_BAO ]] && BAO_CREDS=("ACCESS_OPENBAO_ROLE_ID_FILE=$AS/role-id" "ACCESS_OPENBAO_SECRET_ID_FILE=$AS/secret-id")
  [[ -n $ACCESS_HS ]] && HS_ENV=("ACCESS_HEADSCALE_URL=$ACCESS_HS" "ACCESS_HEADSCALE_API_KEY_FILE=$AS/hs-api-key"
    ACCESS_HEADSCALE_BASE_DOMAIN=ts.demo.test ACCESS_DEVICE_URL=http://localhost:8084
    ACCESS_DEVICE_TOKEN=dev-svc-access-0000000000000012)
  start access ACCESS_ADDR=:8108 "ACCESS_DATA_DIR=$D/access" ACCESS_OPENBAO_URL=http://127.0.0.1:18201 "${BAO_CREDS[@]}" \
    "ACCESS_TARGETS_FILE=$AX/targets.json" "${HS_ENV[@]}" "$BIN/access"
  start console bash -c "cd console && exec npm run dev -- --port 5173 --strictPort"
  sleep 6
  for u in iam:8091 device:8084 ingest:8081 dataapi:8085 registry:8082 wavearchive:8087 fdsnws:8088 seedlink:8089 \
    gateway-a:8092 gateway-b:8093 qc:8098 events:8099 health:8095 live:8096 fleet:8100 logs:8103 access:8108 assistant:8128; do
    printf "%-12s %s\n" "${u%%:*}" "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${u##*:}/healthz")"
  done
  printf "%-12s %s\n" console "$(curl -s -o /dev/null -w '%{http_code}' http://localhost:5173/)"
  [[ -n ${LIVE:-} ]] && demo_feeds "$RELAY_PW"
  # The demo's people, groups, catalogues and external app (scripts/local/demo-access.py); it fills the research and
  # training catalogues once the detector has posted events, so it keeps running until then.
  start demo-access python3 scripts/local/demo-access.py
  # On a fresh stack the people exist only now: give them their Broadcast contacts too.
  for _ in $(seq 60); do grep -q 'are set up' "$D/logs/demo-access.log" 2>/dev/null && break; sleep 1; done
  alarms_contacts "$admin_tok" >>"$D/logs/alarms-seed.log" 2>&1 || echo "alarms contacts not set up: $D/logs/alarms-seed.log"
  echo "console: http://localhost:5173 (admin@kaldera.local / dev-admin-password-123); logs in $D/logs"
}

case "${1:-up}" in
  up) up ;;
  down) down; remote_access_down ;;
  *) echo "usage: $0 up|down"; exit 2 ;;
esac
