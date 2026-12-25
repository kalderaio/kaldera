#!/usr/bin/env bash
# End-to-end supervised program through the real fleet and device services and the real agent, with no Docker:
#   1. a signed program is assigned to ST01: the agent verifies, installs and runs it with its configuration;
#   2. a signed 2.0.0 is rolled out: the station runs it on trial, confirms it and the rollout completes;
#   3. a signed but broken 3.0.0 (it exits at start) is rolled out: the station goes back to 2.0.0 and the rollout halts;
#   4. a bundle changed after signing is refused by the platform.
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT=$(pwd)
W=$(mktemp -d /tmp/kalprograms.XXXX)
PIDS=()
cleanup() {
  for p in "${PIDS[@]:-}"; do pkill -P "$p" 2>/dev/null || true; kill "$p" 2>/dev/null || true; done
  wait 2>/dev/null || true
}
trap cleanup EXIT

ADMIN=dev-admin-00000000000000000003
FLEET_TOKEN=dev-svc-fleet-00000000000000011
DEVICE_TOKEN=dev-device-ST01-0000000000000001
DEVICE=http://127.0.0.1:18184
FLEET=http://127.0.0.1:18100
NAME=tilt-reader
step() { printf '\n== %s\n' "$*"; }
fail() { echo "FAIL: $*" >&2; echo "--- logs in $W" >&2; exit 1; }
auth=(-H "Authorization: Bearer $ADMIN")

step "build the services and the agent"
(cd platform && go build -o "$W/device" ./cmd/device && go build -o "$W/fleet" ./cmd/fleet && go build -o "$W/registry" ./cmd/registry)
(cd edge && go build -o "$W/agent" ./cmd/agent)

step "pack and sign three versions of $NAME (platform any, run with sh)"
"$W/fleet" release keygen -out "$W/release.key" | tail -1 >"$W/release.pub"
for v in 1.0.0 2.0.0 3.0.0; do
  mkdir -p "$W/src-$v"
  if [[ $v == 3.0.0 ]]; then
    printf 'echo "broken build" >&2\nexit 3\n' >"$W/src-$v/run.sh"
  else
    printf 'env | grep -E "^(KALDERA_|DEVICE_TOKEN)" | sort > env.seen\nwhile :; do sleep 1; done\n' >"$W/src-$v/run.sh"
  fi
  "$W/fleet" program pack -name $NAME -version $v -dir "$W/src-$v" -cmd "sh run.sh" -out "$W/$NAME-$v.tar.gz" >/dev/null
  "$W/fleet" program sign -key "$W/release.key" -name $NAME -version $v -platform any -in "$W/$NAME-$v.tar.gz" >"$W/$v.sig"
done

step "start the device and fleet services"
scripts/local/stack-up.sh authz >/dev/null || { echo "authorization store not ready; run make stack-up"; exit 1; }
export AUTHZ_URL=http://localhost:18060
export TOKENS_FILE=$ROOT/deploy/local/config/tokens.json
REGISTRY_ADDR=:18182 REGISTRY_DATA_DIR="$W/registry-data" TOKENS_FILE=$ROOT/deploy/local/config/tokens.json "$W/registry" >"$W/registry.log" 2>&1 &
PIDS+=($!)
for _ in $(seq 1 50); do curl -sf http://127.0.0.1:18182/readyz >/dev/null && break; sleep 0.2; done
export STATIONS_REGISTRY_URL=http://127.0.0.1:18182 STATIONS_REGISTRY_TOKEN=dev-svc-stations-reader-000000014
DEVICE_ADDR=:18184 DEVICE_STATE_FILE="$W/device.json" "$W/device" >"$W/device.log" 2>&1 &
PIDS+=($!)
FLEET_ADDR=:18100 FLEET_DATA_DIR="$W/fleet-data" FLEET_RELEASE_KEYS="$W/release.pub" FLEET_DEVICE_URL=$DEVICE \
  FLEET_DEVICE_TOKEN=$FLEET_TOKEN "$W/fleet" >"$W/fleet.log" 2>&1 &
PIDS+=($!)
for u in $DEVICE $FLEET; do
  for _ in $(seq 1 50); do curl -sf "$u/healthz" >/dev/null && break; sleep 0.2; done
done

step "upload the three signed releases"
for v in 1.0.0 2.0.0 3.0.0; do
  "$W/fleet" program upload -url $FLEET -token $ADMIN -name $NAME -version $v -platform any -sig @"$W/$v.sig" -in "$W/$NAME-$v.tar.gz" >/dev/null
done
echo "releases: $(curl -sf "${auth[@]}" "$FLEET/v1/programs" | python3 -c "import json,sys; print([r['version'] for p in json.load(sys.stdin)['programs'] if p['id']=='$NAME' for r in p['releases']])")"

step "a bundle changed after signing is refused"
cp "$W/$NAME-2.0.0.tar.gz" "$W/tampered.tar.gz"
printf 'x' >>"$W/tampered.tar.gz"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "${auth[@]}" -H "X-Release-Version: 9.9.9" \
  -H "X-Release-Platform: any" -H "X-Release-Signature: $(cat "$W/2.0.0.sig")" \
  --data-binary @"$W/tampered.tar.gz" "$FLEET/v1/programs/$NAME/releases")
echo "upload of the changed bundle: HTTP $code"
[[ $code == 422 ]] || fail "a changed bundle was not refused (HTTP $code)"

step "start ST01's agent"
mkdir -p "$W/st01"
STATION_ID=ST01 DEVICE_TOKEN=$DEVICE_TOKEN DEVICE_URL=$DEVICE INGEST_URL=http://127.0.0.1:9 \
  DATA_DIR="$W/st01" AGENT_DRIVER=none AGENT_SOCKET=off FLEET_URL=$FLEET AGENT_RELEASE_KEYS="$W/release.pub" \
  AGENT_POLL=2s PROGRAM_CONFIRM_AFTER=5s "$W/agent" >"$W/agent.log" 2>&1 &
PIDS+=($!)

prog() { curl -sf "${auth[@]}" "$DEVICE/v1/stations/status" | python3 -c "
import json,sys
s=[x for x in json.load(sys.stdin)['stations'] if x['station_id']=='ST01'][0]
p=[x for x in (s.get('programs') or []) if x['name']=='$NAME']
p=p[0] if p else {}
print(p.get('version') or '-', p.get('target') or '-', p.get('run') or '-', p.get('update') or '-', p.get('restarts', 0))"; }
watch() {
  local want=$1 last="" now
  for _ in $(seq 1 60); do
    now=$(prog)
    [[ $now != "$last" ]] && echo "$(date +%H:%M:%S)  $NAME at ST01: version target run update restarts = $now"
    last=$now
    [[ $now == $want ]] && return 0
    sleep 2
  done
  return 1
}
rollout() {
  local id state=""
  id=$(curl -sf -X POST "${auth[@]}" -H 'Content-Type: application/json' \
    -d "{\"program\":\"$NAME\",\"version\":\"$1\",\"stations\":[\"ST01\"],\"canary\":[\"ST01\"],\"waves\":[100],\"soak_minutes\":0,\"timeout_minutes\":5}" \
    "$FLEET/v1/rollouts" | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
  for _ in $(seq 1 60); do
    state=$(curl -sf "${auth[@]}" "$FLEET/v1/rollouts/$id" | python3 -c 'import json,sys; r=json.load(sys.stdin); print(r["state"], r.get("halt_reason",""))')
    [[ $state == completed* || $state == halted* || $state == aborted* ]] && break
    sleep 2
  done
  echo "rollout $id: $state"
}

step "scenario 1: assign $NAME 1.0.0 to ST01 with a configuration"
curl -sf -X PUT "${auth[@]}" -H 'Content-Type: application/json' -d '{"version":"1.0.0","config":{"port":"502","unit_id":"7"}}' \
  "$FLEET/v1/stations/ST01/programs/$NAME" >/dev/null
watch "1.0.0 1.0.0 running confirmed *" || fail "1.0.0 never ran and confirmed"
echo "environment the program saw:"
sed 's/^/  /' "$W/st01/programs/$NAME/1.0.0/env.seen"
grep -q '^KALDERA_CONFIG_PORT=502$' "$W/st01/programs/$NAME/1.0.0/env.seen" || fail "the configuration did not reach the program"
grep -q '^KALDERA_STATION=ST01$' "$W/st01/programs/$NAME/1.0.0/env.seen" || fail "the station did not reach the program"
grep -q DEVICE_TOKEN "$W/st01/programs/$NAME/1.0.0/env.seen" && fail "the program was given the device token"
echo "PASS 1: signed 1.0.0 installed, running and confirmed, configuration passed, no device token"

step "scenario 2: roll out 2.0.0"
r=$(rollout 2.0.0)
echo "$r"
[[ $r == *completed* ]] || fail "the 2.0.0 rollout did not complete"
watch "2.0.0 2.0.0 running confirmed *" || fail "ST01 does not run a confirmed 2.0.0"
echo "PASS 2: 2.0.0 ran on trial, was confirmed, the rollout completed"

step "scenario 3: roll out the broken 3.0.0"
r=$(rollout 3.0.0)
echo "$r"
[[ $r == *halted* ]] || fail "the 3.0.0 rollout did not halt"
watch "2.0.0 3.0.0 running rolled_back *" || fail "ST01 did not go back to 2.0.0"
sleep 6
[[ $(prog | cut -d' ' -f1) == 2.0.0 ]] || fail "ST01 tried the rolled-back build again"
echo "agent log, program lines:"
grep -iE 'program|trial|roll' "$W/agent.log" | tail -6 | sed 's/^/  /'
echo "PASS 3: the broken 3.0.0 was rolled back to 2.0.0 on the station and the rollout halted"
echo
echo "PASS: supervised programs end to end (logs in $W)"
