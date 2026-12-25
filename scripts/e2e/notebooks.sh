#!/usr/bin/env bash
# End-to-end notebooks, with the demo (scripts/local/demo.sh up) and the hub (scripts/local/notebooks.sh up) running:
#   1. the hub accepts only a token exchanged for "notebooks", sent as JSON;
#   2. the external researcher's server starts, and from inside it the SDK, with the token it fetches from the hub,
#      reads what the researcher may read and is refused what they may not;
#   3. the server reaches the platform only through the proxy: not the databases, OpenFGA, IAM directly, the host or
#      the internet; it has no Docker socket, no other home, no token in its environment, and a read-only root;
#   4. the read-only starter notebooks run.
set -euo pipefail
cd "$(dirname "$0")/../.."
IAM=http://localhost:8091
HUB=http://localhost:8000
WHO=researcher@partner.example
W=$(mktemp -d /tmp/kalnotebooks.XXXX)
step() { printf '\n== %s\n' "$*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }
json() { python3 -c "import json,sys; print(json.load(sys.stdin)$1)"; }
login() { scripts/local/mfa-signin.py "$IAM" -d "{\"email\":\"$1\",\"password\":\"$2\"}" | json '["token"]'; }
exchange() { curl -sf -X POST "$IAM/v1/tokens:exchange" -H "Authorization: Bearer $1" -H 'Content-Type: application/json' -d "{\"audience\":\"$2\",\"ttl_seconds\":3600}" | json '["token"]'; }
hub_login() { curl -s -o "$W/out" -w '%{http_code}' -c "$W/jar" -b "$W/jar" -X POST "$HUB/hub/kaldera/login" -H "Content-Type: $2" -d "{\"token\":\"$1\"}"; }

curl -sf "$HUB/hub/health" >/dev/null || fail "the hub is not running: scripts/local/notebooks.sh up"
ADMIN=$(login admin@kaldera.local dev-admin-password-123) || fail "the demo is not running: scripts/local/demo.sh up"

step "the researcher may use Notebooks"
curl -sf -X PUT "$IAM/v1/bindings" -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' \
  -d "{\"bindings\":[{\"resource\":\"//iam.openkaldera.org/apps/notebooks\",\"role\":\"app_user\",\"principal\":\"user:$WHO\"}]}" >/dev/null
USER_TOKEN=$(login "$WHO" dev-researcher-password-123)
NB=$(exchange "$USER_TOKEN" notebooks)
PICKER=$(exchange "$USER_TOKEN" picker)

step "the hub accepts only a notebooks token, as JSON"
[[ $(hub_login "$USER_TOKEN" application/json) == 403 ]] || fail "a sign-in token was accepted"
[[ $(hub_login "$PICKER" application/json) == 403 ]] || fail "a token for another app was accepted"
[[ $(hub_login "$NB" text/plain) == 415 ]] || fail "a non-JSON sign-in was accepted"
[[ $(hub_login "$NB" application/json) == 200 ]] || fail "the notebooks token was refused: $(cat "$W/out")"
NAME=$(json '["name"]' <"$W/out")
echo "signed in as $NAME; refused: sign-in token, picker token, non-JSON"

step "start the researcher's server"
curl -s -o /dev/null -c "$W/jar" -b "$W/jar" "$HUB/hub/spawn" || true
CONTAINER=""
for _ in $(seq 1 90); do
  CONTAINER=$(docker ps --format '{{.Names}}' --filter "name=^kaldera-notebook-researcher" | head -1)
  [[ -n $CONTAINER ]] && docker exec "$CONTAINER" true 2>/dev/null && break
  sleep 2
done
[[ -n $CONTAINER ]] || fail "the server did not start; see docker logs kaldera-local-jupyterhub-1"
echo "server container: $CONTAINER"
for _ in $(seq 1 60); do
  docker exec "$CONTAINER" python -c "import urllib.request,os; urllib.request.urlopen('http://127.0.0.1:8888' + os.environ.get('JUPYTERHUB_SERVICE_PREFIX','/') + 'api/status', timeout=2)" 2>/dev/null && break
  sleep 2
done

step "inside the server: data access as the researcher, and isolation"
docker exec -i "$CONTAINER" python - <<'PY'
import os, socket, sys
from datetime import datetime, timedelta, timezone
from kaldera import Client, PlatformError, NoDataError

failures = []
def check(ok, what):
    print(("PASS " if ok else "FAIL ") + what)
    if not ok:
        failures.append(what)

check("KALDERA_TOKEN" not in os.environ and not any("eyJ" in v for v in os.environ.values()), "no platform token in the environment")
c = Client()
check(bool(c.token), "the SDK fetched the person's token from the hub")

inv = c.get_stations(level="station")
codes = sorted({s.code for n in inv for s in n})
check(bool(codes) and set(codes) <= {"ST01", "ST02", "ST03"}, f"stations are the researcher's own: {codes}")

now = datetime.now(timezone.utc)
try:
    st = c.get_waveforms("*", "ST04", "*", "*", now - timedelta(minutes=10), now)
    check(len(st) == 0, "no waveforms of ST04")
except (PlatformError, NoDataError) as e:
    check(True, f"waveforms of ST04 refused ({e.status})")

cats = {x["id"] for x in c.catalogues()}
check("main" in cats and "research-swarm" in cats, f"catalogues: main and the researcher's own ({sorted(cats)})")
try:
    c.create_event({"volcano": "volcano1", "time": now.isoformat(), "duration_s": 10, "type": "VTA", "catalogue": "main"})
    check(False, "picking into main is refused")
except PlatformError as e:
    check(e.status in (400, 403), f"picking into main refused ({e.status})")

def reachable(host, port):
    try:
        socket.create_connection((host, port), timeout=3).close()
        return True
    except OSError:
        return False

check(reachable("platform-proxy", 8080), "the platform proxy is reachable")
for host, port, what in [
    ("postgres", 5432, "Postgres by name"), ("host.docker.internal", 15432, "Postgres on the host"),
    ("host.docker.internal", 18060, "OpenFGA"), ("host.docker.internal", 8091, "IAM directly"),
    ("host.docker.internal", 18200, "OpenBao"), ("host.docker.internal", 5173, "the console directly"),
    ("1.1.1.1", 443, "the internet"), ("172.17.0.1", 15432, "the Docker host gateway"),
]:
    check(not reachable(host, port), f"{what} is unreachable")

check(not os.path.exists("/var/run/docker.sock"), "no Docker socket")
check(os.listdir("/home") == ["researcher"], f"only its own home: {os.listdir('/home')}")
check(os.getuid() == 1000, "runs as the unprivileged researcher user")
try:
    open("/usr/local/lib/x", "w")
    check(False, "the root file system is read-only")
except OSError:
    check(True, "the root file system is read-only")
check(os.path.isdir(os.path.expanduser("~/starters")), "the starter notebooks are in its home")
sys.exit(1 if failures else 0)
PY

step "the read-only starter notebooks run as the researcher"
for nb in 01-stations-and-waveforms 02-rsam-and-spectrogram 03-catalogue-and-seismicity; do
  docker exec "$CONTAINER" jupyter nbconvert --to notebook --execute --stdout "starters/$nb.ipynb" >/dev/null 2>"$W/$nb.err" \
    || { tail -20 "$W/$nb.err"; fail "starter $nb failed"; }
  echo "PASS starters/$nb.ipynb"
done

step "stop the server"
docker rm -f "$CONTAINER" >/dev/null
echo
echo "PASS: notebooks end to end"
