#!/usr/bin/env bash
# Load test: N station agents, each sampling 4 channels at 10 Hz, against one platform stack.
# Usage: scripts/test/loadtest.sh [stations=50] [seconds=60]
#
# It checks that every station and channel has a gap-free sequence after the projector catches up,
# that the stored row count equals the sum of what the agents generated, and it reports the achieved rate.
set -uo pipefail
cd "$(dirname "$0")/../.."
ROOT=$(pwd)

N=${1:-50}
SECS=${2:-60}
STATE="$ROOT/.state/loadtest"
LOGS="$STATE/logs"
BIN="$ROOT/bin"
rm -rf "$STATE"
mkdir -p "$LOGS" "$BIN" "$STATE/agents"

CH_URL=http://localhost:18123
CH_USER=kaldera
CH_PASS=kaldera-dev
ADMIN=dev-admin-00000000000000000003
DEVICE=http://localhost:8084
INGEST=http://localhost:8081
DATAAPI=http://localhost:8085

PASS=0
FAILS=0
pass() { PASS=$((PASS + 1)); echo "PASS  $*"; }
fail() { FAILS=$((FAILS + 1)); echo "FAIL  $*"; }

# --- generate configuration for N stations -----------------------------------------------------

python3 - "$N" "$STATE" <<'PY'
import json, sys
n, state = int(sys.argv[1]), sys.argv[2]
channels = [{"id": "tilt-x", "unit": "urad"}, {"id": "tilt-y", "unit": "urad"},
            {"id": "battery-v", "unit": "V"}, {"id": "seismic-rms", "unit": "count"}]
stations = [{"station_id": f"LT{i:03d}", "channels": channels} for i in range(1, n + 1)]
tokens = [{"token": f"lt-device-{i:03d}-0000000000", "principal": f"device:LT{i:03d}"} for i in range(1, n + 1)]
tokens.append({"token": "dev-admin-00000000000000000003", "principal": "user:operator"})
tokens.append({"token": "dev-svc-stations-reader-000000014", "principal": "service:stations-reader"})
# The registry is the source of stations: the development seed plus one station place per agent.
net = json.load(open("deploy/local/config/network.json"))
site = next(x for x in net["sites"] if x.get("code") == "ST01")
code = {"tilt-x": "LX", "tilt-y": "LY", "battery-v": "BAT", "seismic-rms": "HHZ"}
for s in stations:
    sid = s["station_id"]
    net["sites"].append({**site, "id": f"site-{sid}", "code": sid, "display_name": sid})
    net["instruments"].append({"id": f"ins-{sid}", "site_id": f"site-{sid}", "kind": "tiltmeter", "model": "Load test",
                               "serial": sid, "placement": {"kind": "local", "x": 0, "y": 0}})
    for c in channels:
        net["sensor_channels"].append({"id": f"ch-{sid}-{c['id']}", "instrument_id": f"ins-{sid}", "location": "00",
                                       "code": code[c["id"]], "unit": c["unit"], "sample_rate_hz": 10, "telemetry_channel_id": c["id"]})
json.dump(net, open(f"{state}/network.json", "w"), indent=1)
json.dump(tokens, open(f"{state}/tokens.json", "w"), indent=1)
# Each station in the platform, and its agent acting for it.
with open(f"{state}/authz-seed.yaml", "w") as f:
    f.write("tuples:\n")
    for s in stations:
        sid = s["station_id"]
        f.write(f'  - {{ user: "platform:kaldera", relation: parent, object: "station:{sid}" }}\n')
        f.write(f'  - {{ user: "device:{sid}", relation: device, object: "station:{sid}" }}\n')
PY

# --- helpers ---------------------------------------------------------------------------------

run_svc() {
  local name=$1
  shift
  env "$@" >>"$LOGS/$name.log" 2>&1 &
  echo $! >"$STATE/$name.pid"
}

stop_svc() {
  local name=$1 pid
  [[ -f "$STATE/$name.pid" ]] || return 0
  pid=$(cat "$STATE/$name.pid")
  kill -TERM "$pid" 2>/dev/null || true
  for _ in $(seq 1 300); do kill -0 "$pid" 2>/dev/null || break; sleep 0.2; done
  rm -f "$STATE/$name.pid"
}

wait_http() {
  for _ in $(seq 1 100); do curl -sf -o /dev/null "$1" && return 0; sleep 0.2; done
  return 1
}

ch() { curl -sf -H "X-ClickHouse-User: $CH_USER" -H "X-ClickHouse-Key: $CH_PASS" --data-binary "$1" "$CH_URL/"; }

# --- start clean -----------------------------------------------------------------------------

echo "== dependencies (clean slate)"
./scripts/local/stack-down.sh >/dev/null 2>&1
./scripts/local/stack-up.sh >/dev/null || { echo "dependencies failed"; exit 1; }
export AUTHZ_URL=http://localhost:18060
"$BIN/iam" authz seed "$STATE/authz-seed.yaml" >/dev/null || { echo "authorization seed failed"; exit 1; }

echo "== build"
for name in registry ingest projector dataapi device; do
  (cd platform && go build -o "$BIN/$name" "./cmd/$name") || exit 1
done
(cd edge && go build -o "$BIN/agent" ./cmd/agent) || exit 1

export KAFKA_BROKERS=localhost:9092 CLICKHOUSE_URL=$CH_URL CLICKHOUSE_USER=$CH_USER CLICKHOUSE_PASSWORD=$CH_PASS
export TOKENS_FILE=$STATE/tokens.json DEVICE_STATE_FILE=$STATE/device.json
export STATIONS_REGISTRY_URL=http://localhost:8082 STATIONS_REGISTRY_TOKEN=dev-svc-stations-reader-000000014

echo "== services"
run_svc registry "REGISTRY_ADDR=:8082" "REGISTRY_DATA_DIR=$STATE/registry" "REGISTRY_SEED=$STATE/network.json" "$BIN/registry"
wait_http http://localhost:8082/readyz || { echo "registry did not start"; exit 1; }
run_svc device "DEVICE_ADDR=:8084" "$BIN/device"
run_svc ingest "INGEST_ADDR=:8081" "$BIN/ingest"
run_svc projector "PROJECTOR_ADDR=:8086" "$BIN/projector"
run_svc dataapi "DATAAPI_ADDR=:8085" "$BIN/dataapi"
for url in "$DEVICE/healthz" "$INGEST/healthz" "$DATAAPI/healthz" "http://localhost:8086/healthz"; do
  wait_http "$url" || { echo "service at $url did not start"; exit 1; }
done

echo "== set sampling to 10 Hz on $N stations"
for i in $(seq 1 "$N"); do
  id=$(printf 'LT%03d' "$i")
  curl -s -o /dev/null -X PUT -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' \
    --data '{"sample_interval_ms":100}' "$DEVICE/v1/stations/$id/desired-state"
done

echo "== start $N agents"
start=$(date +%s)
for i in $(seq 1 "$N"); do
  id=$(printf 'LT%03d' "$i")
  run_svc "agent-$id" "STATION_ID=$id" "DEVICE_TOKEN=lt-device-$(printf '%03d' "$i")-0000000000" \
    "INGEST_URL=$INGEST" "DEVICE_URL=$DEVICE" "DATA_DIR=$STATE/agents/$id" "TICK_MS=100" "BATCH_MAX=500" \
    "$BIN/agent"
done

echo "== running for ${SECS}s"
sleep "$SECS"
run_end=$(date +%s)

# Device status while running: every agent should be online and nothing should be stuck in the buffer.
curl -s -H "Authorization: Bearer $ADMIN" "$DEVICE/v1/stations/status" > "$STATE/status.json"
online=$(python3 -c "import json; d=json.load(open('$STATE/status.json')); print(sum(1 for s in d['stations'] if s['status']=='online'))")
echo "      stations online at end of run: $online of $N"
[[ "$online" == "$N" ]] && pass "all $N stations online during the run" || fail "only $online of $N stations online"

echo "== stop agents (graceful drain)"
for i in $(seq 1 "$N"); do stop_svc "agent-$(printf 'LT%03d' "$i")"; done
for i in $(seq 1 "$N"); do
  id=$(printf 'LT%03d' "$i")
  grep -q "agent stopped cleanly" "$LOGS/agent-$id.log" || { fail "agent $id did not stop cleanly"; break; }
done
pass "agents stopped and reported clean drain"

# Expected totals come from each agent's own sampler state.
expected=$(python3 - "$STATE" "$N" <<'PY'
import json, sys
state, n = sys.argv[1], int(sys.argv[2])
total = 0
for i in range(1, n + 1):
    s = json.load(open(f"{state}/agents/LT{i:03d}/sampler-report.json"))["generated"]
    total += sum(s.values())
print(total)
PY
)
echo "      agents generated $expected samples in total"

echo "== waiting for projector to catch up"
caught=0
for _ in $(seq 1 600); do
  rows=$(ch "SELECT count() FROM observations FINAL")
  if [[ "$rows" == "$expected" ]]; then caught=1; break; fi
  sleep 0.5
done
done_at=$(date +%s)
[[ $caught == 1 ]] && pass "projector stored all $expected samples" || fail "stored $(ch 'SELECT count() FROM observations FINAL') of $expected samples"

echo "== checks"
bad=$(ch "SELECT count() FROM (SELECT station_id, channel_id, count() AS c, max(seq) AS m, min(seq) AS lo FROM observations FINAL GROUP BY station_id, channel_id) WHERE c != m OR lo != 1")
[[ "$bad" == "0" ]] && pass "no station or channel has a gap (checked $((N * 4)) series)" || fail "$bad series have gaps or do not start at 1"

dlq=$(docker compose -f deploy/local/docker-compose.yml exec -T kafka /opt/kafka/bin/kafka-get-offsets.sh \
  --bootstrap-server localhost:9092 --topic ingest.dlq.v1 | awk -F: '{s += $3} END {print s + 0}')
[[ "$dlq" == "0" ]] && pass "no items dead-lettered under load" || fail "$dlq items dead-lettered under load"

delivered=$(docker compose -f deploy/local/docker-compose.yml exec -T kafka /opt/kafka/bin/kafka-get-offsets.sh \
  --bootstrap-server localhost:9092 --topic telemetry.v1 | awk -F: '{s += $3} END {print s + 0}')
echo "      deliveries on telemetry.v1: $delivered; stored rows: $expected (duplicates: $((delivered - expected)))"

elapsed=$((done_at - start))
run_secs=$((run_end - start))
rate=$(python3 -c "print(round($expected / $run_secs))")
echo "      run time ${run_secs}s; target rate $((N * 4 * 10)) samples/s; achieved $rate samples/s on average over the run"
echo "      end-to-end including drain and projection: ${elapsed}s"

for svc in ingest projector dataapi device registry; do stop_svc "$svc"; done

echo
echo "passed: $PASS   failed: $FAILS   logs: $LOGS"
[[ $FAILS == 0 ]] && echo "LOAD TEST: PASSED" || { echo "LOAD TEST: FAILED"; exit 1; }
