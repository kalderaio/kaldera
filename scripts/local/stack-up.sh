#!/usr/bin/env bash
# Start the local dependencies, create the topics and databases the platform needs, and set up the authorization store.
#
#   scripts/local/stack-up.sh          everything
#   scripts/local/stack-up.sh authz    only PostgreSQL and OpenFGA, with the store, the model and the local seed
set -euo pipefail
cd "$(dirname "$0")/../.."

COMPOSE="docker compose -f deploy/local/docker-compose.yml"

# Databases on the shared PostgreSQL, each with its own role. IAM's is created by the container itself; OpenFGA's
# must exist before the rest of the stack starts.
$COMPOSE up -d --wait postgres
create_database() {
  if ! $COMPOSE exec -T postgres psql -U iam -d iam -tAc "SELECT 1 FROM pg_database WHERE datname='$1'" | grep -q 1; then
    $COMPOSE exec -T postgres psql -U iam -d iam -c "CREATE ROLE $1 LOGIN PASSWORD '$1-dev'" > /dev/null
    $COMPOSE exec -T postgres psql -U iam -d iam -c "CREATE DATABASE $1 OWNER $1" > /dev/null
    echo "database $1 ready"
  fi
}
create_database events
create_database planner
create_database deformation
create_database broadcast
create_database twin
create_database lahar
create_database aviation
create_database obslog
create_database alarms
create_database gas
create_database health
create_database qc
create_database similarity
create_database momenttensor
create_database asl
create_database forecast
create_database thermal
create_database infrasound
create_database assistant
create_database openfga

# The authorization store and model (idempotent: a new model is written only when its content changed), and the
# grants of the local principals in deploy/local/config/tokens.json.
authz() {
  (cd platform && go build -o ../bin/iam ./cmd/iam)
  AUTHZ_URL=http://localhost:18060 bin/iam authz bootstrap
  AUTHZ_URL=http://localhost:18060 bin/iam authz seed deploy/local/config/authz-seed.yaml
  signing_keys
}

# Dev key pair for IAM-issued tokens: IAM signs with the private key, every other service holds only the public
# keys. Generated once, never committed (see .gitignore).
signing_keys() {
  local priv=deploy/local/config/iam-signing-ed25519.key pub=deploy/local/config/iam-signing-public.json
  if [[ ! -f $priv ]]; then
    rm -f "$pub"
    bin/iam keys generate "$priv" "$pub"
  fi
}
if [[ ${1:-} == authz ]]; then
  $COMPOSE up -d --wait openfga
  authz
  exit 0
fi

$COMPOSE up -d --wait

create_topic() {
  $COMPOSE exec -T kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 \
    --create --if-not-exists --topic "$1" --partitions "$2" --replication-factor 1 > /dev/null
  echo "topic $1 ready ($2 partitions)"
}

create_topic telemetry.v1 12
create_topic ingest.dlq.v1 3
create_topic waveform.mseed.v1 12
create_topic waveform.deadletter.v1 3
create_topic resource.events.registry 1
create_topic segment.meta.v1 3
create_topic event.catalog.v1 3
create_topic alert.activity.v1 1
create_topic assessment.v1 1

authz

