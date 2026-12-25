#!/usr/bin/env bash
# End-to-end test of the realtime seismic path, from a simulated Scream! server to the archive.
#
#   screamsim ──TCP──▶ gateway A ─┐
#             ──TCP──▶ gateway B ─┴─▶ ingest ─▶ Kafka waveform.mseed.v1 ─▶ wavearchive ─▶ SDS archive
#
# The simulator publishes 18 streams at 100 Hz plus status blocks and one unmapped stream. Its sequence numbers
# wrap past 65535, and 3% of blocks are never pushed live (a gateway must recover them by resend). Failures
# injected during the run:
#   - every connection to Scream! is dropped every 25 s
#   - gateway A is killed with SIGKILL and restarted
#   - ingest is stopped for about 15 s while both gateways keep buffering
#   - the archiver is killed with SIGKILL and restarted
# Then it checks that:
#   1. every block of every mapped stream is in the archive exactly, sample for sample (Go verifier)
#   2. both canary streams are complete and exact
#   3. libmseed reads the archive and agrees with the verifier's sample totals (when pymseed is available)
#   4. recovery by resend was exercised, and no block was lost
#   5. the copies from two gateways were collapsed by the archive, with no conflicts
#   6. the unmapped stream was discovered and reported
#   7. status blocks reached the archive as log streams
#   8. uploads without a token, or with another gateway's identity, are refused
#
# Exit status is 0 only if every check passes. Set PYMSEED_PYTHON to a Python with pymseed for check 3.
set -uo pipefail
cd "$(dirname "$0")/../.."
ROOT=$(pwd)

STATE="$ROOT/.state/e2e-waveform"
LOGS="$STATE/logs"
BIN="$ROOT/bin"
ARCHIVE="$STATE/archive"
# ARCHIVE_BACKEND=s3 runs the archive on the S3 store of the local stack (SeaweedFS) with the ClickHouse index
#. The default, sds, uses files under $ARCHIVE.
ARCHIVE_BACKEND=${ARCHIVE_BACKEND:-sds}
if [[ $ARCHIVE_BACKEND == s3 ]]; then
  ARCH_ENV=(ARCHIVE_BACKEND=s3 S3_ENDPOINT=localhost:18333 S3_ACCESS_KEY=kaldera-dev S3_SECRET_KEY=kaldera-dev-secret
    S3_BUCKET=kaldera-waveforms CLICKHOUSE_URL=http://localhost:18123 CLICKHOUSE_USER=kaldera CLICKHOUSE_PASSWORD=kaldera-dev
    FLUSH_INTERVAL=5s)
else
  ARCH_ENV=(ARCHIVE_BACKEND=sds "ARCHIVE_DIR=$ARCHIVE")
fi
CONFIG="$ROOT/deploy/local/config"
rm -rf "$STATE"
mkdir -p "$LOGS" "$BIN" "$ARCHIVE"

INGEST=http://localhost:8081
ARCH_URL=http://localhost:8087
GWA_URL=http://127.0.0.1:8092
GWB_URL=http://127.0.0.1:8093
TOKEN_A=dev-gateway-a-00000000000000000a
TOKEN_B=dev-gateway-b-00000000000000000b
ADMIN=dev-admin-00000000000000000003
PUBLISH_SECONDS=${PUBLISH_SECONDS:-150}  # long enough for two complete RSAM minutes

export KAFKA_BROKERS=localhost:9092 AUTHZ_URL=http://localhost:18060
export TOKENS_FILE=deploy/local/config/tokens.json
export STATIONS_REGISTRY_URL=http://localhost:8082 STATIONS_REGISTRY_TOKEN=dev-svc-stations-reader-000000014
# The stream inventory comes from the registry, which seeds it from deploy/local/config/inventory.json.
export INVENTORY_REGISTRY_URL=http://localhost:8082 INVENTORY_REGISTRY_TOKEN=dev-svc-stations-reader-000000014

PASS=0
FAILS=0
pass() { PASS=$((PASS + 1)); echo "PASS  $*"; }
fail() { FAILS=$((FAILS + 1)); echo "FAIL  $*"; }
check() { if [[ "$1" == "1" ]]; then pass "$2"; else fail "$2"; fi; }
say() { echo; echo "== $*"; }

run_svc() { # run_svc name env... command...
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
  for _ in $(seq 1 300); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.2
  done
  rm -f "$STATE/$name.pid"
}

wait_http() {
  for _ in $(seq 1 100); do
    curl -sf -o /dev/null "$1" && return 0
    sleep 0.2
  done
  return 1
}

cleanup() {
  for s in gateway-a gateway-b screamsim wavearchive ingest fdsnws seedlink device registry; do stop_svc "$s"; done
}
trap cleanup EXIT

start_gateway() { # start_gateway a|b
  local id=$1 token
  if [[ $id == a ]]; then token=$TOKEN_A; else token=$TOKEN_B; fi
  run_svc "gateway-$id" "GATEWAY_TOKEN=$token" "GATEWAY_DATA_DIR=$STATE/gw-$id" "$BIN/gateway" -config "$CONFIG/gw-dev-$id.json"
}

status_field() { # status_field url python-expression-over-d
  curl -sf "$1/v1/status" | python3 -c "import json,sys; d=json.load(sys.stdin); print($2)"
}

# --- build and start -------------------------------------------------------------------------

say "build"
for name in ingest wavearchive fdsnws seedlink registry device; do
  (cd platform && go build -o "$BIN/$name" "./cmd/$name") || { echo "build $name failed"; exit 1; }
done
for name in gateway screamsim; do
  (cd edge && go build -o "$BIN/$name" "./cmd/$name") || { echo "build $name failed"; exit 1; }
done

say "dependencies (clean slate)"
./scripts/local/stack-down.sh >/dev/null 2>&1
./scripts/local/stack-up.sh || { echo "dependencies failed to start"; exit 1; }

say "services"
run_svc registry "REGISTRY_ADDR=:8082" "REGISTRY_DATA_DIR=$STATE/registry" "$BIN/registry"
wait_http http://localhost:8082/readyz || { echo "registry did not start; see $LOGS"; exit 1; }
# The gateways read their stream mappings from the registry through the device service.
run_svc device "DEVICE_ADDR=:8084" "DEVICE_STATE_FILE=$STATE/device.json" "$BIN/device"
wait_http http://localhost:8084/readyz || { echo "device service did not start; see $LOGS"; exit 1; }
run_svc ingest "INGEST_ADDR=:8081" "$BIN/ingest"
run_svc wavearchive "WAVEARCHIVE_ADDR=:8087" "${ARCH_ENV[@]}" "$BIN/wavearchive"
run_svc fdsnws "FDSNWS_ADDR=:8088" "${ARCH_ENV[@]}" "$BIN/fdsnws"
run_svc seedlink "SEEDLINK_ADDR=127.0.0.1:18000" "SEEDLINK_HTTP=:8089" "$BIN/seedlink"
run_svc screamsim "$BIN/screamsim" serve -listen 127.0.0.1:15670 -streams "$CONFIG/sim-streams.json" \
  -state "$STATE/sim-state.json" -start-seq 65000 -skip-live 0.03 -drop-every 25s -duration "${PUBLISH_SECONDS}s"
start_gateway a
start_gateway b
for url in "$INGEST/healthz" "$ARCH_URL/healthz" "http://localhost:8088/readyz" "http://localhost:8089/healthz" "$GWA_URL/healthz" "$GWB_URL/healthz"; do
  wait_http "$url" || { echo "service at $url did not start; see $LOGS"; exit 1; }
done
pass "all services healthy"

# --- live feed for the console (SeedLink ring over Server-Sent Events) --------------------------
sleep 5
LIVE="http://localhost:8089/v1/live?sid=FDSN:XX_ST01_00_H_H_Z&backfill=30"
live_records=$(curl -sN --max-time 6 -H "Authorization: Bearer $ADMIN" "$LIVE" | grep -c '^event: record' || true)
live_anon=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$LIVE" || true)
check "$([[ ${live_records:-0} -ge 2 && $live_anon == 401 ]] && echo 1 || echo 0)" \
  "live feed streams ST01 records to a token holder ($live_records records in 6 s) and refuses no token ($live_anon)"

# --- failure drills --------------------------------------------------------------------------

say "run with failures (${PUBLISH_SECONDS}s of publishing)"
sleep 15
echo "kill -9 gateway A"
stop_svc gateway-a KILL
sleep 6
start_gateway a
wait_http "$GWA_URL/healthz" || fail "gateway A did not restart"

sleep 8
echo "stop ingest for 15 s"
stop_svc ingest
sleep 8
pending=$(status_field "$GWB_URL" "d['buffer_pending_bytes']")
check "$([[ ${pending:-0} -gt 0 ]] && echo 1 || echo 0)" "gateway B buffers while ingest is down (${pending:-0} bytes pending)"
up=$(status_field "$GWB_URL" "[c for c in d['conditions'] if c['type']=='PlatformReachable'][0]")
check "$(echo "$up" | grep -q "'status': False" && echo 1 || echo 0)" "gateway B reports PlatformReachable=False with its cause"
sleep 7
run_svc ingest "INGEST_ADDR=:8081" "$BIN/ingest"
wait_http "$INGEST/healthz" || fail "ingest did not restart"

sleep 5
echo "kill -9 wavearchive"
stop_svc wavearchive KILL
sleep 4
run_svc wavearchive "WAVEARCHIVE_ADDR=:8087" "${ARCH_ENV[@]}" "$BIN/wavearchive"
wait_http "$ARCH_URL/healthz" || fail "wavearchive did not restart"

say "wait for publishing to end and the pipeline to drain"
for _ in $(seq 1 $((PUBLISH_SECONDS + 60))); do
  done_flag=$(python3 -c "import json; print(json.load(open('$STATE/sim-state.json')).get('done', False))" 2>/dev/null || echo False)
  [[ $done_flag == True ]] && break
  sleep 1
done
published=$(python3 -c "import json; print(json.load(open('$STATE/sim-state.json'))['published_seconds'])")
echo "simulator published $published seconds"

verify() {
  local src=(-archive "$ARCHIVE")
  [[ $ARCHIVE_BACKEND == s3 ]] && src=(-fdsn http://localhost:8088 -token "$ADMIN")
  "$BIN/screamsim" verify "${src[@]}" -state "$STATE/sim-state.json" -map "$CONFIG/scream-map.json" \
    -canary "gw-dev-a=FDSN:XX_GWA__L_Y_C,gw-dev-b=FDSN:XX_GWB__L_Y_C" >"$STATE/verify.json" 2>>"$LOGS/verify.log"
}
ok=0
for _ in $(seq 1 90); do
  a=$(status_field "$GWA_URL" "sum(x.get('pending_recovery', 0) for x in d['sources']) + d['buffer_pending_bytes']" 2>/dev/null || echo 1)
  b=$(status_field "$GWB_URL" "sum(x.get('pending_recovery', 0) for x in d['sources']) + d['buffer_pending_bytes']" 2>/dev/null || echo 1)
  if [[ $a == 0 && $b == 0 ]] && verify; then ok=1; break; fi
  sleep 2
done

# --- checks ----------------------------------------------------------------------------------

say "checks"
check "$ok" "archive is sample-exact for every mapped stream and both canaries"
if [[ $ok != 1 ]]; then
  python3 -c "
import json
r = json.load(open('$STATE/verify.json'))
for s in r['streams']:
    if s['missing'] or s['mismatched'] or s['unexpected']:
        print('   ', s)
" 2>/dev/null | head -20
fi
python3 -c "
import json
r = json.load(open('$STATE/verify.json'))
print('    streams %d, records %d, samples %d' % (len(r['streams']), sum(s['found_records'] for s in r['streams']), sum(s['samples'] for s in r['streams'])))
"

if [[ $ARCHIVE_BACKEND == s3 ]]; then
  echo "SKIP  libmseed file cross-check (s3 backend; the Python path below reads the same data through FDSN)"
elif [[ -n "${PYMSEED_PYTHON:-}" ]]; then
  if "$PYMSEED_PYTHON" -I scripts/test/conformance/crosscheck_archive.py "$ARCHIVE" "$STATE/sim-state.json" "$STATE/verify.json" >"$STATE/crosscheck.json" 2>&1; then
    pass "libmseed reads the archive and agrees with the verifier: $(tail -1 "$STATE/crosscheck.json")"
  else
    fail "libmseed cross-check: $(tail -3 "$STATE/crosscheck.json")"
  fi
else
  echo "SKIP  libmseed cross-check (set PYMSEED_PYTHON to a Python with pymseed)"
fi

# --- Python path: SDK, FDSN web services, the RSAM application ---------------------
if [[ -n "${PYMSEED_PYTHON:-}" ]]; then
  export KALDERA_FDSN_URL=http://localhost:8088 KALDERA_INGEST_URL=$INGEST
  t0=$(python3 -c "import json; print(json.load(open('$STATE/sim-state.json'))['t0'])")
  t1=$(python3 -c "import json,datetime as d; s=json.load(open('$STATE/sim-state.json')); print((d.datetime.fromisoformat(s['t0'].replace('Z','+00:00'))+d.timedelta(seconds=s['published_seconds'])).isoformat())")
  if KALDERA_TOKEN=dev-app-rsam-00000000000000005 KALDERA_PRODUCER=rsam \
     "$PYMSEED_PYTHON" services/rsam/app.py --once --start "$t0" --end "$t1" >"$STATE/rsam.json" 2>"$LOGS/rsam.log"; then
    pass "RSAM app ran through the SDK: $(cat "$STATE/rsam.json")"
  else
    fail "RSAM app: $(tail -3 "$LOGS/rsam.log")"
  fi
  py_ok=0
  for _ in $(seq 1 20); do  # the archiver needs a moment to store the RSAM records
    if SEEDLINK_ADDR=127.0.0.1:18000 KALDERA_TOKEN=$ADMIN "$PYMSEED_PYTHON" -I scripts/test/conformance/check_python_access.py "$STATE/sim-state.json" "$STATE/verify.json" >"$STATE/python.txt" 2>&1; then
      py_ok=1; break
    fi
    sleep 1
  done
  cat "$STATE/python.txt" | sed 's/^/    /'
  check "$py_ok" "Python path: StationXML, miniSEED 2.4 and 3, realtime SeedLink, RSAM, CSV export verified"
else
  echo "SKIP  Python path (set PYMSEED_PYTHON to a Python with ObsPy and pymseed)"
fi

recovered=$(( $(status_field "$GWA_URL" "d['counters']['packets_recovered']") + $(status_field "$GWB_URL" "d['counters']['packets_recovered']") ))
gaps=$(( $(status_field "$GWA_URL" "d['counters']['gaps_detected']") + $(status_field "$GWB_URL" "d['counters']['gaps_detected']") ))
lost=$(( $(status_field "$GWA_URL" "d['counters']['blocks_lost']") + $(status_field "$GWB_URL" "d['counters']['blocks_lost']") ))
check "$([[ $recovered -gt 0 && $gaps -gt 0 ]] && echo 1 || echo 0)" "recovery by resend exercised ($gaps gaps, $recovered blocks recovered)"
check "$([[ $lost -eq 0 ]] && echo 1 || echo 0)" "no block lost at Scream! ($lost)"

dups=$(curl -sf -H "Authorization: Bearer $ADMIN" "$ARCH_URL/v1/watermarks" | python3 -c "import json,sys; a=json.load(sys.stdin)['archive']; print(a['Duplicates'], a['Conflicts'])")
read -r ndup nconf <<<"$dups"
check "$([[ $ndup -gt 0 && $nconf -eq 0 ]] && echo 1 || echo 0)" "archive collapsed duplicate copies ($ndup) with no conflicts ($nconf)"

unmapped=$(status_field "$GWB_URL" "','.join(u['stream_id'] for u in d['unmapped'])")
check "$(echo "$unmapped" | grep -q XTRAZ2 && echo 1 || echo 0)" "unmapped stream discovered and reported ($unmapped)"
disc=$(curl -sf "$GWB_URL/v1/discovery" | python3 -c "import json,sys; print(sum(len(x['streams']) for x in json.load(sys.stdin)['sources'])))")
check "$([[ $disc -ge 1 ]] && echo 1 || echo 0)" "discovery endpoint lists it in mapping format"

logwin=$(python3 -c "import datetime as d; n=d.datetime.now(d.timezone.utc).replace(tzinfo=None); print('start=%s&end=%s' % ((n-d.timedelta(days=1)).isoformat(timespec='seconds'), (n+d.timedelta(hours=1)).isoformat(timespec='seconds')))")
logbytes=$(curl -s -H "Authorization: Bearer $ADMIN" "http://localhost:8088/fdsnws/dataselect/1/query?net=XX&sta=ST01&loc=--&cha=LOG&$logwin&format=miniseed3" 2>/dev/null | wc -c | tr -d ' ')
check "$([[ ${logbytes:-0} -gt 0 ]] && echo 1 || echo 0)" "status blocks archived as the log stream XX.ST01..LOG ($logbytes bytes through dataselect)"

code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'X-Gateway-Id: gw-dev-a' --data-binary 'x' "$INGEST/v1/waveforms:upload")
check "$([[ $code == 401 ]] && echo 1 || echo 0)" "upload without a token refused ($code)"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $TOKEN_A" -H 'X-Gateway-Id: gw-dev-b' --data-binary 'x' "$INGEST/v1/waveforms:upload")
check "$([[ $code == 403 ]] && echo 1 || echo 0)" "upload as another gateway refused ($code)"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $TOKEN_A" -H 'X-Gateway-Id: gw-dev-a' --data-binary 'not miniseed' "$INGEST/v1/waveforms:upload")
check "$([[ $code == 400 ]] && echo 1 || echo 0)" "damaged upload refused so the gateway resends ($code)"

wm=$(curl -sf -H "Authorization: Bearer $ADMIN" "$INGEST/v1/waveforms/watermarks" | python3 -c "import json,sys; print(len(json.load(sys.stdin)['streams']))")
check "$([[ ${wm:-0} -ge 18 ]] && echo 1 || echo 0)" "ingest publishes per-stream watermarks (${wm:-0} streams)"

say "archive backend: $ARCHIVE_BACKEND"
say "result: $PASS passed, $FAILS failed (logs in $LOGS)"
[[ $FAILS -eq 0 ]]
