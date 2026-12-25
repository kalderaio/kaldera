# Fleet updates: agents and programs

## Updating agents

Stations update their agent from the platform. Builds are signed offline, and every station verifies the signature
with its own trusted keys before running anything.

1. Once, keep a release key offline: `fleet release keygen -out release.key` prints the public key. Install the
   public key on each station (`/etc/kaldera/release-keys`) and give it to the fleet service
   (`FLEET_RELEASE_KEYS`). Two keys can be trusted at once, so a key can be replaced without a gap.
2. Tag the agent release `edge-v0.2.0` and build: `make edge-dist` takes the version from the newest `edge-v*` tag
   (`EDGE_VERSION=0.2.0` sets it by hand). Platform `vX.Y.Z` tags never change it; an untagged build is
   `0.0.0-dev.<sha>`.
3. Sign and upload each platform's build:

   ```sh
   SIG=$(fleet release sign -key release.key -version 0.2.0 -platform linux-arm64 -in dist/edge/linux-arm64/agent)
   fleet release upload -url https://platform.example/api/fleet -token $ADMIN_TOKEN \
     -version 0.2.0 -platform linux-arm64 -sig "$SIG" -in dist/edge/linux-arm64/agent
   ```

   A custom agent's builds add `-flavor <its flavor>` to both commands. The signature covers the flavor, so a build
   cannot be relabelled as another flavor's.

4. Start a rollout in the console's Agent updates app: the canary stations first, then waves. A ring moves on only
   when its stations run the build, have confirmed it, and stay healthy for the soak time; any rollback halts it. A
   rollout is for one flavor (the standard agent, or a custom agent chosen as its subject), and only stations running
   that flavor take part.

   An administrator can pause, resume or abort a rollout. Abort sets the stations that were given the build back to
   the version they ran before.

On the station the agent downloads the build, checks its hash and signature, keeps it beside the current one,
switches and restarts into it. The new build confirms itself after running healthily for a while; one that keeps
failing to start is rolled back, by the agent or, if it cannot even start, by the systemd guard script
(`deploy/systemd/kaldera-agent-guard.sh`).

The signature covers the version, the platform and the SHA-256 of the bytes (`shared/release`), so it cannot be moved
to other bytes, another version or another platform. The fleet service checks it on upload to catch mistakes early;
the station checks it again and runs nothing else, so a compromised platform cannot make a station run unsigned code.
A version that was rolled back or refused is not tried again until a different release is named. Only the agent is
updated this way: the operating system and firmware are not.

`make e2e-update` runs these on this machine with the real services: a signed update that installs and confirms, a
broken one that rolls back and halts its rollout, and a custom flavor's build that standard stations never take.

## Deploying programs

The agent runs the programs a station is assigned, from signed bundles, and updates them the way it updates
itself. It uses the same release key as agent builds.

1. Pack the program's directory with the command that starts it. The command is inside the signed bundle, so the
   platform can choose which release a station runs but never what it executes.

   ```sh
   fleet program pack -name so2-sensor -version 1.0.0 -dir ./so2-sensor -cmd "python3 -I main.py" -out so2-sensor-1.0.0.tar.gz
   SIG=$(fleet program sign -key release.key -name so2-sensor -version 1.0.0 -platform any -in so2-sensor-1.0.0.tar.gz)
   fleet program upload -url https://platform.example/api/fleet -token $ADMIN_TOKEN \
     -name so2-sensor -version 1.0.0 -platform any -sig "$SIG" -in so2-sensor-1.0.0.tar.gz
   ```

   An interpreted program uses the platform `any`; a compiled one has a bundle per platform (`linux-arm64`, ...).
   The interpreter is not in the bundle: the station needs it installed.
2. Assign it to a station in the console's Agent updates app, under Programs, with a version and a configuration.
   Each configuration key reaches the program as `KALDERA_CONFIG_<KEY>`.
3. Later versions go out as a rollout of that program, in rings, as for the agent.

The program runs from the agent's data directory, as the agent's user, with:
- `KALDERA_AGENT_SOCKET`, which the SDKs read;
- `KALDERA_PROGRAM`, `KALDERA_PROGRAM_VERSION` and `KALDERA_STATION`;
- its configuration.

A program's signature has its own prefix (`release.ProgramMessage`), so an agent signature never passes as a
program's, nor the reverse. Programs run as the agent's user inside its sandbox, with the same access to serial ports
and the network. The agent stops programs that are no longer assigned, and each program's version, run state,
update state and restarts are in every heartbeat, where it shows as a health component. A program can still run
from its own systemd unit (`deploy/systemd/kaldera-program@.service`), but then the agent neither supervises nor
updates it.

It is not given the station's token. The agent restarts it with backoff when it exits and keeps its output in
`programs/<name>/log`. A new version runs on trial. A version that keeps exiting is rolled back to the previous
one and not tried again.

`make e2e-programs` runs it on this machine with the real services:
- a signed program installs and runs with its configuration;
- a new version is confirmed;
- a broken one rolls back and halts its rollout;
- a bundle changed after signing is refused.

## In the cluster

The fleet service keeps signed agent builds in the object store (bucket `kaldera-releases`) and rolls them out
through the device service. Stations download builds from the device host, which routes `/v1/releases/` to the fleet
service. Only the release public keys go to the cluster (`fleet-release-keys`); the private key stays offline with the
people who make releases. Each station needs the same public keys in `/etc/kaldera/release-keys` and the guard
script at `/usr/local/lib/kaldera/agent-guard.sh` (`deploy/systemd`).
