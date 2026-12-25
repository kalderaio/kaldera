#!/usr/bin/env bash
# A SeedLink 3.1 source end to end: the real registry, device service, ingest and gateway as binaries, and slsim as the
# SeedLink server (synthetic Steim-2 records, sequence numbers that wrap early, a backlog, and skipped numbers):
#   1. the SeedLink request and mapping come from the registry: the gateway connects, starts at the begin time,
#      uploads the mapped streams and lists the unmapped one (with its source) in its status and discovery;
#   2. mapping it in the registry reaches the running gateway: the data kept while it was unmapped is delivered;
#   3. a restarted gateway resumes after its last sequence number: no duplicates, no gap, across the 24-bit wrap;
#   4. sequence numbers the server skipped are counted as lost, never skipped silently;
#   5. ingest holds the SeedLink streams.
# Needs the local dependencies (scripts/local/stack-up.sh: OpenFGA and Kafka).
set -uo pipefail
cd "$(dirname "$0")/../.."
ROOT=$(pwd)
STATE="$ROOT/.state/e2e-edge-seedlink"
LOGS="$STATE/logs"
BIN="$ROOT/bin"
rm -rf "$STATE"
mkdir -p "$LOGS" "$BIN"

REG=http://localhost:8082
DEV=http://localhost:8084
INGEST=http://localhost:8081
GW=http://127.0.0.1:8092
SL=127.0.0.1:18100
ADMIN=dev-admin-00000000000000000003
TOKEN_A=dev-gateway-a-00000000000000000a
SKIP_EVERY=40

export KAFKA_BROKERS=localhost:9092 AUTHZ_URL=http://localhost:18060
export TOKENS_FILE=deploy/local/config/tokens.json
export STATIONS_REGISTRY_URL=$REG STATIONS_REGISTRY_TOKEN=dev-svc-stations-reader-000000014 STATIONS_REGISTRY_INTERVAL=5s
export INVENTORY_REGISTRY_URL=$REG INVENTORY_REGISTRY_TOKEN=dev-svc-stations-reader-000000014

PASS=0
FAILS=0
pass() { PASS=$((PASS + 1)); echo "PASS  $*"; }
fail() { FAILS=$((FAILS + 1)); echo "FAIL  $*"; }
say() { echo; echo "== $*"; }
run_svc() { local name=$1; shift; env "$@" >>"$LOGS/$name.log" 2>&1 & echo $! >"$STATE/$name.pid"; }
stop_svc() {
  local name=$1 pid
  [[ -f "$STATE/$name.pid" ]] || return 0
  pid=$(cat "$STATE/$name.pid")
  kill "$pid" 2>/dev/null || true
  for _ in $(seq 1 150); do kill -0 "$pid" 2>/dev/null || break; sleep 0.2; done
  rm -f "$STATE/$name.pid"
}
wait_http() { for _ in $(seq 1 100); do curl -sf -o /dev/null "$1" && return 0; sleep 0.2; done; return 1; }
cleanup() { for s in gateway slsim ingest device registry; do stop_svc "$s"; done; }
trap cleanup EXIT
status() { curl -sf "$GW/v1/status" | python3 -c "import json,sys; d=json.load(sys.stdin); sl=next((s for s in d['sources'] if s['id']=='office-sl'), {}); print($1)" 2>/dev/null; }
until_true() { # until_true seconds python-expression over d (status) and sl (the SeedLink source)
  for _ in $(seq 1 $(($1 * 5))); do [[ $(status "$2") == True ]] && return 0; sleep 0.2; done
  return 1
}
records() { status "next((s['records'] for s in d['streams'] if s['sid'] == '$1'), 0)"; }
put_source() { # put_source map-hhn(0|1) → HTTP code
  python3 - "$1" "$BEGIN" >"$STATE/body.json" <<'PY'
import json, sys
streams = [{"network": "XX", "station": s, "location": "00", "channel": "HHZ", "sid": f"FDSN:XX_{s}_00_H_H_Z"} for s in ("SL01", "SL02")]
if sys.argv[1] == "1":
    streams.append({"network": "XX", "station": "SL01", "location": "00", "channel": "HHN", "sid": "FDSN:XX_SL01_00_H_H_N"})
print(json.dumps({"kind": "seedlink", "seedlink": {"stations": ["XX_SL01", "XX_SL02"], "begin": sys.argv[2]}, "streams": streams}))
PY
  curl -s -o "$STATE/put.out" -w '%{http_code}' -X PUT -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' \
    --data-binary @"$STATE/body.json" "$REG/v1/gateways/gw-dev-a/sources/office-sl"
}
start_gateway() { run_svc gateway "GATEWAY_TOKEN=$TOKEN_A" "$BIN/gateway" -config "$STATE/gateway.json"; }

say "build"
for n in registry device ingest; do (cd platform && go build -o "$BIN/$n" "./cmd/$n") || exit 1; done
for n in gateway slsim; do (cd edge && go build -o "$BIN/$n" "./cmd/$n") || exit 1; done
./scripts/local/stack-up.sh >/dev/null || { echo "dependencies failed to start"; exit 1; }

say "services"
run_svc registry "REGISTRY_ADDR=:8082" "REGISTRY_DATA_DIR=$STATE/registry" "$BIN/registry"
wait_http "$REG/readyz" || { echo "registry did not start; see $LOGS"; exit 1; }
run_svc device "DEVICE_ADDR=:8084" "DEVICE_STATE_FILE=$STATE/device.json" "$BIN/device"
run_svc ingest "INGEST_ADDR=:8081" "$BIN/ingest"
# 16777100: the stations' sequence numbers wrap at 2^24 within the first minute or two.
run_svc slsim "$BIN/slsim" -listen "$SL" -streams XX.SL01.00.HHZ,XX.SL01.00.HHN,XX.SL02.00.HHZ -backlog 2m \
  -start-seq 16777100 -skip-every ${SKIP_EVERY}s -skip 3 -state "$STATE/slsim.json"
for url in "$DEV/readyz" "$INGEST/healthz"; do wait_http "$url" || { echo "$url did not start; see $LOGS"; exit 1; }; done
BEGIN=$(python3 -c "import datetime as d; print((d.datetime.now(d.timezone.utc)-d.timedelta(seconds=90)).strftime('%Y-%m-%dT%H:%M:%SZ'))")

cat >"$STATE/gateway.json" <<EOF
{"gateway_id": "gw-dev-a", "sources": [{"id": "office-sl", "kind": "seedlink", "addr": "$SL"}],
 "data_dir": "$STATE/gw", "ingest_url": "$INGEST", "fleet_url": "$DEV", "status_addr": "${GW#http://}"}
EOF

# --- 1. request and mapping from the registry -------------------------------------------------------------
say "the SeedLink request comes from the registry"
code=$(curl -s -o /dev/null -w '%{http_code}' -X DELETE -H "Authorization: Bearer $ADMIN" "$REG/v1/gateways/gw-dev-a/sources/scream")
[[ $code == 200 ]] && pass "gw-dev-a reads no Scream! source here ($code)" || fail "removing the Scream! source: $code"
code=$(put_source 0)
[[ $code == 200 ]] && pass "operator set the SeedLink source, SL01 HHN left unmapped ($code)" || fail "SeedLink source: $code $(cat "$STATE/put.out")"
sleep 6 # the device service reads the registry every 5 s
start_gateway
wait_http "$GW/healthz" || { echo "gateway did not start; see $LOGS"; exit 1; }
until_true 30 "sl.get('connected') and any(c['type']=='SeedLinkConnected' and c['status'] for c in d['conditions'])" \
  && pass "the gateway connected to slsim (SeedLinkConnected)" || fail "not connected: $(status "sl, d['conditions']")"
until_true 30 "any(c['type']=='DesiredStateApplied' and c['status'] for c in d['conditions'])" \
  && pass "desired state applied" || fail "desired state: $(status "d['conditions']")"
until_true 30 "{(u['source'], u.get('station'), u.get('channel')) for u in d['unmapped']} == {('office-sl', 'SL01', 'HHN')}" \
  && pass "SL01 HHN listed as unmapped, with its source" || fail "unmapped: $(status "d['unmapped']")"
disc=$(curl -sf "$GW/v1/discovery" | python3 -c "import json,sys; print(sum(1 for s in json.load(sys.stdin)['sources'] for x in s['streams'] if x.get('channel') == 'HHN'))")
[[ ${disc:-0} == 1 ]] && pass "discovery lists it as a mapping to fill in" || fail "discovery: $disc"
# The begin time is 90 s back: the first minute and a half arrives at once.
until_true 30 "next((s['records'] for s in d['streams'] if s['sid'] == 'FDSN:XX_SL02_00_H_H_Z'), 0) >= 80" \
  && pass "SL02 HHZ started at the begin time ($(records FDSN:XX_SL02_00_H_H_Z) records)" || fail "begin time not honoured: $(records FDSN:XX_SL02_00_H_H_Z) records"
[[ $(status "any('HHN' in s['sid'] for s in d['streams'])") == False ]] && pass "nothing of SL01 HHN is uploaded while unmapped" || fail "HHN uploaded while unmapped"
KEPT=$(status "sum(u['blocks'] for u in d['unmapped'])")

# --- 2. mapped live ---------------------------------------------------------------------------------------
say "map SL01 HHN while the gateway runs"
PID=$(cat "$STATE/gateway.pid")
code=$(put_source 1)
[[ $code == 200 ]] && pass "operator mapped SL01 HHN ($code)" || fail "mapping HHN: $code $(cat "$STATE/put.out")"
until_true 30 "d['unmapped'] == [] and next((s['records'] for s in d['streams'] if s['sid'] == 'FDSN:XX_SL01_00_H_H_N'), 0) >= ${KEPT:-1}" \
  && pass "HHN uploaded, with the ${KEPT:-?} records kept while unmapped" || fail "kept HHN records not delivered: $(status "d['unmapped'], d['streams']")"
kill -0 "$PID" 2>/dev/null && pass "without a restart (same process)" || fail "the gateway restarted"

# --- 3. resume after a restart ----------------------------------------------------------------------------
say "restart: resume after the last sequence number"
SEQ1=$(status "next(s['seq'] for s in sl['stations'] if s['station'] == 'XX_SL01')")
stop_svc gateway
sleep 5
start_gateway
wait_http "$GW/healthz" || fail "gateway did not restart"
until_true 30 "sl.get('packets', 0) > 10" && pass "the restarted gateway reads again" || fail "no packets after the restart: $(status sl)"
[[ $(status "d['counters']['duplicate_live'] == 0 and d['counters']['sequence_resets'] == 0") == True ]] \
  && pass "no duplicate and no reset: it asked for the next sequence number (was $SEQ1)" || fail "resume: $(status "d['counters']")"
until_true 120 "all(s.get('seq') is not None and s['seq'] < 16777100 for s in sl['stations'])" \
  && pass "both stations' sequence numbers wrapped at 2^24 ($(status "[s['seq'] for s in sl['stations']]"))" || fail "no wrap seen: $(status "sl['stations']")"

# --- 4. gaps --------------------------------------------------------------------------------------------
say "sequence numbers the server skipped"
until_true $((SKIP_EVERY + 20)) "sl['gaps'] >= 2 and sl['lost'] >= 6 and sl['lost'] % 3 == 0" \
  && pass "skipped numbers counted as lost ($(status "sl['gaps'], sl['lost']") gaps, packets)" || fail "gaps not counted: $(status sl)"
[[ $(status "d['counters']['blocks_lost'] == sl['lost']") == True ]] && pass "blocks_lost counter agrees" || fail "counters: $(status "d['counters']")"

# --- 5. ingest -------------------------------------------------------------------------------------------
say "ingest"
wm=$(curl -sf -H "Authorization: Bearer $ADMIN" "$INGEST/v1/waveforms/watermarks" | python3 -c "import json,sys; print(sorted(s['sid'] for s in json.load(sys.stdin)['streams'] if '_SL0' in s['sid']))")
[[ $wm == *XX_SL01_00_H_H_Z* && $wm == *XX_SL01_00_H_H_N* && $wm == *XX_SL02_00_H_H_Z* ]] && pass "ingest holds the SeedLink streams $wm" || fail "ingest watermarks: $wm"

echo
echo "passed $PASS, failed $FAILS (logs in $LOGS)"
[[ $FAILS == 0 ]]
