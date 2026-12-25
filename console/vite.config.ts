/// <reference types="vitest/config" />
import { readFile } from "node:fs/promises";
import { join, normalize } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { developerContent } from "./apps/developer/src/build/contentPlugin";

// Each backend service is reached through a path prefix, so the browser never talks to
// a service port directly and needs no CORS configuration.
const services: Record<string, string> = {
  "/api/device": "http://localhost:8084",
  "/api/data": "http://localhost:8085",
  "/api/ingest": "http://localhost:8081",
  "/api/projector": "http://localhost:8086",
  "/api/iam": "http://localhost:8091",
  "/api/registry": "http://localhost:8082",
  "/api/fdsnws": "http://localhost:8088",
  "/api/wavearchive": "http://localhost:8087",
  "/api/seedlink": "http://localhost:8089",
  "/api/health": "http://localhost:8095",
  "/api/live-relay": "http://127.0.0.1:8889",
  "/api/live-hls": "http://127.0.0.1:8888",
  "/api/live": "http://localhost:8096",
  "/api/qc": "http://localhost:8098",
  "/api/events": "http://localhost:8099",
  "/api/fleet": "http://localhost:8100",
  "/api/logs": "http://localhost:8103",
  "/api/access": "http://localhost:8108",
  "/api/deformation": "http://localhost:8113",
  "/api/planner": "http://localhost:8112",
  "/api/broadcast": "http://localhost:8114",
  "/api/twin": "http://localhost:8115",
  "/api/aviation": "http://localhost:8117",
  "/api/lahar": "http://localhost:8116",
  "/api/obslog": "http://localhost:8118",
  "/api/alarms": "http://localhost:8119",
  "/api/gas": "http://localhost:8120",
  "/api/thermal": "http://localhost:8125",
  "/api/similarity": "http://localhost:8121",
  "/api/locator": "http://localhost:8102",
  "/api/forecast": "http://localhost:8124",
  "/api/asl": "http://localhost:8122",
  "/api/infrasound": "http://localhost:8126",
  "/api/momenttensor": "http://localhost:8127",
  "/api/assistant": "http://localhost:8128",
};

/**
 * Production builds carry a Content Security Policy. Scripts and connections are limited to this origin.
 * Styles allow inline style attributes, which React and the SVG charts use for computed layout.
 * The dev server is not given a policy because Vite's dev client needs inline scripts.
 *
 * Third-party apps are framed and their manifests fetched from their own origins. Those origins
 * must be listed at build time in VITE_APP_ORIGINS (space-separated, e.g. "https://apps.example.org"), so the
 * operator decides which hosts may serve apps to this console. Without it, only same-origin apps can load.
 */
const APP_ORIGINS = (process.env.VITE_APP_ORIGINS ?? "")
  .split(/\s+/)
  .filter((o) => /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(o));

/** The notebook hub (VITE_NOTEBOOKS_URL), which the Notebooks app frames; it runs on an origin of its own. */
const NOTEBOOKS_ORIGIN = /^https:\/\/[a-z0-9.-]+(:\d+)?/i.exec(process.env.VITE_NOTEBOOKS_URL ?? "")?.[0];

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  ["connect-src 'self'", ...APP_ORIGINS].join(" "),
  ["frame-src 'self'", ...APP_ORIGINS, ...(NOTEBOOKS_ORIGIN ? [NOTEBOOKS_ORIGIN] : [])].join(" "),
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

function contentSecurityPolicy(): Plugin {
  return {
    name: "content-security-policy",
    apply: "build",
    transformIndexHtml(html) {
      return html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`);
    },
  };
}

/**
 * Example third-party apps for development, served at /dev-apps/ by the dev server only. They are never
 * copied into a production build. Install one from the App catalog with /dev-apps/hello-iframe/manifest.json.
 */
function devApps(): Plugin {
  const root = join(__dirname, "dev-apps");
  const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".css": "text/css" };
  return {
    name: "dev-apps",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/dev-apps", async (req, res, next) => {
        const rel = normalize(decodeURIComponent((req.url ?? "/").split("?")[0]!)).replace(/^([/\\.])+/, "");
        const file = join(root, rel);
        if (!file.startsWith(root)) return next();
        try {
          const body = await readFile(file);
          res.setHeader("Content-Type", types[file.slice(file.lastIndexOf("."))] ?? "application/octet-stream");
          res.setHeader("Cache-Control", "no-store");
          res.end(body);
        } catch {
          next();
        }
      });
    },
  };
}

const devProxy = Object.fromEntries(
  Object.entries(services).map(([prefix, target]) => [
    prefix,
    {
      target,
      changeOrigin: true,
      rewrite: (path: string) => path.replace(new RegExp(`^${prefix}`), ""),
      // A service's redirect to one of its own paths stays under its prefix.
      configure: (proxy: { on: (event: "proxyRes", cb: (res: { headers: Record<string, unknown> }) => void) => void }) =>
        proxy.on("proxyRes", (res) => {
          const loc = res.headers.location;
          if (typeof loc === "string" && loc.startsWith("/") && !loc.startsWith("//")) res.headers.location = prefix + loc;
        }),
    },
  ]),
);


// The Developer app's content: the repository's guides, contracts and SDK read-mes, bundled at build time.
// This is the one place that names where they live.
const developer = developerContent({
  root: join(__dirname, ".."),
  index: "docs/README.md",
  languages: ["id"],
  openapi: "contracts/openapi",
  permissions: "contracts/authz/permissions.yaml",
  model: "contracts/authz/model.fga",
  pages: { "contracts/resources.yaml": "dev:authorization", "contracts/authz": "dev:authorization" },
  sdks: [
    { id: "python", parts: [{ file: "platform/sdk/python/README.md" }] },
    {
      id: "edge",
      parts: [
        { file: "docs/edge/sdk.md" },
        { file: "edge/sdk/python/README.md", heading: "Python" },
        { file: "edge/sdk/rust/src/lib.rs", heading: "Rust", rustdoc: true },
      ],
    },
    { id: "app", parts: [{ file: "docs/console/build-an-app.md" }] },
  ],
  links: { start: "docs/getting-started/running.md", app: "docs/console/build-an-app.md" },
  api: {
    proxies: Object.keys(services),
    previews: [],
    routes: {
      platform: {
        "/v1/batches": "/api/ingest",
        "/v1/waveforms": "/api/ingest",
        "/v1/streams:append": "/api/ingest",
        "/v1/segments:upload": "/api/ingest",
        "/v1/stations/": "/api/device",
        "/v1/gateways": "/api/device",
        "/v1/observations": "/api/data",
        "/v1/channels/": "/api/data",
        "/v1/catalog": "/api/data",
        "/v1/segments": "/api/data",
      },
    },
  },
});

export default defineConfig({
  plugins: [react(), tailwindcss(), contentSecurityPolicy(), devApps(), developer],
  build: {
    // Never inline fonts as data: URLs: the CSP allows fonts from 'self' only, and a blocked font is a console error
    // on every page. Other small assets keep Vite's default.
    assetsInlineLimit: (file: string) => (/\.(woff2?|ttf|otf)$/.test(file) ? false : undefined),
  },
  server: { port: 5173, proxy: devProxy },
  // `vite preview` serves the production build with the same proxies, to measure it against the demo.
  preview: { port: 4173, proxy: devProxy },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["src/test-setup.ts"],
    include: ["src/**/*.test.{ts,tsx}", "packages/*/src/**/*.test.{ts,tsx}", "apps/*/src/**/*.test.{ts,tsx}"],
  },
});
