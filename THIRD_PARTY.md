# Third-party components

Kaldera is licensed under AGPL-3.0-only, and its SDKs and contracts under Apache-2.0 (see [README](README.md#licence)). The
images built from this repository also contain the components below, each under its own licence. Licences were
checked when each component was added; confirm against upstream before a release that changes their versions.

## Programs bundled in our images

These run as separate programs, not linked into our code. Each image keeps the component's licence and source URL
under `/usr/share/licenses/<name>` or `/opt/<name>`.

| Component | Licence | Image | Source |
|---|---|---|---|
| NonLinLoc (A. Lomax) | GPL-3.0 | python-app (locator) | pinned in `scripts/tools/build-location-tools.sh` |
| GrowClust (D. Trugman, P. Shearer) | GPL-3.0 | python-app (locator) | pinned in `scripts/tools/build-location-tools.sh` |
| PRIDE PPP-AR (Wuhan University) | GPL-3.0 | deformation | pinned in `scripts/tools/build-pride.sh` |

## Libraries linked into our services

| Component | Licence | Used by | Note |
|---|---|---|---|
| SeisBench | GPL-3.0 | mlpicker | Imported by the ML picker, so the mlpicker service as built is subject to GPL-3.0 as well |
| SeisBench PhaseNet weights | per model; confirm before public distribution | mlpicker | Downloaded at image build time |
| ObsPy | LGPL-3.0 | most Python services | |
| psycopg | LGPL-3.0 | Python services with a database | |
| PyTorch | BSD-3-Clause style, with Apache-2.0 parts | mlpicker | |
| NumPy, SciPy | BSD-3-Clause | Python services | |
| JupyterHub | BSD-3-Clause | notebooks | |
| hatanaka | MIT | deformation | |

## Data included in the console

| Data | Licence | Used by |
|---|---|---|
| Natural Earth 1:50m land, simplified (`console/packages/ui/src/map/land.ts`) | public domain | the map on the setup page |

Go modules (`go.mod`, `go.work`), npm packages (`console/package-lock.json`) and Rust crates (`Cargo.lock`) carry
their own licences. Generate the complete list for a release with a licence scanner over those lock files, for
example `go-licenses report ./...` and `npx license-checker --production`.

## Infrastructure deployed alongside

The platform runs on upstream images, which it mirrors unmodified into Harbor and carries in air-gap bundles. They
keep their own licences, for example:
- Apache Kafka with Strimzi, ClickHouse, OpenFGA, CloudNativePG, Rook, Argo CD, cert-manager, KEDA, MetalLB,
  ingress-nginx and Harbor: Apache-2.0;
- PostgreSQL: the PostgreSQL Licence;
- OpenBao: MPL-2.0;
- MediaMTX: MIT;
- Grafana Loki: AGPL-3.0;
- Ceph: LGPL.

`deploy/mirror/images.lock.yaml` lists every image and chart a site runs.
