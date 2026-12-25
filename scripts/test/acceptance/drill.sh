#!/usr/bin/env bash
# Runs one acceptance failure drill on the office cluster and prints how to check it (the Acceptance runbook in the console's Help centre).
#
#   scripts/test/acceptance/drill.sh gateway-kill|gateway-reboot|scream-restart|ingest-outage|kafka-broker|node-loss|seq-wrap
#
# It says what it will do and waits for confirmation, records the start and end in drills.log, then prints the QC
# report and GCF check commands for the drill window plus 1 hour (completeness is judged within the hour).
# Environment: NS (default kaldera-platform), GATEWAY_A_HOST, GATEWAY_B_HOST, NODE (for node-loss).
set -euo pipefail
drill=${1:?drill name}
ns=${NS:-kaldera-platform}
log=${DRILL_LOG:-drills.log}
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
confirm() {
  echo "Drill $drill: $1"
  read -r -p "Type the drill name to start: " answer
  [[ $answer == "$drill" ]] || { echo "not confirmed; nothing done"; exit 1; }
}
wait_ready() { # wait_ready kind/name
  kubectl -n "$ns" rollout status "$1" --timeout=15m
}

case $drill in
  gateway-kill)
    confirm "kill -9 the gateway on ${GATEWAY_A_HOST:?set GATEWAY_A_HOST}; systemd restarts it."
    start=$(now)
    ssh "$GATEWAY_A_HOST" 'sudo systemctl kill -s KILL kaldera-gateway@a'
    sleep 120
    ;;
  gateway-reboot)
    confirm "reboot ${GATEWAY_B_HOST:?set GATEWAY_B_HOST}."
    start=$(now)
    ssh "$GATEWAY_B_HOST" 'sudo systemctl reboot' || true
    echo "waiting 5 minutes for the host to return"
    sleep 300
    ;;
  scream-restart)
    confirm "ask the Scream! operator to restart Scream! now, then press Enter when it is running again."
    start=$(now)
    read -r -p "Press Enter once Scream! is back: "
    sleep 120
    ;;
  ingest-outage)
    confirm "scale ingest to 0 for 1 hour; the gateways buffer on disk."
    start=$(now)
    replicas=$(kubectl -n "$ns" get deploy ingest -o jsonpath='{.spec.replicas}')
    kubectl -n "$ns" scale deploy ingest --replicas=0
    sleep 3600
    kubectl -n "$ns" scale deploy ingest --replicas="$replicas"
    wait_ready deploy/ingest
    ;;
  kafka-broker)
    confirm "delete one Kafka broker pod; Strimzi recreates it."
    start=$(now)
    pod=$(kubectl -n kaldera-streaming get pods -l strimzi.io/broker-role=true -o name | head -1)
    kubectl -n kaldera-streaming delete "$pod" --wait=false
    sleep 600
    ;;
  node-loss)
    confirm "drain ${NODE:?set NODE} and power it off for 30 minutes (do the power-off by hand when asked)."
    start=$(now)
    kubectl drain "$NODE" --ignore-daemonsets --delete-emptydir-data --timeout=15m
    read -r -p "Power the node off now, wait 30 minutes, power it on, then press Enter: "
    kubectl uncordon "$NODE"
    sleep 300
    ;;
  seq-wrap)
    echo "Scream's sequence wraps at 65535. Watch the last sequence of a gateway's Scream! source (console, Gateways) and record"
    echo "the wrap time here; there is nothing to break."
    start=$(now)
    read -r -p "Press Enter after the sequence has wrapped: "
    ;;
  *)
    echo "unknown drill $drill" >&2
    exit 2
    ;;
esac
end=$(now)
echo "$drill $start $end" >>"$log"
judge=$(date -u -d "$end + 1 hour" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -v+1H -j -f %Y-%m-%dT%H:%M:%SZ "$end" +%Y-%m-%dT%H:%M:%SZ)
cat <<OUT

Drill $drill ran from $start to $end (logged in $log). After $judge, check the window:

  curl -s -H "Authorization: Bearer \$TOKEN" "https://console.office.kaldera.lan/api/qc/v1/qc/report?from=$start&to=$end"
      every stream: completeness_within_hour = 1, failures empty
  scripts/test/acceptance/gcf_exactness.py --gcf <Scream GCF files for the window> --map scream-map.json
      ok: true
OUT
