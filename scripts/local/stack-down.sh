#!/usr/bin/env bash
# Stop the dependencies and delete their data, plus the demo's local data (logs are kept). Use this for a clean slate.
set -euo pipefail
cd "$(dirname "$0")/../.."
docker compose -f deploy/local/docker-compose.yml down -v
if [ -d .state/demo ]; then
  find .state/demo -mindepth 1 -maxdepth 1 ! -name logs -exec rm -rf {} +
fi
# Second-factor secrets belong to the IAM data that was just deleted.
rm -rf .state/mfa
