#!/usr/bin/env bash
# End-to-end station agent update through the real fleet and device services, with no Docker or Kafka (the agent runs
# no driver, so it has nothing to upload):
#   1. a 1.0.0 agent at ST01 is rolled to a signed 1.1.0: it verifies, installs, re-executes itself and confirms;
#   2. a signed but broken 1.2.0 (it crashes at start) is rolled out under a supervisor that restarts the agent the
#      way systemd does, with the real guard script: the station rolls back to 1.1.0 and the rollout halts;
#   3. a build signed for a custom agent flavor is kept out of standard rollouts by the platform, and refused by the
#      standard station even when its desired state names it.
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT=$(pwd)
W=$(mktemp -d /tmp/kalupdate.XXXX)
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
PLATFORM=$(go env GOOS)-$(go env GOARCH)
step() { printf '\n== %s\n' "$*"; }
fail() { echo "FAIL: $*" >&2; echo "--- logs in $W" >&2; exit 1; }

step "build the services and two agent versions ($PLATFORM)"
(cd platform && go build -o "$W/device" ./cmd/device && go build -o "$W/fleet" ./cmd/fleet && go build -o "$W/registry" ./cmd/registry)
for v in 1.0.0 1.1.0; do
  (cd edge && go build -ldflags "-X github.com/openkaldera/kaldera/edge/stationagent.Version=$v" -o "$W/agent-$v" ./cmd/agent)
done
mkdir -p "$W/broken"
printf 'package main\n\nimport "os"\n\nfunc main() { os.Exit(3) }\n' >"$W/broken/main.go"
(cd "$W/broken" && GO111MODULE=off GOWORK=off go build -o "$W/agent-1.2.0" .)

step "make a release key and sign 1.1.0 (offline, as a release engineer would)"
"$W/fleet" release keygen -out "$W/release.key" | tail -1 > "$W/release.pub"
grep -q '^ed25519:' "$W/release.pub" || fail "keygen printed no public key"
SIG=$("$W/fleet" release sign -key "$W/release.key" -version 1.1.0 -platform "$PLATFORM" -in "$W/agent-1.1.0")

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

step "start ST01's agent at 1.0.0 (trusting the release key)"
mkdir -p "$W/st01"
STATION_ID=ST01 DEVICE_TOKEN=$DEVICE_TOKEN DEVICE_URL=$DEVICE INGEST_URL=http://127.0.0.1:9 DATA_DIR="$W/st01" \
  AGENT_DRIVER=none AGENT_SOCKET=off FLEET_URL=$FLEET AGENT_RELEASE_KEYS="$W/release.pub" AGENT_POLL=2s \
  AGENT_CONFIRM_AFTER=5s "$W/agent-1.0.0" >"$W/agent.log" 2>&1 &
AGENT_PID=$!
PIDS+=($AGENT_PID)

status() { curl -sf -H "Authorization: Bearer $ADMIN" "$DEVICE/v1/stations/status" |
  python3 -c "import json,sys; s=[x for x in json.load(sys.stdin)['stations'] if x['station_id']=='ST01'][0]; u=s.get('update') or {}; print(s.get('agent_version',''), s.get('platform',''), u.get('state',''), u.get('target',''), s['status'])"; }
for _ in $(seq 1 50); do [[ $(status | cut -d' ' -f1) == 1.0.0 ]] && break; sleep 0.3; done
echo "ST01 reports: $(status)"
[[ $(status | cut -d' ' -f1) == 1.0.0 ]] || fail "the 1.0.0 agent never reported"

step "upload the signed 1.1.0 build"
"$W/fleet" release upload -url $FLEET -token $ADMIN -version 1.1.0 -platform "$PLATFORM" -sig "$SIG" -in "$W/agent-1.1.0"

step "a build signed with another key is refused by the platform"
"$W/fleet" release keygen -out "$W/rogue.key" >/dev/null
ROGUE=$("$W/fleet" release sign -key "$W/rogue.key" -version 6.6.6 -platform "$PLATFORM" -in "$W/agent-1.1.0")
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $ADMIN" \
  -H "X-Release-Version: 6.6.6" -H "X-Release-Platform: $PLATFORM" -H "X-Release-Signature: $ROGUE" \
  --data-binary @"$W/agent-1.1.0" "$FLEET/v1/releases")
echo "upload signed with an untrusted key: HTTP $code"
[[ $code == 422 ]] || fail "an untrusted signature was not refused (HTTP $code)"

step "start the rollout of 1.1.0 to ST01 (canary ring, no soak)"
ID=$(curl -sf -X POST -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' \
  -d '{"version":"1.1.0","stations":["ST01"],"canary":["ST01"],"waves":[100],"soak_minutes":0,"timeout_minutes":5}' \
  "$FLEET/v1/rollouts" | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
echo "rollout $ID"

step "watch the station take the update"
last=""
state=""
for _ in $(seq 1 90); do
  now=$(status)
  [[ $now != "$last" ]] && echo "$(date +%H:%M:%S)  ST01: version platform update-state target status = $now"
  last=$now
  state=$(curl -sf -H "Authorization: Bearer $ADMIN" "$FLEET/v1/rollouts/$ID" | python3 -c 'import json,sys; print(json.load(sys.stdin)["state"])')
  [[ $state == completed || $state == halted || $state == aborted ]] && break
  sleep 2
done
echo "rollout state: $state"

step "verify"
read -r version platform ustate target online <<<"$(status)"
kill -0 $AGENT_PID 2>/dev/null || fail "the agent process exited instead of re-executing"
[[ $version == 1.1.0 ]] || fail "ST01 runs $version, not 1.1.0"
[[ $ustate == confirmed ]] || fail "update state is $ustate, not confirmed"
[[ $state == completed ]] || fail "rollout is $state, not completed"
stored=$(curl -sf -H "Authorization: Bearer $ADMIN" "$FLEET/v1/releases" | python3 -c 'import json,sys; print([r["sha256"] for r in json.load(sys.stdin)["releases"] if r["version"]=="1.1.0"][0])')
built=$(shasum -a 256 "$W/agent-1.1.0" | cut -d' ' -f1)
[[ $stored == "$built" ]] || fail "stored release hash differs from the build"
running=$(readlink "$W/st01/current")
echo "same process (pid $AGENT_PID) now runs $running"
echo "agent log, update lines:"
grep -iE 'update|release|trial|confirm|exec' "$W/agent.log" | sed 's/^/  /' | head -12
echo "PASS 1: ST01 went 1.0.0 -> 1.1.0 (signature verified on the station, confirmed), rollout $ID completed"

step "scenario 2: run ST01 under a supervisor that restarts it like systemd, with the guard script"
kill $AGENT_PID
wait $AGENT_PID 2>/dev/null || true
(
  while :; do
    DATA_DIR="$W/st01" AGENT_BOOTSTRAP="$W/agent-1.1.0" sh deploy/systemd/kaldera-agent-guard.sh
    STATION_ID=ST01 DEVICE_TOKEN=$DEVICE_TOKEN DEVICE_URL=$DEVICE INGEST_URL=http://127.0.0.1:9 DATA_DIR="$W/st01" \
      AGENT_DRIVER=none AGENT_SOCKET=off FLEET_URL=$FLEET AGENT_RELEASE_KEYS="$W/release.pub" AGENT_POLL=2s \
      AGENT_CONFIRM_AFTER=5s "$W/st01/current" >>"$W/agent.log" 2>&1 || true
    sleep 0.3
  done
) &
PIDS+=($!)

step "upload a signed but broken 1.2.0 and roll it out"
SIG2=$("$W/fleet" release sign -key "$W/release.key" -version 1.2.0 -platform "$PLATFORM" -in "$W/agent-1.2.0")
"$W/fleet" release upload -url $FLEET -token $ADMIN -version 1.2.0 -platform "$PLATFORM" -sig "$SIG2" -in "$W/agent-1.2.0" >/dev/null
ID2=$(curl -sf -X POST -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' \
  -d '{"version":"1.2.0","stations":["ST01"],"canary":["ST01"],"waves":[100],"soak_minutes":0,"timeout_minutes":5}' \
  "$FLEET/v1/rollouts" | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
echo "rollout $ID2"

step "watch the station try it and roll back"
last=""
state=""
for _ in $(seq 1 90); do
  now=$(status)
  [[ $now != "$last" ]] && echo "$(date +%H:%M:%S)  ST01: version platform update-state target status = $now"
  last=$now
  state=$(curl -sf -H "Authorization: Bearer $ADMIN" "$FLEET/v1/rollouts/$ID2" | python3 -c 'import json,sys; print(json.load(sys.stdin)["state"])')
  [[ $state == halted || $state == completed || $state == aborted ]] && break
  sleep 2
done
reason=$(curl -sf -H "Authorization: Bearer $ADMIN" "$FLEET/v1/rollouts/$ID2" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("halt_reason",""))')
echo "rollout state: $state ($reason)"

step "verify"
read -r version platform ustate target online <<<"$(status)"
[[ $version == 1.1.0 ]] || fail "ST01 runs $version after the broken build, not 1.1.0"
[[ $ustate == rolled_back && $target == 1.2.0 ]] || fail "update state is $ustate for $target, not rolled_back for 1.2.0"
[[ $state == halted ]] || fail "rollout is $state, not halted"
[[ $(readlink "$W/st01/current") == *1.1.0* ]] || fail "current does not point at 1.1.0"
sleep 5
[[ $(status | cut -d' ' -f1) == 1.1.0 ]] || fail "the station tried the rolled-back build again"
echo "guard lines:"
grep -iE 'guard|rolled|roll back|trial' "$W/agent.log" | tail -4 | sed 's/^/  /'
echo
echo "PASS 2: the broken 1.2.0 was rolled back to 1.1.0 on the station and rollout $ID2 halted"

step "scenario 3: a build of another agent flavor"
SIG3=$("$W/fleet" release sign -key "$W/release.key" -flavor counter -version 9.0.0 -platform "$PLATFORM" -in "$W/agent-1.1.0")
"$W/fleet" release upload -url $FLEET -token $ADMIN -flavor counter -version 9.0.0 -platform "$PLATFORM" -sig "$SIG3" -in "$W/agent-1.1.0" >/dev/null
rollout_code() { curl -s -o "$W/rollout.out" -w '%{http_code}' -X POST -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' -d "$1" "$FLEET/v1/rollouts"; }
code=$(rollout_code '{"version":"9.0.0","stations":["ST01"],"waves":[100],"soak_minutes":0}')
echo "standard rollout of 9.0.0: HTTP $code, $(cat "$W/rollout.out")"
[[ $code == 400 ]] || fail "a standard rollout took a counter build (HTTP $code)"
code=$(rollout_code '{"flavor":"counter","version":"9.0.0","stations":["ST01"],"waves":[100],"soak_minutes":0}')
echo "counter rollout naming ST01: HTTP $code, $(cat "$W/rollout.out")"
[[ $code == 400 ]] || fail "a counter rollout took the standard station ST01 (HTTP $code)"
curl -sf -H "Authorization: Bearer $ADMIN" "$FLEET/v1/releases" |
  python3 -c 'import json,sys; r=[r for r in json.load(sys.stdin)["releases"] if r["flavor"]=="counter"][0]; json.dump({k: r[k] for k in ("flavor","version","platform","sha256","size","signature","url")}, sys.stdout)' >"$W/counter.json"
curl -sf -X PUT -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' --data-binary @"$W/counter.json" \
  "$DEVICE/v1/stations/ST01/desired-state/agent" >/dev/null
detail=""
for _ in $(seq 1 30); do
  detail=$(curl -sf -H "Authorization: Bearer $ADMIN" "$DEVICE/v1/stations/status" |
    python3 -c "import json,sys; s=[x for x in json.load(sys.stdin)['stations'] if x['station_id']=='ST01'][0]; u=s.get('update') or {}; print(u.get('state',''), '|', u.get('target',''), '|', u.get('detail',''))")
  [[ $detail == refused*9.0.0* ]] && break
  sleep 1
done
echo "ST01 update: $detail"
[[ $detail == refused*"counter agent"* ]] || fail "the standard station did not refuse the counter build"
[[ $(status | cut -d' ' -f1) == 1.1.0 ]] || fail "ST01 no longer runs 1.1.0"
echo "PASS 3: the counter build stayed out of standard rollouts, and ST01 refused it when its desired state named it"
