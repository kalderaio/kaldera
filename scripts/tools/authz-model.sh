#!/usr/bin/env bash
# Test the authorization model and compile it for the services.
#
#   scripts/tools/authz-model.sh    run contracts/authz/*.fga.yaml with fga model test, then write
#                             platform/internal/authz/model.json (the JSON form the services and the bootstrap use)
#                             and regenerate the name helpers, the permissions table and the app registry
#
# Uses the fga CLI when installed, otherwise its container image.
set -euo pipefail
cd "$(dirname "$0")/../.."

FGA_IMAGE=openfga/cli:v0.8.2
fga_run() {
  if command -v fga >/dev/null; then
    (cd contracts/authz && fga "$@")
  else
    docker run --rm -v "$PWD/contracts/authz:/m:ro" -w /m "$FGA_IMAGE" "$@"
  fi
}

fga_run model test --tests '*.fga.yaml'
fga_run model transform --file model.fga >platform/internal/authz/model.json.tmp
mv platform/internal/authz/model.json.tmp platform/internal/authz/model.json
(cd contracts/go/resname && go generate ./...)
echo "model compiled: platform/internal/authz/model.json"
