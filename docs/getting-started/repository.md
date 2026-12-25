# Repository layout

Where things are in the repository. It is one Go workspace (`go.work`) with four modules: `contracts/go`, `shared`,
`edge` and `platform`. A pull request can change a contract, its generated code and its users together, and the
edge builds and releases separately from the platform.

| Path | What it is |
|---|---|
| `contracts/` | The platform's contracts: wire types (`go/wire`), OpenAPI specs, protobuf, Kafka topics, resource names (`resources.yaml`, `go/resname`) and the authorization model (`authz/`). |
| `shared/` | Go helpers shared by the edge and the platform: durable files, GCF decoder, miniSEED 3 codec, SDS archive. |
| `edge/` | What runs at stations and the office edge: the station agent (`cmd/agent`), the Scream! gateway (`cmd/gateway`), simulators. Station code: the SDKs in `sdk/<language>` (Go, Rust, Python), `driver` and `stationagent` (see [the edge SDK](../edge/sdk.md)). |
| `platform/` | The services. Each command in `platform/cmd/` is one service; shared code is in `platform/internal/`. |
| `platform/sdk/python` | Python SDK for applications: FDSN data as ObsPy objects, publishing derived streams. Only the standard library for HTTP. |
| `services/` | Applications built on the platform (RSAM, detector, locator, magnitude, ML picker). `_template/` starts a new one. |
| `console/` | The operations console: React and TypeScript, one app per area. See `console/README.md`. |
| `deploy/local/` | Docker Compose for the local dependencies (Kafka, ClickHouse, PostgreSQL, OpenFGA, S3) and development configuration. |
| `deploy/` (the rest) | Production: Kubernetes base and overlays, Strimzi, data stores, secrets, cluster bootstrap, images. |
| `scripts/` | Local stack, demo, end-to-end tests, load test, conformance checks. |
| `docs/` | The developer documentation, shown in the console's Developer app. |
