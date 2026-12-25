#!/usr/bin/env bash
# Rehearses the site survey and acceptance end to end on the local stack:
#
#   1. survey     screamsim (synthetic) ──TCP──▶ screamcap record      a recording, as at the office
#                 screamcap inspect (framing, versions, gaps, latency) and screamcap gcf (GCF files, as Scream! writes)
#   2. replay     screamsim -capture ──TCP──▶ gateway A and B ──▶ ingest ──▶ Kafka ──▶ wavearchive, fdsnws
#                 with live loss (resend recovery), dropped connections, and a gateway killed mid-run.
#                 Gateway B authenticates with a device certificate on ingest's mTLS listener and is
#                 certificate-only, so its bearer token is refused.
#   3. accept     screamsim verify -capture: every recorded block is in the archive, sample-exact (Go decoder)
#                 gcf_exactness.py: the GCF files decoded by ObsPy equal what dataselect returns (independent decoder)
#
# At the site, step 1 runs against the real Scream! and step 3 against Scream's own GCF files.
# Needs Docker (the local stack) and SCI_PYTHON: a Python with ObsPy (the check in step 3 is skipped without it).
# It restarts the dependency stack, so it stops `make demo`.
set -uo pipefail
cd "$(dirname "$0")/../.."
ROOT=$(pwd)
STATE="$ROOT/.state/e2e-capture"
LOGS="$STATE/logs"
BIN="$ROOT/bin"
CONFIG="$ROOT/deploy/local/config"
RECORD_SECONDS=${RECORD_SECONDS:-90}
SCI_PYTHON=${SCI_PYTHON:-}
ADMIN=dev-admin-00000000000000000003
rm -rf "$STATE"
mkdir -p "$LOGS"

export KAFKA_BROKERS=localhost:9092 AUTHZ_URL=http://localhost:18060
export TOKENS_FILE=deploy/local/config/tokens.json
export STATIONS_REGISTRY_URL=http://localhost:8082 STATIONS_REGISTRY_TOKEN=dev-svc-stations-reader-000000014
# The stream inventory comes from the registry, which seeds it from deploy/local/config/inventory.json.
export INVENTORY_REGISTRY_URL=http://localhost:8082 INVENTORY_REGISTRY_TOKEN=dev-svc-stations-reader-000000014
ARCH_ENV=("ARCHIVE_DIR=$STATE/archive")

PASS=0
FAILS=0
pass() { PASS=$((PASS + 1)); echo "PASS  $*"; }
fail() { FAILS=$((FAILS + 1)); echo "FAIL  $*"; }
say() { echo; echo "== $*"; }
run_svc() { local name=$1; shift; env "$@" >>"$LOGS/$name.log" 2>&1 & echo $! >"$STATE/$name.pid"; }
stop_svc() {
  local name=$1 sig=${2:-TERM} pid
  [[ -f "$STATE/$name.pid" ]] || return 0
  pid=$(cat "$STATE/$name.pid")
  kill "-$sig" "$pid" 2>/dev/null || true
  for _ in $(seq 1 300); do kill -0 "$pid" 2>/dev/null || break; sleep 0.2; done
  rm -f "$STATE/$name.pid"
}
wait_http() { for _ in $(seq 1 100); do curl -sf -o /dev/null "$1" && return 0; sleep 0.2; done; return 1; }
cleanup() { for s in source replay gateway-a gateway-b wavearchive ingest fdsnws device registry; do stop_svc "$s"; done; }
trap cleanup EXIT
start_gateway() {
  if [[ $1 == a ]]; then
    run_svc gateway-a "GATEWAY_TOKEN=dev-gateway-a-00000000000000000a" "GATEWAY_DATA_DIR=$STATE/gw-a" "$BIN/gateway" -config "$CONFIG/gw-dev-a.json"
  else
    run_svc gateway-b "GATEWAY_TLS_CERT=$PKI/gw-dev-b.crt" "GATEWAY_TLS_KEY=$PKI/gw-dev-b.key" "GATEWAY_TLS_CA=$PKI/region.pem" \
      "GATEWAY_INGEST_URL=https://localhost:8443" "GATEWAY_FLEET_URL=https://localhost:8444" "GATEWAY_DATA_DIR=$STATE/gw-b" \
      "$BIN/gateway" -config "$CONFIG/gw-dev-b.json"
  fi
}
PKI="$STATE/pki"

say "build"
for n in ingest wavearchive fdsnws registry device; do (cd platform && go build -o "$BIN/$n" "./cmd/$n") || exit 1; done
for n in gateway screamsim screamcap; do (cd edge && go build -o "$BIN/$n" "./cmd/$n") || exit 1; done

# --- 1. survey ----------------------------------------------------------------------------------------
say "survey: record ${RECORD_SECONDS}s from a Scream! server"
run_svc source "$BIN/screamsim" serve -listen 127.0.0.1:15671 -streams "$CONFIG/sim-streams.json" \
  -state "$STATE/source-state.json" -start-seq 65400
sleep 1
"$BIN/screamcap" record -addr 127.0.0.1:15671 -out "$STATE/capture" -duration "${RECORD_SECONDS}s" 2>>"$LOGS/screamcap.log"
stop_svc source
"$BIN/screamcap" inspect -in "$STATE/capture" -map-out "$STATE/map-draft.json" >"$STATE/inspect.json" 2>>"$LOGS/screamcap.log"
ok=$(python3 - "$STATE/inspect.json" <<'PY'
import json, sys
r = json.load(open(sys.argv[1]))
data = [s for s in r["streams"] if s["kind"] == "data"]
good = r["versions"] == {"40": r["packets"]} and r["v40_sequence_gaps"] == 0 and r["resync_bytes"] == 0 \
    and not r["decode_errors"] and len(data) >= 18 and all(s["gaps"] == 0 and s["duplicates"] == 0 for s in data)
print(1 if good else 0, r["packets"], len(data))
PY
)
read -r good packets nstreams <<<"$ok"
[[ $good == 1 ]] && pass "recording is clean: $packets packets, $nstreams data streams, no gaps, resyncs or decode errors" \
  || fail "recording inspection (see $STATE/inspect.json)"
"$BIN/screamcap" gcf -in "$STATE/capture" -out "$STATE/gcf" 2>>"$LOGS/screamcap.log"
nfiles=$(find "$STATE/gcf" -name '*.gcf' | wc -l | tr -d ' ')
[[ $nfiles -gt 0 ]] && pass "GCF files written ($nfiles)" || fail "no GCF files"

# --- 2. replay ----------------------------------------------------------------------------------------
say "dependencies (clean slate)"
./scripts/local/stack-down.sh >/dev/null 2>&1
./scripts/local/stack-up.sh >/dev/null || { echo "dependencies failed to start"; exit 1; }

say "replay through gateways with failures"
scripts/pki/dev-pki.sh "$PKI" gw-dev-b >/dev/null
run_svc registry "REGISTRY_ADDR=:8082" "REGISTRY_DATA_DIR=$STATE/registry" "$BIN/registry"
wait_http http://localhost:8082/readyz || { echo "registry did not start; see $LOGS"; exit 1; }
# The gateways read their stream mappings from the registry through the device service.
run_svc device "DEVICE_ADDR=:8084" "DEVICE_STATE_FILE=$STATE/device.json" "DEVICE_MTLS_ADDR=:8444" "DEVICE_TLS_CERT=$PKI/server.crt" \
  "DEVICE_TLS_KEY=$PKI/server.key" "DEVICE_CLIENT_CA=$PKI/devices.pem" "AUTH_CERT_ONLY_DEVICES=gw-dev-b" "$BIN/device"
wait_http http://localhost:8084/readyz || { echo "device service did not start; see $LOGS"; exit 1; }
run_svc ingest "INGEST_ADDR=:8081" "INGEST_MTLS_ADDR=:8443" "INGEST_TLS_CERT=$PKI/server.crt" "INGEST_TLS_KEY=$PKI/server.key" \
  "INGEST_CLIENT_CA=$PKI/devices.pem" "AUTH_CERT_ONLY_DEVICES=gw-dev-b" "$BIN/ingest"
run_svc wavearchive "WAVEARCHIVE_ADDR=:8087" "${ARCH_ENV[@]}" "$BIN/wavearchive"
run_svc fdsnws "FDSNWS_ADDR=:8088" "${ARCH_ENV[@]}" "$BIN/fdsnws"
run_svc replay "$BIN/screamsim" serve -listen 127.0.0.1:15670 -capture "$STATE/capture" -speed 3 \
  -state "$STATE/replay-state.json" -start-seq 65500 -skip-live 0.03 -drop-every 15s
start_gateway a
start_gateway b
for url in http://localhost:8081/healthz http://localhost:8087/healthz http://localhost:8088/readyz http://127.0.0.1:8092/healthz http://127.0.0.1:8093/healthz; do
  wait_http "$url" || { echo "service at $url did not start; see $LOGS"; exit 1; }
done
sleep 8
echo "kill -9 gateway A"
stop_svc gateway-a KILL
sleep 4
start_gateway a

for _ in $(seq 1 $((RECORD_SECONDS + 60))); do
  done_flag=$(python3 -c "import json; print(json.load(open('$STATE/replay-state.json')).get('done', False))" 2>/dev/null || echo False)
  [[ $done_flag == True ]] && break
  sleep 1
done
[[ $done_flag == True ]] && pass "replay finished" || fail "replay did not finish"

code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer dev-gateway-b-00000000000000000b" \
  -H "X-Gateway-Id: gw-dev-b" --data-binary @/dev/null http://localhost:8081/v1/waveforms:upload)
[[ $code == 401 ]] && pass "gateway B's bearer token is refused: it is certificate-only ($code)" || fail "certificate-only gateway B uploaded with a token ($code)"
code=$(curl -s -o /dev/null -w '%{http_code}' --cacert "$PKI/region.pem" -X POST https://localhost:8443/v1/waveforms:upload || true)
[[ $code == 000 ]] && pass "the mTLS listener refuses a client without a device certificate" || fail "mTLS listener answered without a certificate ($code)"
b_up=$(curl -sf http://127.0.0.1:8093/v1/status | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['counters']['records_uploaded'])" 2>/dev/null || echo 0)
[[ ${b_up:-0} -gt 0 ]] && pass "gateway B uploaded $b_up records over mTLS" || fail "gateway B uploaded nothing over mTLS"

# --- 3. accept ----------------------------------------------------------------------------------------
say "acceptance"
verified=0
for _ in $(seq 1 60); do
  if "$BIN/screamsim" verify -fdsn http://localhost:8088 -token "$ADMIN" -state "$STATE/replay-state.json" \
      -map "$CONFIG/scream-map.json" >"$STATE/verify.json" 2>>"$LOGS/verify.log"; then verified=1; break; fi
  sleep 2
done
summary=$(python3 -c "
import json; r = json.load(open('$STATE/verify.json'))
s = r['streams']; print(len(s), sum(x['found_records'] for x in s), sum(x['missing']+x['mismatched']+x['unexpected'] for x in s))" 2>/dev/null)
read -r ns found bad <<<"$summary"
[[ $verified == 1 ]] && pass "archive is sample-exact against the recording: $ns streams, $found blocks, $bad problems" \
  || fail "archive against the recording ($bad problems; see $STATE/verify.json)"

if [[ -n $SCI_PYTHON ]]; then
  if KALDERA_TOKEN=$ADMIN "$SCI_PYTHON" -I scripts/test/acceptance/gcf_exactness.py --gcf "$STATE/gcf" \
      --map "$CONFIG/scream-map.json" --report "$STATE/gcf-exactness.json" >/dev/null 2>>"$LOGS/gcf-exactness.log"; then
    pass "ObsPy reads the GCF files and every sample and start time equals dataselect"
  else
    fail "GCF files against dataselect (see $STATE/gcf-exactness.json)"
  fi
else
  echo "SKIP  independent GCF check (set SCI_PYTHON to a Python with ObsPy)"
fi

echo
echo "== result: $PASS passed, $FAILS failed (logs in $LOGS)"
[[ $FAILS -eq 0 ]]
