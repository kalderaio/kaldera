# The console

The web console for the platform. Like a cloud provider's console, it is a shell with a Services menu, and each
service (stations, network, data, identity…) is its own app with its own pages. Built-in apps are compiled into the
console; third-party apps are installed at runtime from a manifest and run in a sandbox ([build-an-app.md](build-an-app.md)).

## Run it

Start the platform first (`make demo`, see [running.md](../getting-started/running.md)), or only the console against services
already running:

```sh
make console-dev       # localhost:5173
```

Vite proxies each `/api/<service>` path to its service (the list is in `console/vite.config.ts`), so the browser never
needs CORS. In production the console's nginx does the same. Sign in with the IAM account (development:
`admin@kaldera.local` / `dev-admin-password-123`).

## Architecture

One npm workspace. The host in `src/` only composes the shell with this deployment's apps and settings.

```
console/
  src/                    the host: main.tsx, apps.ts (first-party app list), config.ts (region, projects)
  packages/
    ui/        @openkaldera/ui        design system: layout, primitives, tables, forms, feedback, charts, map, diagrams
    i18n/      @openkaldera/i18n      message catalogues, formatting by language, the hard-coded-text check
    sdk/       @openkaldera/sdk       typed platform client: requests, session, schemas, React Query hooks
    registry/  @openkaldera/registry  registry domain kit: network document, write API, record dialogs, live player
    app-sdk/   @openkaldera/app-sdk   the app contract: defineApp, shell hooks, manifests, scopes, iframe bridge
    shell/     @openkaldera/shell     the frame: top bar, Services menu, routing, error isolation, sign-in, help
    wavecharts/ @openkaldera/wavecharts helicorder and seismogram charts for analysis
  apps/<id>/   @openkaldera/app-<id>  one package per first-party app
  dev-apps/                         example third-party apps, served at /dev-apps/ by the dev server only
```

Dependencies point one way: `ui` ← `sdk` ← `registry`; `app-sdk` stands alone; `shell` uses all of them; apps use
`ui`, `sdk`, `app-sdk` and, if they show registry data, `registry`. Apps never import other apps.

### The shell

- **Top bar:** console home (the logo with the observatory's name from Settings, or "kaldera" when none is set), the **Services** menu, search (⌘K), the volcano, help, notifications and the account menu (profile
  picture, preferences, sign out). The bar shows the person's picture only; their email address appears inside the
  account menu, not on screen all the time. The project selector is hidden (`showProjects`) until projects scope
  what services return.
- **Volcano:** every page about one volcano shows the one chosen here, with its alert level in the list. The choice
  follows from app to app, is remembered, and is in the address (`?volcano=`), so a shared link opens the sender's
  volcano. With one volcano it is a plain name; pages about none in particular say "All volcanoes". On phones it stays
  in the bar beside the More menu, which holds the assistant and help; under 360 px wide it moves into that menu. See [build-an-app.md](build-an-app.md#pages-about-one-volcano).
- **Time zone:** each person chooses the zone the console shows times in, from the clock beside the volcano or
  under Preferences in the account menu, beside the theme and the language: the volcano's local time (the default), UTC, or their computer's time. The browser remembers it, and
  open pages and charts follow at once. A page about no volcano uses the observatory's zone from Settings. Time fields
  name the zone they are read in. Some times keep their own zone whatever is chosen: aviation notices and days that a
  service counts in UTC stay in UTC; shifts, reports, seismicity counts and correlation boards stay in the volcano's.
  Exports are not converted. See [build-an-app.md](build-an-app.md#times).
- **Inbox** (`/inbox`, `packages/shell/src/inbox`): the notifications of the last 90 days, kept by the alarms service,
  with search, filters and read state per person. The bell links to it. Everything an app sends with `notify` is kept
  there. See [alarms.md](../duty/alarms.md#the-inbox).
- **Services menu:** every app grouped by the layer it looks after (field infrastructure, connectivity,
  acquisition, streams, data services, applications, platform), with search, favourites and recently visited. The
  layers are those of [fault-isolation.md](../architecture/fault-isolation.md).
- **App frame:** each app gets its own side navigation, breadcrumbs, a notification area and an error boundary. If
  an app throws, only its content area shows the error.
- **Help:** the help drawer (`?`) and the Help centre app. The operations runbooks are Markdown files in
  `packages/shell/src/help/runbooks/`, bundled at build time. The drawer leads to `/help?from=<app>`, which puts
  that app's topics and shortcuts first. The Help centre (`apps/help`) has guides, an event reference (types, codes
  and colours live from `/v1/event-types`, each with a schematic waveform drawn in code), the runbooks, every app's
  shortcuts (from the shell's `appHelp()`) and a glossary. Its content is typed data in `apps/help/src/content` with
  English and Indonesian side by side; search runs in the browser and keeps the query in the URL (`?q=`).

### First-party apps

| App | Path | Menu group |
|---|---|---|
| Situation board | `/overview` | Platform |
| Identity & access | `/access` | Platform |
| Audit | `/audit` | Platform |
| Platform settings | `/settings` | Platform |
| App catalog | `/catalog` | Platform |
| Help centre | `/help` | Platform |
| Developer | `/developer` | Platform |
| Logs | `/logs` | Platform |
| Network & sites | `/network` | Field infrastructure |
| Assets | `/assets` | Field infrastructure |
| Digital twin | `/twin` | Field infrastructure |
| Stations | `/stations` | Acquisition |
| Gateways | `/gateways` | Acquisition |
| Agent updates | `/updates` (rollouts by ring, releases) | Acquisition |
| Acquisition | `/acquisition` | Acquisition |
| Stream health | `/stream-health` | Streams |
| Live waveforms | `/live` | Streams |
| Cameras | `/cameras` (wall, live video, gallery, storage) | Streams |
| Data explorer | `/data` | Streams |
| Surveys & datasets | `/surveys` | Streams |
| Service health | `/services` | Data services |
| Event streams | `/event-streams` | Data services |
| Storage | `/storage` | Data services |
| Eruption | `/eruption` | Applications |
| Seismic events | `/picker` | Applications |
| Activity assessment | `/assessment` | Applications |
| Amplitude & spectra | `/rsam` | Applications |
| Tenant apps | `/apps` | Applications |
| Alarms & on-call | `/alarms` | Applications |
| Assistant | `/assistant` | Applications |
| Aviation | `/aviation` | Applications |
| Broadcast | `/broadcast` | Applications |
| Deformation | `/deformation` | Applications |
| Forecasting | `/forecast` | Applications |
| Gas geochemistry | `/gas` | Applications |
| Infrasound | `/infrasound` | Applications |
| Lahar & rain | `/lahar` | Applications |
| Notebooks | `/notebooks` | Applications |
| Observation log | `/obslog` | Applications |
| Correlate | `/correlate` | Applications |
| Planner | `/planner` | Applications |
| Repeating events | `/similarity` | Applications |
| Thermal | `/thermal` | Applications |
| Hello world | `/hello-world` (development builds only: the template for new apps) | Applications |

Each app's pages are their own bundle and load when first opened. An app can redirect old addresses to new ones
(`redirects` in its definition), as Network does for the old facilities pages.

## Test

```sh
cd console
npm run typecheck
npm test
npm run build          # or: make console-build
```

Besides unit tests, the suite includes:

- `packages/i18n/src/i18n.test.ts`: every catalogue has the same keys in English and Indonesian, every message
  parses, and no JSX in `packages/` or `apps/` holds hard-coded text (`node packages/i18n/test/scan.mjs` lists it).
- `src/test/a11yPages.tsx` (run by `a11y.en.test.tsx` and `a11y.id.test.tsx`): every page of every first-party app, in both languages, rendered in the shell with
  responses recorded from the dev platform and checked with axe-core. It also fails if an app crashes.
- Keyboard-only tests for the Services menu, dialogs, tables and tabs.

`packages/i18n/tools/extract.mjs <file> <catalog> <import>` moves a page's strings into a catalogue (a starting point:
check the keys and split sentences by hand).

## Not done yet

- **Region and project routing.** API calls go to this console's own `/api` proxy; routing per region waits for the
  resource manager.
- **Shared app catalogue.** Installs are per browser until the catalogue service implements `InstalledAppStore`.
- **Browser end-to-end tests in CI.** A headless Chrome pass over every page is run by hand today.
