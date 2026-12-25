#!/usr/bin/env bash
# Backs up, loses and restores the waveform archive, ClickHouse and OpenBao in containers of its own.
set -euo pipefail
cd "$(dirname "$0")/../.."
id="kaldera-drill-$$"
work="$(mktemp -d)"
cleanup() {
  docker rm -f -v "$id-s3" "$id-ch" "$id-bao1" "$id-bao2" > /dev/null 2>&1 || true
  docker network rm "$id" > /dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
port() { docker port "$1" "$2" | head -1 | sed 's/.*://'; }
wait_for() { # what, command...
  local what="$1"; shift
  for _ in $(seq 60); do "$@" > /dev/null 2>&1 && return 0; sleep 1; done
  fail "$what did not start"
}

docker network create "$id" > /dev/null
docker run -d --name "$id-s3" --network "$id" --network-alias s3 -p 127.0.0.1::8333 \
  -v "$PWD/deploy/local/config/seaweedfs-s3.json:/etc/seaweedfs/s3.json:ro" chrislusf/seaweedfs:latest \
  server -dir=/data -s3 -s3.port=8333 -s3.config=/etc/seaweedfs/s3.json -volume.max=0 -master.volumeSizeLimitMB=64 > /dev/null
docker run -d --name "$id-ch" --network "$id" -p 127.0.0.1::8123 --memory 2g \
  -e CLICKHOUSE_USER=kaldera -e CLICKHOUSE_PASSWORD=kaldera-dev \
  -v "$PWD/deploy/local/config/clickhouse-dev.xml:/etc/clickhouse-server/config.d/zz-dev.xml:ro" \
  clickhouse/clickhouse-server:25.8 > /dev/null

bao_up() { # name
  docker run -d --name "$1" -p 127.0.0.1::8200 --entrypoint sh openbao/openbao:2.7.2 -c '
    mkdir -p /tmp/raft && printf "%s" "disable_mlock = true
      storage \"raft\" { path = \"/tmp/raft\" node_id = \"n1\" }
      listener \"tcp\" { address = \"0.0.0.0:8200\" cluster_address = \"127.0.0.1:8201\" tls_disable = true }
      api_addr = \"http://127.0.0.1:8200\"
      cluster_addr = \"http://127.0.0.1:8201\"" > /tmp/bao.hcl && exec bao server -config=/tmp/bao.hcl' > /dev/null
  wait_for OpenBao sh -c "docker exec -e BAO_ADDR=http://127.0.0.1:8200 $1 bao status -format=json | grep -q storage_type"
  docker exec -e BAO_ADDR=http://127.0.0.1:8200 "$1" bao operator init -key-shares=1 -key-threshold=1 -format=json > "$work/$1.json"
  docker exec -e BAO_ADDR=http://127.0.0.1:8200 "$1" bao operator unseal "$(key "$1")" > /dev/null
  wait_for "OpenBao's leader" sh -c "docker exec -e BAO_ADDR=http://127.0.0.1:8200 $1 bao status -format=json | grep -q '\"is_self\": *true\\|\"ha_mode\": *\"active\"\\|\"leader_address\": *\"http'"
}
key() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["unseal_keys_b64"][0])' "$work/$1.json"; }
root() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["root_token"])' "$work/$1.json"; }
bao() { local n="$1" t="$2"; shift 2; docker exec -e BAO_ADDR=http://127.0.0.1:8200 -e BAO_TOKEN="$t" "$n" bao "$@"; }

bao_up "$id-bao1"
bao "$id-bao1" "$(root "$id-bao1")" secrets enable -path=kaldera kv-v2 > /dev/null
bao "$id-bao1" "$(root "$id-bao1")" kv put kaldera/drill value=before > /dev/null
s3port="$(port "$id-s3" 8333)"; chport="$(port "$id-ch" 8123)"
wait_for "the object store" sh -c "docker logs $id-s3 2>&1 | grep -q 'Start Seaweed S3' && nc -z 127.0.0.1 $s3port"
wait_for ClickHouse curl -fsS "http://127.0.0.1:$chport/ping"

BACKUP_DRILL_S3="127.0.0.1:$s3port" BACKUP_DRILL_S3_FROM_CLICKHOUSE="s3:8333" \
  BACKUP_DRILL_CLICKHOUSE="http://127.0.0.1:$chport" \
  BACKUP_DRILL_BAO="http://127.0.0.1:$(port "$id-bao1" 8200)" BACKUP_DRILL_BAO_TOKEN="$(root "$id-bao1")" \
  BACKUP_DRILL_SNAPSHOT="$work/bao.snap" \
  go test -count=1 -run TestDrill -v ./platform/internal/backup
echo "ok: archive, index and ClickHouse restored"

bao_up "$id-bao2"
docker cp -q "$work/bao.snap" "$id-bao2:/tmp/restore.snap"
bao "$id-bao2" "$(root "$id-bao2")" operator raft snapshot restore -force /tmp/restore.snap
sleep 2
docker exec -e BAO_ADDR=http://127.0.0.1:8200 "$id-bao2" bao operator unseal "$(key "$id-bao1")" > /dev/null
for _ in $(seq 20); do
  got="$(bao "$id-bao2" "$(root "$id-bao1")" kv get -field=value kaldera/drill 2>/dev/null || true)"
  [ "$got" = before ] && break
  sleep 1
done
[ "$got" = before ] || fail "the restored OpenBao does not hold the secret"
echo "ok: OpenBao restored from the snapshot, with the first one's unseal key"
echo "backup drill ok"
