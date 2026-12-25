# Releases

The platform has one version, `X.Y.Z`, for every service, the console and the notebook images; the station agent has
its own (`EDGE_VERSION`, from `edge-vX.Y.Z` tags, rolled out by the fleet service). A release is the git tag `vX.Y.Z`. A build from `main`
that is not tagged is `0.0.0-main.<sha>`; other branches give `0.0.0-<branch>.<sha>`, and a working tree with changes
adds `.dirty`. `deploy/releases/release.py version` prints the version of the checkout.

Images carry their source, not the release. Each image holds the commit it was built from and its inputs hash, a
SHA-256 over every file that goes into it and its build arguments: Go services through `-ldflags -X` into
`platform/internal/version`, Python services and the console as `KALDERA_COMMIT` and `KALDERA_INPUTS`. The release
reaches the pods at deploy time: the release's kustomize component sets `KALDERA_RELEASE=X.Y.Z` on every container
that runs a platform image. An image whose inputs did not change is therefore the same image, with the same digest,
in the next release.

Every service answers `GET /version` with `{release, commit, inputs}` and adds `Kaldera-Release` and `Kaldera-Commit`
headers to `/readyz`. The console's nginx writes its `/version` from the environment when the pod starts, and the help
centre's About section fetches it. The health service reads the releases (`HEALTH_SERVICES` on `/readyz`,
`HEALTH_VERSION_SERVICES` on `/version`). It opens an incident when services have reported different releases for
longer than `HEALTH_SKEW_GRACE` (15 minutes, long enough for a rolling upgrade). An image carried unchanged into a
release reports that release and raises nothing; a pod still on the previous release after the rollout does. Health may reach each of those services only on the port its `/version` is on:
`release.py health-policies` writes those network policies (`deploy/k8s/base/network-policies/health-versions.yaml`)
from `HEALTH_VERSION_SERVICES`, and `make check` fails when they differ.

## What a release holds

The images are not listed by hand. `release.py images` reads every `kaldera/<name>` that `deploy/k8s` refers to,
as a container image or as an env value such as the hub's `NOTEBOOKS_IMAGE`, and finds how to build each:
`deploy/images/<name>.Dockerfile`, `go.Dockerfile` for `platform/cmd/<name>`, or `python-app.Dockerfile` for a
service its `.dockerignore` lets in. `make check` fails when an image has no recipe, when a Go service, Python
service or Dockerfile is not deployed, when the release an overlay pins does not hold every image, and when a
service with an HTTP Service is missing from the health service's version probes (`deploy/releases/release_test.py`).

A release writes `deploy/releases/vX.Y.Z.yaml`. For every image it records the digest, the inputs hash, `built_in`
(the release that built the image) and `carried` (true when this release took the image unchanged from the previous
one). The kustomize component `deploy/releases/vX.Y.Z/kustomization.yaml` is generated from the manifest. It points
every `kaldera/<name>` at `harbor.local/kaldera/<name>:<built_in>@sha256:...`, sets the env values that name an
image, and sets `KALDERA_RELEASE` on every platform container. Never edit the component:
`release.py component deploy/releases/vX.Y.Z.yaml` writes it again, and `make check` compares the two and checks that
every rendered platform container gets the release. A manifest without digests is a release planned but not built
(`release.py plan X.Y.Z`); `bundle.sh` refuses to export it.

Because `KALDERA_RELEASE` is in every pod template, upgrading rolls every workload, with the usual rolling update. Pods
of a carried image restart without a pull: the image is already on the nodes.

## Inputs and carry-forward

`release.py` hashes, for each image, exactly the files that affect it:

- its Dockerfile and its `.dockerignore`;
- for a Go service: the source and embedded files of every workspace package that `go list -deps` finds for its
  command in a linux build (test files are not part of it), those modules' `go.mod`, `go.work`, and every other module
  as path@version;
- for any other image: the build context its `.dockerignore` lets in; for `python-app.Dockerfile`, only that
  application's `services/<app>` with the SDK;
- its build arguments: the base registries and package indexes, `SOURCE_DATE_EPOCH` and the platforms. The commit and
  the hash itself are labels, not inputs.

`make release` compares each hash with the previous release's manifest, which is the newest built release before this
one in `deploy/releases`. When a hash is unchanged and the image is still in the registry, it reuses the digest;
otherwise it builds and pushes. `make release-plan` shows the plan without building: one line per image with its hash
and `carry <release>` or `build`. Some examples:

- A docs change touches only the console, which bundles the guides, so one image is built.
- A change to `platform/internal/server` rebuilds every Go service.
- A change to `services/asl` rebuilds only asl.

The hash does not cover base image tags or the packages pip and npm resolve at build time. To pick up a patched base
image, build regardless with `REBUILD=asl,console` or `REBUILD=all`.

Builds are reproducible enough that the same inputs give the same image. `SOURCE_DATE_EPOCH` is fixed, and BuildKit
rewrites layer timestamps to it. Go builds with `-trimpath` and no build ID, and nothing records when a build ran.
Carry-forward does not depend on this, because a carried image is never rebuilt. Python images can still differ when
pip resolves a newer package within a range, and the SBOM and provenance attached to a pushed image differ on every
build.

## Cutting a release

Releases are cut from a build host. From `main`, or from `release/X.Y` for a hotfix, with a clean tree:

```sh
git tag -s v1.4.0
make release-plan VERSION=1.4.0    # which images are built and which are carried
make release VERSION=1.4.0
```

`make release` carries forward from the newest earlier release in `deploy/releases`. Each image whose inputs changed
is built for linux/amd64 with buildx and pushed to `$REGISTRY/<name>:1.4.0` (`REGISTRY=...`, default
`ghcr.io/<owner>/kaldera`; `UPSTREAM=harbor` builds from the observatory's mirrors). It refuses a dirty tree, and
`VERSION` must match the tag on `HEAD`. It carries forward only from a previous release pushed to the same registry
with the same build arguments. `make images` builds into the local Docker without pushing; `ONLY=ingest,asl,console`
builds a few.

`make release` then signs every image it built with the release key and verifies each signature against
`deploy/releases/cosign.pub` (see [Signing](#signing)); sites refuse to import unsigned images. Carried images keep the
signatures from the release that built them. It checks that signing can run (cosign, the key, the public key) before it
builds anything. If signing fails after the push, `make release-sign VERSION=1.4.0` signs again without rebuilding.
Commit the new manifest in `deploy/releases`.

Before tagging, run the same checks as development: `make check`, `make python-check`, and the console's typecheck and
tests.

Pushing the tag to GitHub starts `.github/workflows/release.yml`, which builds every image and publishes nothing. It
shows that the release builds on a clean machine; `make release` on the build host is what pushes and signs.

## Patch releases

A patch release, `vX.Y.Z+1`, fixes a bug or a security problem in a release that sites run: a fault operators would
notice, a vulnerability in our code, or a base image or dependency that needs a fix (build those with `REBUILD`). It is
cut from `release/X.Y` (see [Channels and upgrades](#channels-and-upgrades)). A typo in the docs or in a message is no
reason for one; it waits for the next minor release.

A patch release costs little to ship: only the images whose inputs changed are built, signed and carried across the air
gap. It still costs every site an import and a rollout of every workload, which is why it is kept for real fixes.

A docs-only release ships one image. Suppose `docs/` is the only change since 1.4.0:

```sh
make release-plan VERSION=1.4.1
```

```text
access    sha256:80ba…  carry 1.4.0
alarms    sha256:8a1c…  carry 1.4.0
…
console   sha256:33a5…  build
…
```

The release builds and signs the console alone. `v1.4.1.yaml` lists the console with `built_in: "1.4.1"` and
`carried: false`, and every other image with its 1.4.0 digest, `built_in: "1.4.0"` and `carried: true`. The delta
bundle `--since v1.4.0` holds the console image only. At the site, every workload rolls to `KALDERA_RELEASE=1.4.1`,
and only the console image is pulled.

## What operators see

`GET /version` on any service, and on the console at `/version`:

```json
{"release": "1.4.1", "commit": "3f2c9a1…", "inputs": "sha256:9e0d…"}
```

- `release` is the release the site runs. It is the same on every service once a rollout has finished, and it is
  the only field the health service compares.
- `commit` and `inputs` identify the image's build. A service carried from 1.4.0 shows 1.4.0's commit, so commits
  differ between services, and that is expected. The manifest's `built_in` names the release that built each image,
  and Harbor holds the image under that tag.

The help centre's About section shows the release and the console's commit. A release-skew incident in the health
report means a pod still runs another release after `HEALTH_SKEW_GRACE`, for example a Deployment whose rollout is
stuck.

Service health → Versions (`/services/versions`) lists every service's release, commit and when it last answered,
from the health service's `GET /v1/health/versions` (permission `health.platform.read`). It names the platform release
and how many services run it, and marks each service current, carried (an image carried forward unchanged: same
release, another build than most), skewed or not answering, with the differing ones first. An open console tab
checks `/version` every five minutes and when it regains focus; after a rollout it offers a reload and does not reload
by itself.

## Signing

Images are signed with a cosign key pair, not keyless. Keyless signatures are checked against Sigstore's Fulcio
certificate authority and Rekor transparency log, which an air-gapped site would have to mirror (a trusted root it
keeps current); a key pair is checked with one public key file. The private key stays on the build host, outside the
repository: `make release` reads it from `COSIGN_KEY` (the key file) or `COSIGN_PRIVATE_KEY` (its contents), and its
password from `COSIGN_PASSWORD`. The public key is `deploy/releases/cosign.pub`. Signatures are not
uploaded to the public Rekor log, which would publish the private repository's image names and digests, so every
verification passes `--insecure-ignore-tlog=true`. Signatures use cosign's `.sig` tag layout, which `cosign save` and
`cosign load` carry and Harbor recognises.

Verify a release by hand, offline, from a bundle:

```sh
cosign verify --key deploy/releases/cosign.pub --insecure-ignore-tlog=true --local-image <bundle>/release/<name>
```

Create the key pair once with `cosign generate-key-pair` in an empty directory, keep `cosign.key` and its password
somewhere safe off the repository, and commit `cosign.pub` to `deploy/releases`. To rotate the key, generate a new pair,
replace the private key on the build host and `cosign.pub` in the same change, and cut a release; older releases keep
verifying with the old key from their tag.

## Across the air gap

On a connected host with cosign, logged in to GHCR with a token that can read the packages:

```sh
deploy/mirror/bundle.sh --release v1.4.0 export /media/usb/kaldera-v1.4.0
```

It saves exactly the manifest's digests, with their signatures, SBOMs and provenance (`cosign save`), plus the
manifest, and writes `SHA256SUMS`. The bundle is too large for a GitHub Release (several GB with the machine-learning
picker and the notebook image), so each site makes its own from the manifest. Inside, logged in to Harbor:

```sh
deploy/mirror/bundle.sh import /media/usb/kaldera-v1.4.0 harbor.local
```

Import checks `SHA256SUMS`, then verifies every image's signature against `deploy/releases/cosign.pub` and that the
signed digest is the manifest's. Only when every image passes does it push them to
`harbor.local/kaldera/<name>:<built_in>` (`cosign load`, signatures included).

A full bundle is the default. When a site already runs the previous release, a delta is enough:

```sh
deploy/mirror/bundle.sh --release v1.4.1 --since v1.4.0 export /media/usb/kaldera-v1.4.1
```

It packs only the images whose digest differs between the two manifests, plus both manifests. A docs-only patch
release is then one console image, tens of megabytes, instead of several gigabytes. Before loading anything, import
checks that Harbor already holds every other image of v1.4.1 with a valid signature (`cosign verify` against
`harbor.local/kaldera/<name>@<digest>`). If any are missing, it refuses and lists them; import the release they
come from first, or a full bundle of v1.4.1.

In Harbor, the `kaldera` project enforces signatures: **Projects > kaldera > Configuration > Deployment security >
Cosign: Prevent unsigned images from being deployed**. Harbor then refuses pulls of any image in the project that has
no cosign signature, so an image pushed around the bundle never reaches a node. Harbor checks that a signature
exists, not whose it is; the key is checked on import.

## Channels and upgrades

Releases move through the sites in order: `main` goes to the dev cluster on every push; a tag goes to the pilot
observatory; once it has run there without new incidents it goes to the other observatories in waves of a few sites.
A fix for a release in the field goes on `release/X.Y` (branched from the tag `vX.Y.0`), is tagged `vX.Y.Z+1` there
and merged back to `main`.

A site upgrades with one line. With the bundle imported, change the release in its overlay's `components:` (for
example `deploy/k8s/overlays/office/kustomization.yaml`) from `../../../releases/v1.3.2` to `../../../releases/v1.4.0`,
run `make check`, and push to the site's Git server. ArgoCD runs the migrations first, then the
[waves](deployment.md#sync-waves). Rolling
back is reverting that commit; the previous release's images are still in Harbor. A release whose migrations changed
the schema in a way the previous one cannot read says so in its notes, and its rollback is a forward fix instead.

## Schema migrations

Each service's migrations (`platform/internal/migrate`) are SQL files embedded in its binary,
`migrations/NNNN_name.sql`, numbered from 0001 with no gaps. Each applied file is recorded in `schema_migrations`
with its SHA-256; if an applied file changes, every start refuses (`ErrDrift`), so a mistake is fixed by a new
migration. There are no down migrations.

Before the first production release, each service has a single `0001_<service>.sql` that creates its whole schema.
A development database made from older files is reset (`make stack-down`, then `make stack-up`), not migrated.

- **PostgreSQL:** one migrator at a time (an advisory lock per service); each migration runs in one transaction with
  `lock_timeout` 5 s and `statement_timeout` 10 min, so one that cannot get its lock rolls back instead of stalling
  traffic. `-- migrate:no-transaction` is for statements such as `CREATE INDEX CONCURRENTLY`; they must be idempotent,
  because a crash re-runs the file from the start.
- **ClickHouse:** the same files and rules, but no transactions or locks: every migration must be re-runnable, and
  they run from one process only (the `projector-migrate` Job).
- **Expand and contract.** A release adds only what the previous one ignores, so the previous binary still runs on
  the new schema. Lint refuses these unless the file says `-- migrate:allow <rule>` with a reason: `destructive`
  (`DROP`, `TRUNCATE`), `rename`, `rewrite` (`ALTER COLUMN ... TYPE`), `not-null-without-default`, `blocking-index`
  (`CREATE INDEX` without `CONCURRENTLY`), `concurrently-in-transaction`, `non-idempotent` (`CREATE` or `ADD COLUMN`
  without `IF NOT EXISTS`). Dropping something takes two releases: stop using it, then drop it.
- **Running them.** In development a service migrates at start. In production a PreSync Job runs the service's `migrate`
  command first and the Deployment runs with `<SERVICE>_MIGRATE=check`, refusing to start while migrations are
  pending. A database ahead of the binary is accepted by the check, so old replicas keep running during a rollout,
  but an older binary never migrates (`ErrAhead`). `iam migrate status` lists applied, pending, ahead and changed
  migrations.

## Console releases

Open console tabs survive a release. nginx serves `index.html` with `Cache-Control: no-cache` and the hashed files
under `/assets/` as immutable for a year (a missing one is a 404, not `index.html`). When a tab opened before the
release asks for a chunk the new image no longer has, the console reloads the page once at the same URL. It does not
reload again within 30 seconds, so a real outage shows the error instead of looping.
