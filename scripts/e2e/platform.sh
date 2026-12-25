#!/usr/bin/env bash
# End-to-end test. It starts from a clean Kafka and ClickHouse, runs every service, and injects failures:
#   - the ingest service goes down for about 15 seconds while the agent keeps sampling
#   - the agent is killed with SIGKILL and restarted from its buffer
#   - the agent is stopped gracefully and drains its buffer
# Then it checks that:
#   1. no sequence number is missing for any channel (no loss)
#   2. the stored sequence matches what the agent generated (nothing extra, nothing lost)
#   3. replaying an acknowledged observation does not change the stored data (idempotent)
#   4. an invalid item is dead-lettered and counted, and the rest of its batch is accepted
#   5. tokens are enforced: no token, a wrong station, and a tenant app reading another station
#
# Exit status is 0 only if every check passes.
set -uo pipefail
cd "$(dirname "$0")/../.."
ROOT=$(pwd)

STATE="$ROOT/.state/e2e"
LOGS="$STATE/logs"
BIN="$ROOT/bin"
rm -rf "$STATE"
mkdir -p "$LOGS" "$BIN"

# Endpoints and dev credentials (see deploy/local/config).
INGEST=http://localhost:8081
DEVICE=http://localhost:8084
DATAAPI=http://localhost:8085
CH_URL=http://localhost:18123
CH_USER=kaldera
CH_PASS=kaldera-dev
ADMIN=dev-admin-00000000000000000003
ST01_TOKEN=dev-device-ST01-0000000000000001
ST02_TOKEN=dev-device-ST02-0000000000000002
APP_TOKEN=dev-app-sample-0000000000000004
CHANNELS="tilt-x tilt-y battery-v seismic-rms"

export KAFKA_BROKERS=localhost:9092 AUTHZ_URL=http://localhost:18060
export CLICKHOUSE_URL=$CH_URL CLICKHOUSE_USER=$CH_USER CLICKHOUSE_PASSWORD=$CH_PASS
export TOKENS_FILE=deploy/local/config/tokens.json
export STATIONS_REGISTRY_URL=http://localhost:8082 STATIONS_REGISTRY_TOKEN=dev-svc-stations-reader-000000014
export DEVICE_STATE_FILE="$STATE/device.json"

PASS=0
FAILS=0
pass() { PASS=$((PASS + 1)); echo "PASS  $*"; }
fail() { FAILS=$((FAILS + 1)); echo "FAIL  $*"; }
check() { if [[ "$1" == "1" ]]; then pass "$2"; else fail "$2"; fi; }
say() { echo; echo "== $*"; }

# --- process helpers -------------------------------------------------------------------------

run_svc() {
  local name=$1
  shift
  env "$@" >>"$LOGS/$name.log" 2>&1 &
  echo $! >"$STATE/$name.pid"
}

stop_svc() { # stop_svc name [signal]
  local name=$1 sig=${2:-TERM} pid
  [[ -f "$STATE/$name.pid" ]] || return 0
  pid=$(cat "$STATE/$name.pid")
  kill "-$sig" "$pid" 2>/dev/null || true
  for _ in $(seq 1 150); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.2
  done
  rm -f "$STATE/$name.pid"
}

wait_http() { # wait_http url
  for _ in $(seq 1 100); do
    curl -sf -o /dev/null "$1" && return 0
    sleep 0.2
  done
  return 1
}

# --- api helpers -----------------------------------------------------------------------------

# http_code token method url [json]  -> prints the status code and leaves the body in $STATE/body
http_code() {
  local token=$1 method=$2 url=$3 data=${4:-}
  local args=(-s -o "$STATE/body" -w '%{http_code}' -X "$method" -H "Authorization: Bearer $token")
  if [[ -n "$data" ]]; then
    args+=(-H 'Content-Type: application/json' --data "$data")
  fi
  curl "${args[@]}" "$url"
}

ch() { # ch sql -> prints the result
  curl -sf -H "X-ClickHouse-User: $CH_USER" -H "X-ClickHouse-Key: $CH_PASS" --data-binary "$1" "$CH_URL/"
}

json_get() { # json_get file expression
  python3 -c "import json,sys; d=json.load(open(sys.argv[1])); print($2)" "$1"
}

kafka_delivered() { # total messages on telemetry.v1, summed over partitions
  docker compose -f deploy/local/docker-compose.yml exec -T kafka /opt/kafka/bin/kafka-get-offsets.sh \
    --bootstrap-server localhost:9092 --topic telemetry.v1 | awk -F: '{s += $3} END {print s + 0}'
}

sim_seq() { # sim_seq channel -> samples the agent generated (from its sampler report, written on graceful stop)
  python3 -c "import json,sys; print(json.load(open('$STATE/st01/sampler-report.json'))['generated'].get(sys.argv[1], 0))" "$1"
}

gaps_for() { # gaps_for channel -> body of the gaps endpoint
  http_code "$ADMIN" GET "$DATAAPI/v1/channels/ST01/$1/gaps" >/dev/null
  cat "$STATE/body"
}

# --- build and start -------------------------------------------------------------------------

say "build"
for name in registry ingest projector dataapi device; do
  (cd platform && go build -o "$BIN/$name" "./cmd/$name") || { echo "build $name failed"; exit 1; }
done
(cd edge && go build -o "$BIN/agent" ./cmd/agent) || { echo "build agent failed"; exit 1; }

say "dependencies (clean slate)"
./scripts/local/stack-down.sh >/dev/null 2>&1
./scripts/local/stack-up.sh || { echo "dependencies failed to start"; exit 1; }

say "services"
run_svc registry "REGISTRY_ADDR=:8082" "REGISTRY_DATA_DIR=$STATE/registry" "$BIN/registry"
wait_http http://localhost:8082/readyz || { echo "registry did not start; see $LOGS"; exit 1; }
run_svc device "DEVICE_ADDR=:8084" "$BIN/device"
run_svc ingest "INGEST_ADDR=:8081" "$BIN/ingest"
run_svc projector "PROJECTOR_ADDR=:8086" "$BIN/projector"
run_svc dataapi "DATAAPI_ADDR=:8085" "$BIN/dataapi"
for url in "$DEVICE/healthz" "$INGEST/healthz" "$DATAAPI/healthz" "http://localhost:8086/healthz"; do
  wait_http "$url" || { echo "service at $url did not start; see $LOGS"; exit 1; }
done
pass "all services healthy"

# Fast sampling for the test, set through the desired-state API (also exercises that path).
code=$(http_code "$ADMIN" PUT "$DEVICE/v1/stations/ST01/desired-state" '{"sample_interval_ms":100}')
check "$([[ $code == 200 ]] && echo 1)" "desired state set (HTTP $code)"

run_agent() { # run_agent [extra VAR=value]
  run_svc agent-st01 "STATION_ID=ST01" "DEVICE_TOKEN=$ST01_TOKEN" "INGEST_URL=$INGEST" "DEVICE_URL=$DEVICE" \
    "DATA_DIR=$STATE/st01" "TICK_MS=100" "ANOMALY_EVERY=200" "BATCH_MAX=500" "${1:-FAULT_CRASH_BEFORE_ACK=0}" "$BIN/agent"
}

# --- crash injection: the agent dies after 10 uploads were accepted and before their acks were recorded.
# On restart it resends those records, so the store must collapse the duplicates.
say "agent crash injected after 10 accepted uploads (between upload and ack)"
run_agent FAULT_CRASH_BEFORE_ACK=10
for _ in $(seq 1 100); do
  kill -0 "$(cat "$STATE/agent-st01.pid")" 2>/dev/null || break
  sleep 0.2
done
grep -q "injected crash before ack" "$LOGS/agent-st01.log" && pass "agent crashed at the injected point" || fail "agent did not crash at the injected point"
rm -f "$STATE/agent-st01.pid"
run_agent

# --- failure timeline ------------------------------------------------------------------------

say "running: ingest outage at t=10s for 15s; agent SIGKILL at t=30s; graceful stop at t=45s"
sleep 10
echo "t=10s  ingest down (agent keeps sampling and buffering)"
stop_svc ingest TERM

sleep 14
echo "t=24s  checking that the agent is buffering during the outage"
http_code "$ADMIN" GET "$DEVICE/v1/stations/status" >/dev/null
pending=$(json_get "$STATE/body" "next(s['pending_bytes'] for s in d['stations'] if s['station_id']=='ST01')")
check "$([[ ${pending:-0} -gt 0 ]] && echo 1)" "agent buffers during outage (pending_bytes=$pending)"

echo "t=24s  ingest up again"
run_svc ingest "INGEST_ADDR=:8081" "$BIN/ingest"
wait_http "$INGEST/healthz" || { echo "ingest did not restart"; exit 1; }

sleep 6
echo "t=30s  agent SIGKILL (hard crash)"
stop_svc agent-st01 KILL
sleep 2
echo "t=32s  agent restarted from its buffer"
run_agent

sleep 13
echo "t=45s  agent graceful stop (drains buffer)"
stop_svc agent-st01 TERM
grep -q "agent stopped cleanly" "$LOGS/agent-st01.log" && pass "agent reported clean stop" || fail "agent did not report a clean stop (see $LOGS/agent-st01.log)"

# --- wait for the projector to catch up ------------------------------------------------------

say "waiting for projector to catch up"
caught_up=0
for _ in $(seq 1 150); do
  all=1
  for ch_id in $CHANNELS; do
    want=$(sim_seq "$ch_id")
    gaps_for "$ch_id" >/dev/null
    got=$(json_get "$STATE/body" "d['max_seq']")
    [[ "$got" == "$want" ]] || { all=0; break; }
  done
  if [[ $all == 1 ]]; then caught_up=1; break; fi
  sleep 0.5
done
check "$caught_up" "projector caught up with every channel"

# --- checks ----------------------------------------------------------------------------------

say "1 and 2: no gaps, nothing extra, nothing lost"
for ch_id in $CHANNELS; do
  want=$(sim_seq "$ch_id")
  gaps_for "$ch_id" >/dev/null
  missing=$(json_get "$STATE/body" "d['missing']")
  count=$(json_get "$STATE/body" "d['count']")
  maxs=$(json_get "$STATE/body" "d['max_seq']")
  check "$([[ $missing == 0 ]] && echo 1)" "$ch_id: no missing sequence numbers (missing=$missing)"
  check "$([[ $maxs == "$want" && $count == "$want" ]] && echo 1)" "$ch_id: stored count=$count, max_seq=$maxs, agent produced $want"
done

# Kafka offsets are exact. Every message on the topic is one delivery, so the difference from the
# deduplicated row count is the number of duplicate deliveries the store had to collapse.
delivered=$(kafka_delivered)
final=$(ch "SELECT count() FROM observations FINAL")
dups=$((delivered - final))
echo "      deliveries on telemetry.v1=$delivered, rows after dedupe=$final, duplicate deliveries=$dups"
check "$([[ $dups -ge 1 ]] && echo 1)" "duplicate deliveries from the crash before ack were collapsed by the store (>= 1 expected)"

say "3: replaying an acknowledged observation changes nothing"
http_code "$ADMIN" GET "$DATAAPI/v1/observations?station=ST01&channel=tilt-x&limit=1" >/dev/null
item=$(python3 -c "import json; print(json.dumps(json.load(open('$STATE/body'))['items'][0]))")
replay=$(python3 -c "import json,sys; o=json.loads(sys.argv[1]); print(json.dumps({'station_id':'ST01','batch_id':'replay-1','items':[{'station_id':o['station_id'],'channel_id':o['channel_id'],'seq':o['seq'],'time':o['time'],'value':o['value'],'unit':o['unit'],'quality':o['quality']}]}))" "$item")
before_val=$(python3 -c "import json,sys; print(json.loads(sys.argv[1])['value'])" "$item")
code=$(http_code "$ST01_TOKEN" POST "$INGEST/v1/batches" "$replay")
echo "      replay HTTP $code"
sleep 4
ch "OPTIMIZE TABLE observations FINAL" >/dev/null
after=$(ch "SELECT count() FROM observations FINAL")
http_code "$ADMIN" GET "$DATAAPI/v1/observations?station=ST01&channel=tilt-x&limit=1" >/dev/null
after_val=$(json_get "$STATE/body" "d['items'][0]['value']")
check "$([[ $code == 200 && $after == "$final" && $before_val == "$after_val" ]] && echo 1)" "replayed batch: count unchanged ($final -> $after), value unchanged ($before_val)"

say "4: invalid item is dead-lettered; the rest of its batch is accepted"
# One item with the wrong unit (must be dead-lettered) and one already-stored observation (accepted, deduplicated).
# A new sequence number would add a sample to the series, so the valid item reuses an existing one.
now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
mixed=$(python3 - "$now" "$replay" <<'PY'
import json, sys
now, replay = sys.argv[1], json.loads(sys.argv[2])
bad = {"station_id": "ST01", "channel_id": "tilt-x", "seq": 999999999, "time": now, "value": 1.0, "unit": "mm", "quality": 0}
print(json.dumps({"station_id": "ST01", "batch_id": "mixed-1", "items": [bad, replay["items"][0]]}))
PY
)
code=$(http_code "$ST01_TOKEN" POST "$INGEST/v1/batches" "$mixed")
body=$(cat "$STATE/body")
rejected=$(python3 -c "import json,sys; print(json.loads(sys.argv[1]).get('rejected',-1))" "$body" 2>/dev/null)
accepted=$(python3 -c "import json,sys; print(json.loads(sys.argv[1]).get('accepted',-1))" "$body" 2>/dev/null)
check "$([[ $code == 200 && $rejected == 1 && $accepted == 1 ]] && echo 1)" "mixed batch: accepted=$accepted rejected=$rejected (HTTP $code)"
sleep 1
dlq=$(docker compose -f deploy/local/docker-compose.yml exec -T kafka /opt/kafka/bin/kafka-console-consumer.sh \
  --bootstrap-server localhost:9092 --topic ingest.dlq.v1 --from-beginning --max-messages 50 --timeout-ms 15000 2>/dev/null || true)
check "$(grep -q 'unit mismatch' <<<"$dlq" && echo 1)" "dead-letter topic holds the rejected item with its reason"

say "5: tokens are enforced"
code=$(http_code "" POST "$INGEST/v1/batches" '{"station_id":"ST01","items":[]}')
check "$([[ $code == 401 ]] && echo 1)" "ingest without token is refused (HTTP $code)"
code=$(http_code "$ST02_TOKEN" POST "$INGEST/v1/batches" '{"station_id":"ST01","items":[]}')
check "$([[ $code == 403 ]] && echo 1)" "ST02 device token cannot upload for ST01 (HTTP $code)"
code=$(http_code "$APP_TOKEN" GET "$DATAAPI/v1/observations?station=ST02&channel=tilt-x")
check "$([[ $code == 403 ]] && echo 1)" "tenant app cannot read ST02 (HTTP $code)"
code=$(http_code "$APP_TOKEN" GET "$DATAAPI/v1/observations?station=ST01&channel=tilt-x")
check "$([[ $code == 200 ]] && echo 1)" "tenant app can read ST01 (HTTP $code)"
code=$(http_code "$APP_TOKEN" GET "$DATAAPI/v1/catalog")
check "$([[ $code == 200 ]] && grep -q rsam "$STATE/body" && echo 1)" "catalog lists the applications (HTTP $code)"


# --- shutdown --------------------------------------------------------------------------------

say "shutdown"
stop_svc dataapi TERM
stop_svc projector TERM
stop_svc ingest TERM
stop_svc device TERM
stop_svc registry TERM

say "result"
echo "passed: $PASS   failed: $FAILS"
echo "logs:   $LOGS"
if [[ $FAILS -gt 0 ]]; then
  exit 1
fi
echo "End-to-end: all checks passed"
