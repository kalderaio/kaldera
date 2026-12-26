# Build an app

## Built-in app

1. Copy `apps/hello-world` to `apps/<id>` and set `"name": "@openkaldera/app-<id>"` in its `package.json`. The template is
   under Apache-2.0; set `license` and replace `LICENSE` if your app uses another one.
2. Edit `src/index.tsx`:

   ```tsx
   import { lazy } from "react";
   import { Gauge } from "lucide-react";
   import { defineApp } from "@openkaldera/app-sdk";
   import { tiltMessages } from "./messages";

   const Home = lazy(() => import("./Home").then((m) => ({ default: m.Home })));

   export const app = defineApp({
     id: "tilt",                       // also the URL: /tilt
     messages: tiltMessages,           // appName, appDescription and nav keys, in en and id
     category: "streams",              // where it appears in the Services menu
     layer: "streams",                 // the layer it observes
     version: "1.0.0",
     icon: Gauge,
     permissions: ["fdsnws.streams.read", "fdsnws.stations.read"], // every permission its pages call
     routes: [{ path: "", element: <Home /> }, { path: ":station", element: <Home /> }],
     navigation: [{ text: "navOverview", path: "" }], // a key in the catalog
   });
   ```

   and `src/messages.ts`:

   ```ts
   import { defineMessages } from "@openkaldera/app-sdk";

   export const tiltMessages = defineMessages("app.tilt", {
     en: { appName: "Tilt", appDescription: "Tilt vectors per station.", navOverview: "Overview",
           stations: "{count, plural, one {# station} other {# stations}}" },
     id: { appName: "Kemiringan", appDescription: "Vektor kemiringan per stasiun.", navOverview: "Ringkasan",
           stations: "{count, plural, other {# stasiun}}" },
   });
   ```

3. Add `"@openkaldera/app-<id>": "0.1.0"` to `console/package.json`, list the app in `src/apps.ts`, run `npm install`.

Inside pages:

- `useShell()` gives the current project, region, user, `navigate` and `notify`. `useAppNavigate()` navigates
  relative to the app.
- `@openkaldera/sdk` calls the platform with the user's session and validates every response.
- `@openkaldera/ui` gives the page frame and components (below), so the app looks like every other app.
- Text comes from the app's catalog: `const t = useT(tiltMessages); t("stations", { count })`. Sentences with inline
  code or links use `useRich` with tags (`"Copy <code>x</code>"`). Numbers, dates, bytes and durations use
  `formatNumber`, `formatDateTime`, `formatBytes`, `formatSeconds`, which follow the user's language. Use logical
  CSS (`ps-4`, `text-end`), not left and right. The languages are English (the default) and Indonesian; the user
  picks one under Preferences in the account menu and it is kept per browser (`localStorage` `kal.locale`, mirrored to `<html lang>`).
  Times follow the zone the person chose ([Times](#times)). Third-party apps get `locale` in the bridge context.
- Exports run on the server (`downloadExport` with `waveformExportUrl` or `observationsExportUrl`); never build a
  CSV in the browser.
- Time series use `TimeSeriesChart`, which fetches one point per pixel and draws min/max envelopes, so a burst is
  never averaged away. Gaps are breaks in the line, never interpolated. Zoom and pan refetch at the new level of
  detail and keep the old data on screen while it loads.
- Lead with a picture of the state ([design.md](design.md)): a verdict, tiles, charts; tables and details on
  drill-down.
- A route with `layout: "workspace"` is drawn edge to edge, without breadcrumbs or padding (the Picker uses it); the
  page must give its own way back. Draw it with `Workspace` from `@openkaldera/ui`, and set `contentWidth: "full"`. `help` in the definition (`AppHelp`: summary, topics, shortcuts with an optional
  `group`) feeds the help drawer and the Help centre. A topic with `pages` (route paths) also gets those pages a book icon, "How to read", that opens it beside the charts. `useShell().openHelp()` opens help from the app's own
  controls.

### Pages about one volcano

The console's top bar chooses the volcano, so an app has no picker of its own. Set `volcano` in `defineApp`, or on a
route to differ from the app:

| Value | The page |
| --- | --- |
| `true` | is about one volcano, which the shell keeps in `?volcano=`: read it from there |
| `"path"` | carries the volcano's id in its path (`volcanoes/:id`) |
| `false` (default) | is not about one volcano; the bar says "All volcanoes" |

The shell adds `?volcano=` when a link has none, from the last volcano used, before it draws the page. Switching keeps
the time window and drops the rest of the query; from a record's page it goes up to the list the record was opened from.
Helpers in `@openkaldera/registry`:

- `useChosenVolcano(list, preferred)` finds the address's volcano in the app's own list. When it is not there, show
  `VolcanoMissing`; never fall back to another volcano without saying so.
- `useRecordVolcano(id)` on a record's page makes the bar follow the record's volcano.
- `PerVolcano` restarts a page that keeps state (a draft, a selection) when the volcano changes.

Pages that compare volcanoes, and forms where the volcano is a field of the record, keep their own control.

### Times

People choose the zone they read times in, so an app never picks one itself. The helpers are in `@openkaldera/app-sdk`:

- `formatDateTime`, and `When` from `@openkaldera/ui`, use the chosen zone. A component that formats without `useT` calls `useDisplayZone()`, so
  that it redraws when the choice changes. Give it a volcano's zone when a row is about another volcano.
- `useInputZone()` serves the time fields of a form: `show` fills the field, `read` turns what was typed into an instant,
  and `label` adds the zone to the field's name. It keeps the zone the form opened with.
- Pass `timeZone` only for a time that must not follow the choice, such as an aviation notice or a day the service cuts
  in UTC, and say the zone beside it. A date without a time (`2026-12-01`) is never shifted.

### Permissions an app declares

Every app lists the permissions its pages call, by name from `contracts/authz/permissions.yaml`
(`<service>.<resource>.<verb>`): a console app in `permissions` of its `defineApp` (a literal list), an external
app in `permissions` of its `manifest.json`, a tenant service in `permissions` of its `service.yaml`. For
first-party apps and tenant services these manifests are the only source: `scripts/tools/authz-model.sh` (contractgen)
reads them, checks every name, and writes the registry `platform/internal/authz/apps.json`, which every service
compiles in. The registry keeps each tenant service's whole `service.yaml`, which dataapi's `GET /v1/catalog` serves
to the Tenant apps page, so a new service is listed once dataapi is rebuilt. External apps are registered at run
time: a platform owner registers the app in IAM (`POST /v1/apps`, permission `iam.apps.manage`), which approves the
permissions its manifest declares and refuses ones that are never delegated. `GET /v1/apps` lists both kinds, and
every service polls the external ones.

A token exchanged for an app (IAM `POST /v1/tokens:exchange` with the app as `audience`) speaks for the person,
but a check made with it passes only when the person holds the permission and the app declared it. A new call in
an app therefore needs its permission added to the manifest, or it is refused with 403 for exchanged tokens. IAM
exchanges tokens only for registered apps, so an external app installed from a URL but not registered can show pages
but call nothing.

## Third-party app

A third-party app is any web page plus a manifest. It needs no access to this repository.

```json
{
  "manifestVersion": 1,
  "id": "tilt-viewer",
  "name": "Tilt viewer",
  "description": "Tilt plots for one station.",
  "version": "1.0.0",
  "publisher": "Example lab",
  "category": "streams",
  "entry": "index.html",
  "integrity": "sha256-<base64 SHA-256 of the entry document>",
  "permissions": ["fdsnws.streams.read"]
}
```

In the app, talk to the console through the bridge:

```ts
import { connectToShell } from "@openkaldera/app-sdk/bridge";

const shell = connectToShell();
const ctx = await shell.getContext();                 // app, project, region, user, theme
const { token } = await shell.getToken();             // short-lived; usable only for the declared permissions
await shell.notify("success", "Saved");
await shell.navigate("/stations/ST01");
```

Rules the console enforces:

- The app runs in `<iframe sandbox="allow-scripts allow-forms">` with no same-origin, so it cannot read the
  console's storage, cookies or DOM. Messages are accepted only from the app's own frame.
- The entry document must match the manifest's `integrity` value, or the app does not load.
- Tokens pass checks only for permissions the app was approved for **and** the user holds. Administration
  permissions are never delegated. Tokens come from
  IAM's token exchange; the user's own token is never handed to the app.
- Navigation requests must be console paths. Notifications are rate-limited.
- In production builds the app's origin must be listed in `VITE_APP_ORIGINS` at build time (it goes into the
  content security policy's `frame-src` and `connect-src`). Serve the entry and manifest with CORS allowing the
  console's origin, because the console fetches them to check integrity.

## Install a third-party app

Open **App catalog** → **Install app** and enter the manifest URL. For development, try the example at
`localhost:5173/dev-apps/hello-iframe/manifest.json`.

Installed manifests are kept in this browser for now, behind the `InstalledAppStore` interface. The platform's
catalog service will implement that interface later, so installs become shared, reviewed and audited without
changing the shell. If you change `dev-apps/hello-iframe/index.html`, update `integrity` in its manifest
(`openssl dgst -sha256 -binary index.html | base64`).
