# Kaldera

A cloud-native platform for volcano monitoring networks: stations with seismic,
infrasound, tilt, weather, GNSS, gas and camera instruments, edge agents that
keep data through link outages, and the services and console an observatory runs
in its own office cluster.

## Quick start

```sh
make demo
```

Open <http://localhost:5173> and sign in as `admin@kaldera.local` / `dev-admin-password-123`. Stop it with
`make demo-down`.

## Documentation

Everything else is in [docs/](docs/README.md), also shown in the console's Developer app:
[repository layout](docs/getting-started/repository.md), [getting started](docs/getting-started/running.md),
[architecture](docs/architecture/overview.md), [platform services](docs/platform/seismic.md),
[console](docs/console/overview.md), [edge](docs/edge/agent.md) and [operations](docs/operations/deployment.md).

## Licence

Kaldera is open source under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only). The SDKs and the
interfaces they use are under [Apache-2.0](edge/sdk/go/LICENSE):
- `contracts/`;
- `edge/sdk/`, `edge/driver/` and `edge/examples/`;
- `platform/sdk/python/`;
- `console/packages/app-sdk/`, `console/packages/sdk/`, `console/packages/i18n/` and `console/packages/ui/`;
- the app templates `console/apps/hello-world/` and `console/dev-apps/hello-iframe/`.

What you build on them can carry any licence when it runs as a separate program: a station program, a service that calls
the APIs, or a console app in its own iframe. When your code is compiled into an AGPL part and you distribute the result,
the combined work is under the AGPL. That covers a Go driver built into the station agent (`edge/stationagent`, as in
`edge/examples/customagent`) and an app built into the console.

Bundled third-party components are listed in [THIRD_PARTY.md](THIRD_PARTY.md).

## Help and contributing

For questions and problems, see [SUPPORT.md](SUPPORT.md). To contribute, read [CONTRIBUTING.md](CONTRIBUTING.md). Report
security problems privately, as [SECURITY.md](SECURITY.md) describes.
