#!/usr/bin/env bash
# The gateway's stream mapping lives in the registry and reaches the gateway as its desired state, end to end, with
# the real registry, device service, ingest and gateway as binaries and a simulated Scream! server:
#   1. the gateway's file names no mapping: with DL2406 left out of the registry's mapping, its streams are kept as
#      unmapped and listed, and nothing of ST06 is uploaded;
#   2. only the gateway reads its desired state (an operator's token is refused), with the version as ETag (304);
#      a viewer cannot change the mapping;
#   3. mapping DL2406 in the registry reaches the running gateway without a restart: the version it reports follows,
#      the unmapped list empties and ST06 is uploaded, including the blocks kept while it was unmapped;
#   4. the desired state is kept: with the device service stopped, a restarted gateway runs the same mapping.
# Needs the local dependencies (scripts/local/stack-up.sh: OpenFGA and Kafka).
set -uo pipefail
cd "$(dirname "$0")/../.."
ROOT=$(pwd)
STATE="$ROOT/.state/e2e-gateway-mapping"
LOGS="$STATE/logs"
BIN="$ROOT/bin"
CONFIG="$ROOT/deploy/local/config"
rm -rf "$STATE"
mkdir -p "$LOGS" "$BIN"

REG=http://localhost:8082
DEV=http://localhost:8084
GWA=http://127.0.0.1:8092
ADMIN=dev-admin-00000000000000000003
VIEWER=dev-viewer-xz-0000000000000005
TOKEN_A=dev-gateway-a-00000000000000000a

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
cleanup() { for s in gateway-a screamsim ingest device registry; do stop_svc "$s"; done; }
trap cleanup EXIT
start_gateway() { run_svc gateway-a "GATEWAY_TOKEN=$TOKEN_A" "GATEWAY_DATA_DIR=$STATE/gw-a" "$BIN/gateway" -config "$CONFIG/gw-dev-a.json"; }
status() { curl -sf "$GWA/v1/status" | python3 -c "import json,sys; d=json.load(sys.stdin); print($1)" 2>/dev/null; }
until_true() { # until_true seconds python-expression-over-status
  for _ in $(seq 1 $(($1 * 5))); do [[ $(status "$2") == True ]] && return 0; sleep 0.2; done
  return 1
}
put_mapping() { # put_mapping token without-system → HTTP code
  python3 - "$CONFIG/network.json" "$2" >"$STATE/body.json" <<'PY'
import json, sys
g = next(g for g in json.load(open(sys.argv[1]))["gateways"] if g["id"] == "gw-dev-a")
s = g["sources"][0]
print(json.dumps({"kind": s["kind"], "streams": [x for x in s["streams"] if x["system_id"] != sys.argv[2]]}))
PY
  curl -s -o "$STATE/put.out" -w '%{http_code}' -X PUT -H "Authorization: Bearer $1" -H 'Content-Type: application/json' \
    --data-binary @"$STATE/body.json" "$REG/v1/gateways/gw-dev-a/sources/scream"
}
registry_version() { curl -sf -H "Authorization: Bearer $TOKEN_A" "$DEV/v1/gateways/gw-dev-a/desired-state" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("version",""))'; }

say "build"
for n in registry device ingest; do (cd platform && go build -o "$BIN/$n" "./cmd/$n") || exit 1; done
for n in gateway screamsim; do (cd edge && go build -o "$BIN/$n" "./cmd/$n") || exit 1; done
./scripts/local/stack-up.sh >/dev/null || { echo "dependencies failed to start"; exit 1; }

say "services"
run_svc registry "REGISTRY_ADDR=:8082" "REGISTRY_DATA_DIR=$STATE/registry" "$BIN/registry"
wait_http "$REG/readyz" || { echo "registry did not start; see $LOGS"; exit 1; }
run_svc device "DEVICE_ADDR=:8084" "DEVICE_STATE_FILE=$STATE/device.json" "$BIN/device"
run_svc ingest "INGEST_ADDR=:8081" "$BIN/ingest"
run_svc screamsim "$BIN/screamsim" serve -listen 127.0.0.1:15670 -streams "$CONFIG/sim-streams.json" -state "$STATE/sim-state.json"
for url in "$DEV/readyz" http://localhost:8081/healthz; do wait_http "$url" || { echo "$url did not start; see $LOGS"; exit 1; }; done

# --- 1. no mapping in the file; DL2406 left out of the registry's --------------------------------------
say "the mapping comes from the registry"
python3 -c "import json,sys; d=json.load(open(sys.argv[1])); sys.exit(1 if {'map','canary_sid','probes'} & d.keys() else 0)" "$CONFIG/gw-dev-a.json" \
  && pass "gw-dev-a.json holds no mapping, canary or probes" || fail "gw-dev-a.json still holds site data"
code=$(put_mapping "$ADMIN" DL2406)
[[ $code == 200 ]] && pass "operator set the mapping without DL2406 ($code)" || fail "mapping without DL2406: $code $(cat "$STATE/put.out")"
sleep 6 # the device service reads the registry every 5 s
V1=$(registry_version)
start_gateway
wait_http "$GWA/healthz" || { echo "gateway did not start; see $LOGS"; exit 1; }
until_true 30 "d['desired_version'] == '$V1' and {u['system_id'] for u in d['unmapped']} - {'DL2499'} == {'DL2406'}" \
  && pass "the gateway runs version $V1 and lists DL2406 as unmapped" || fail "gateway did not apply $V1 or list DL2406: $(status "d['desired_version'], d['unmapped']")"
[[ $(status "any('ST06' in s['sid'] for s in d['streams'])") == False ]] && pass "nothing of ST06 is uploaded while unmapped" || fail "ST06 uploaded while unmapped"
KEPT=$(status "sum(u['blocks'] for u in d['unmapped'] if u['stream_id'] == 'ST06Z2')")

# --- 2. who may read and change it ------------------------------------------------------------------------
say "authorization"
code=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $ADMIN" "$DEV/v1/gateways/gw-dev-a/desired-state")
[[ $code == 403 ]] && pass "an operator cannot read the gateway's desired state ($code)" || fail "operator read the desired state ($code)"
code=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN_A" "$DEV/v1/gateways/gw-dev-b/desired-state")
[[ $code == 403 ]] && pass "gateway A cannot read gateway B's ($code)" || fail "gateway A read gateway B's ($code)"
code=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN_A" -H "If-None-Match: \"$V1\"" "$DEV/v1/gateways/gw-dev-a/desired-state")
[[ $code == 304 ]] && pass "unchanged desired state answers 304 to its ETag" || fail "If-None-Match: $code"
code=$(put_mapping "$VIEWER" NONE)
[[ $code == 403 ]] && pass "a viewer cannot change the mapping ($code)" || fail "viewer changed the mapping ($code)"

# --- 3. mapped live -------------------------------------------------------------------------------------
say "map DL2406 while the gateway runs"
PID=$(cat "$STATE/gateway-a.pid")
code=$(put_mapping "$ADMIN" NONE)
[[ $code == 200 ]] && pass "operator mapped DL2406 ($code)" || fail "mapping DL2406: $code $(cat "$STATE/put.out")"
sleep 6
V2=$(registry_version)
[[ -n $V2 && $V2 != "$V1" ]] && pass "the registry gives a new version ($V2)" || fail "version unchanged ($V1 → $V2)"
until_true 30 "d['desired_version'] == '$V2' and {u['system_id'] for u in d['unmapped']} <= {'DL2499'}" \
  && pass "the gateway applied $V2 and no longer lists DL2406 as unmapped" || fail "gateway did not apply $V2: $(status "d['desired_version'], d['unmapped']")"
kill -0 "$PID" 2>/dev/null && pass "without a restart (same process)" || fail "the gateway restarted"
until_true 30 "next((s['records'] for s in d['streams'] if s['sid'] == 'FDSN:XX_ST06_00_H_H_Z'), 0) >= ${KEPT:-1}" \
  && pass "ST06 HHZ uploaded, with the ${KEPT:-?} blocks kept while unmapped" || fail "ST06 kept blocks not delivered: $(status "[s for s in d['streams'] if 'ST06' in s['sid']]")"

# --- 4. kept for the next start --------------------------------------------------------------------------
say "restart with the platform away"
stop_svc device
stop_svc gateway-a
start_gateway
wait_http "$GWA/healthz" || fail "gateway did not restart"
until_true 20 "d['desired_version'] == '$V2' and d['sources'][0]['mapped_streams'] == 24" \
  && pass "with the device service down, the restarted gateway runs $V2 from its data directory" || fail "kept desired state not applied: $(status "d['desired_version'], d['sources']")"

echo
echo "passed $PASS, failed $FAILS (logs in $LOGS)"
[[ $FAILS == 0 ]]
