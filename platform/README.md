# platform

The Go services that run in the office Kubernetes cluster. Every service, its port and what it does is in
[docs/architecture/overview.md](../docs/architecture/overview.md); running them locally is in
[docs/getting-started/running.md](../docs/getting-started/running.md).

| Path | What it is |
|---|---|
| `cmd/<service>/` | One binary per service, built on `internal/server`. `cmd/inventory/` is a command-line tool, not a server. |
| `internal/<service>/` | Each service's domain code and store, named like its command (`events`, `registry`, `fleet`, `gas`, ...). |
| `internal/server/` | What every service shares: timeouts, `/healthz` and `/readyz`, panic recovery, request IDs, logging. |
| `internal/api/` | What every operation does around its rules: the caller, the permission, a bounded body, JSON answers, refusals, audit lines. A new service's `service.go` starts from it; see `internal/obslog/service.go`. |
| `internal/apierr/` | The one shape of a refused request, and its codes, generated from `contracts/errors.yaml`. |
| `internal/docstore/` | Records kept as whole documents in serialised transactions, in PostgreSQL or in memory. A service declares its collections (`store.go`) and its migrations (`postgres.go`). |
| `internal/auth/`, `internal/authz/`, `internal/signedtoken/`, `internal/dataaccess/` | Who the caller is (tokens, device certificates), what they may do (OpenFGA), and which streams they may read or write. |
| `internal/archive/`, `internal/waveform/`, `internal/segments/`, `internal/objectstore/` | The miniSEED 3 archive, record validation and watermarks, segment files, the S3 client. |
| `internal/clickhouse/`, `internal/kafkaconn/`, `internal/kafkastats/`, `internal/lease/` | ClickHouse and Kafka clients, and leader election with a Kubernetes Lease. |
| `internal/settingsdoc/`, `internal/migrate/`, `internal/version/` | Versioned settings documents, schema migrations, the build a service reports. |
| `internal/dsp/`, `internal/ppsd/` | Filters and probabilistic power spectral densities. |
| `tools/contractgen/` | Generates resource-name helpers and the permissions tables from `contracts/`; `-check` fails when they are out of date. |
| `sdk/` | Client libraries for applications: see [sdk/README.md](sdk/README.md). |

To add a service, create `cmd/<name>/main.go` on `internal/server` with an unused port, and add it to the services
table in `docs/architecture/overview.md`.
