# Checking a change

Unit tests, static checks and the end-to-end suites.

```sh
make check         # build, vet and test every Go module; validate the Kubernetes overlays
make build         # build every Go module
make test          # unit tests
make vet           # static checks
make python-check  # Python services and SDK
make vulnerability-scan  # known security holes in the libraries used (needs Docker and internet)
cd console && npx tsc -b && npx vitest run   # the console
```

On GitHub, `.github/workflows/ci.yml` runs these for every pull request and every push to `main`, with a secret scan
(`.gitleaks.toml` lists its known false positives); require its `CI ok` job in the branch protection rules.
The database integration tests and the end-to-end tests below run only by hand; run them before a release.

`.github/workflows/vulnerabilities.yml` looks up the libraries in the public lists of known security holes every day,
and when a dependency changes: Go with `govulncheck`, which reports only what our code can reach, and the console and
Python with `osv-scanner`. It is not part of `CI ok`, so a hole published today does not hold up unrelated work;
GitHub emails a failed daily run. To fix a finding, raise the library's version. When there is no fix, or the hole
cannot be reached here, add it to `osv-scanner.toml` with the reason and a date to look again. The scan covers
libraries, not the operating system inside the images.

End-to-end tests, each on a fresh stack:

```sh
make e2e           # telemetry correctness: outages, kill -9, a crash between upload and ack (about 2 minutes)
make e2e-waveform  # Scream! to archive to ObsPy: gateways, failure drills, FDSN, RSAM (about 4 minutes)
make loadtest      # 50 stations at 10 Hz for 60 seconds
make iam-smoke     # identity: login, admin-only changes, station access, audit
make e2e-update    # station agent updates: a signed update installs and confirms, a broken one rolls back
make e2e-programs  # programs the agent runs: install, update, roll back a broken one, refuse a changed bundle
make e2e-access    # remote access: OpenBao SSH certificates against a node-like sshd (about 40 seconds)
make e2e-station-access  # remote access to a station through the agent and Headscale (about 2 minutes)
```

`make e2e-access` starts only the `openbao` (dev mode, in memory) and `sshd` containers (Compose profile `access`) and
stops them at the end. It configures OpenBao with `deploy/openbao/ssh-setup.sh`, signs certificates the way the
access service does (through its AppRole), and checks what sshd accepts and refuses: no certificate, another
principal, expired, revoked (KRL fetched like a node fetches it), another CA, and the host certificate through
`@cert-authority`. It then builds and runs the access service against the same OpenBao and sshd (grant, log in,
revoke, the node fetching the service's list) and renews the host certificate with the server's own AppRole. It also
runs `headscale configtest` on the Headscale configuration. To work on the access service
against it: `docker compose -f deploy/local/docker-compose.yml --profile access up -d openbao`, then run the setup
script in the container (`BAO_ADDR=http://127.0.0.1:8200`, token `kal-dev-root`, `SSH_HOST_DOMAINS` set);
OpenBao is on `localhost:18200`, sshd on `localhost:2222`.

`make e2e-station-access` uses the real components: Headscale 0.29 (plain HTTP on `127.0.0.1:18080`, relay built in,
the repository's `acl.hujson` with the test's admin added), OpenBao set up by `ssh-setup.sh`, a station's sshd built
from `deploy/station` (on `127.0.0.1:2223`), and an engineer's Tailscale client in a container that shares
Headscale's network. The device and access services and the agent (built with the release tags) run on the host
with file stores in a temporary directory. It asks for a session through the access API, waits for the agent to join
(about 10 seconds), logs in as `kalstation` through the engineer's node with the issued certificate and the pinned
host key, checks sshd logged the key ID, ends the session (node gone from Headscale, ssh fails, certificate on the
station's revocation list), and lets a second session run out with `ACCESS_DEV_MAX_STATION_SESSION=30s` (a
development-only cap). It starts only the `openbao`, `headscale`, `station-sshd` and `engineer` containers (Compose
profile `station-access`) and removes them at the end.

For `make e2e-waveform`, `ARCHIVE_BACKEND=s3` runs the archive on the local S3 store with the ClickHouse index,
and the verifier reads back through FDSN dataselect (`screamsim verify -fdsn`), so it checks what users get. Set `PYMSEED_PYTHON` to a Python with ObsPy and pymseed for the libmseed and Python checks.

Database integration tests run when the local stack is up:

```sh
TEST_POSTGRES_URL=postgres://iam:iam-dev@localhost:15432/iam?sslmode=disable \
TEST_CLICKHOUSE_URL=http://localhost:18123 TEST_OPENFGA_URL=http://localhost:18060 make test
```

Tests that need authorization (`internal/authz/authztest`) use a fresh OpenFGA store when `TEST_OPENFGA_URL` is set
and otherwise an in-memory evaluator of the same model, which `internal/authz` checks against every model test.

Building needs no network access once the Go module cache and npm packages are in place.
