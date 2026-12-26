# contracts

The source of truth for every interface between stations, platform services, applications and clients: change a
contract here first, then regenerate and update the code.

| Path | Format | What it defines |
|---|---|---|
| `openapi/` | OpenAPI 3.1 | Every HTTP API, one file per service |
| `authz/` | OpenFGA, YAML | The authorization model, its tests, and the permission table that maps each route to a relation |
| `resources.yaml` | YAML | Resource names (`//<service>.openkaldera.org/<pattern>`) and the authorization object each maps to |
| `errors.yaml` | YAML | The error codes: each one's status, why it happens and what to do, in English and Indonesian. The services' constants, the console's explanations and [the guide](../docs/operations/errors.md) are generated from it |
| `assistant/tools.yaml` | YAML | The AI assistant's reviewed allowlist: the read routes its model may call, the view tools, and the drafts only a person saves |
| `events/` | Markdown | Kafka topics and the records and domain events on them |
| `go/wire` | Go | JSON wire types shared by edge agents and platform services, imported directly |
| `go/resname` | Go | Resource-name helpers, generated from `resources.yaml` |
| `proto/` | Protobuf | The station payloads as Protobuf, field for field with `go/wire`. Nothing uses them yet; they keep the JSON form valid if generated code replaces `go/wire` |

## OpenAPI

Each service has its own file, `openapi/<service>.yaml`, because several services serve the same path (for example
`/v1/streams`) behind different hosts. That covers the Go services in `platform/cmd`, the Python applications in
`services/` that serve HTTP, and the station agent's local API (`agent.yaml`, on a Unix socket). `platform.yaml` holds
ingest, device and dataapi, the station-facing and data paths.

Conventions:

- **Health routes:** every service also serves `GET /healthz` and `GET /readyz` without a token. They aren't
  repeated in each file.
- **Security:** a bearer token (`bearer`); routes that take none say `security: []`. A route that needs a permission
  carries `x-permission: <service>.<resource>.<verb>`, the name it has in `authz/permissions.yaml`.
- **Contract tests:** several services check their file against their router (`contract_test.go` in the service's
  package).
- **Operation ids:** camelCase and unique within a file.
- **Errors:** `{"error": "..."}` JSON where the service sends JSON, and plain text where it sends plain text; each
  file says which.

## Authorization

- `authz/model.fga` is the OpenFGA model. The `*.fga.yaml` files are its tests.
- `authz/permissions.yaml` names every permission as `<service>.<resource>.<verb>`. For each it gives the object
  type, the relation needed on it, whether external apps may be granted it (`delegable`), and the routes it guards.

`scripts/tools/authz-model.sh` runs the model tests and compiles the model to
`platform/internal/authz/model.json`.

## Generation

`platform/tools/contractgen` turns the contracts into code:

| From | To |
|---|---|
| `resources.yaml` | `go/resname/types_gen.go` and `console/packages/sdk/src/resname.ts` |
| `authz/permissions.yaml` | `platform/internal/authz/permissions.json` and `console/packages/app-sdk/src/permissions_gen.ts` |
| each application's `service.yaml` | `platform/internal/authz/apps.json` |
| `assistant/tools.yaml` with `openapi/*.yaml` | `platform/internal/assistant/tools_gen.json` and `console/apps/assistant/src/contract_gen.ts`; fails on a read tool that is not GET or is `x-step-up`, a permission that is unknown, not delegable or not declared by the assistant app, or a draft route outside create and update |
| `openapi/*.yaml` (`operationId`, `x-audit`, `x-audit-action`) | `platform/internal/audittrail/actions_gen.json` and `platform/sdk/python/kaldera/service/actions_gen.py`: what each change is called in the audit trail, as `resource.verb`; `x-audit-action` names one whose operationId reads badly; fails on a change without a name, or on `x-audit` other than `none` or `people` |

Everything it generates is checked against the compiled model. Run it from the repository root:

```sh
go run ./platform/tools/contractgen          # writes the generated files
go run ./platform/tools/contractgen -check   # fails if any is out of date
```

`make check` runs the freshness check, so a contract change without its generated files fails the build.
