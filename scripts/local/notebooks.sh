#!/usr/bin/env bash
# Notebooks on this machine: JupyterHub on http://localhost:8000, framed by the console's Notebooks app.
#   scripts/local/notebooks.sh up      build the images and start the hub and the platform proxy
#   scripts/local/notebooks.sh down    stop them and every notebook server (home volumes are kept)
#   scripts/local/notebooks.sh reset   also remove the hub's database and every home volume
# The console (scripts/local/demo.sh up) must be running: notebook servers reach the platform through its /api proxy.
set -euo pipefail
cd "$(dirname "$0")/../.."
COMPOSE=(docker compose -f deploy/local/docker-compose.yml --profile notebooks)
STATE=.state/notebooks
mkdir -p "$STATE"

key() {
  if [[ ! -s $STATE/crypt-key ]]; then
    (umask 077 && openssl rand -hex 32 >"$STATE/crypt-key")
  fi
  NOTEBOOKS_CRYPT_KEY=$(cat "$STATE/crypt-key")
  export NOTEBOOKS_CRYPT_KEY
}

servers() { docker ps -aq --filter "name=^kaldera-notebook-" --filter "label=org.jupyter.service=jupyter-notebook" 2>/dev/null; }

case "${1:-up}" in
  up)
    key
    docker build -q -f deploy/images/notebook.Dockerfile --build-arg REGISTRY=docker.io \
      --build-arg PIP_INDEX_URL=https://pypi.org/simple -t kaldera-local-notebook . >/dev/null
    "${COMPOSE[@]}" up -d --build jupyterhub platform-proxy
    for _ in $(seq 1 60); do curl -sf http://localhost:8000/hub/health >/dev/null && break; sleep 1; done
    curl -sf http://localhost:8000/hub/health >/dev/null || { echo "the hub did not start; see: docker logs kaldera-local-jupyterhub-1"; exit 1; }
    echo "notebooks: http://localhost:8000 (open Notebooks in the console)"
    ;;
  down)
    key
    ids=$(servers); [[ -n $ids ]] && docker rm -f $ids >/dev/null
    "${COMPOSE[@]}" rm -sf jupyterhub platform-proxy >/dev/null
    echo "notebooks stopped"
    ;;
  reset)
    "$0" down
    docker volume rm kaldera-local_notebook-hub-data >/dev/null 2>&1 || true
    vols=$(docker volume ls -q --filter "name=^kaldera-notebook-home-")
    [[ -n $vols ]] && docker volume rm $vols >/dev/null
    echo "notebooks reset"
    ;;
  *)
    echo "usage: $0 up|down|reset" >&2
    exit 2
    ;;
esac
