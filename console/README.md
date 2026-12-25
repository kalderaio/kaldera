# console

The web console: a shell with a Services menu, where each service is its own app. See
[docs/console/overview.md](../docs/console/overview.md) and [build-an-app.md](../docs/console/build-an-app.md).

| Path | What it is |
|---|---|
| `src/` | The host: the first-party app list (`apps.ts`) and this deployment's settings (`config.ts`). |
| `apps/<name>/` | One built-in app each (`@openkaldera/app-<name>`). |
| `packages/` | `shell`, `ui`, `sdk`, `app-sdk`, `i18n`, `registry` and `wavecharts`. |
| `dev-apps/` | Example third-party apps, served by the dev server only. |
| `vite.config.ts` | The dev server, and the `/api/<service>` proxy to each local service. |

```sh
make console-dev                 # localhost:5173, against services already running (or make demo)
cd console && npm test           # vitest
make console-build               # build, then test
```
