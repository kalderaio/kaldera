# scripts

Every script runs from the repository root (it changes there itself) and is usually called through `make`.

| Folder | What it holds |
|---|---|
| `local/` | Run the platform on this machine: `stack-up.sh` and `stack-down.sh` (the dependencies; stack-down deletes their data and the demo's local data), `demo.sh up\|down`, `notebooks.sh`, and the demo's seed helpers |
| `e2e/` | End-to-end tests against the running demo, one per feature; most have a `make e2e-<name>` target, the rest run directly (`scripts/e2e/<name>.sh`). `platform.sh`, `waveform.sh` and `capture.sh` start from a clean stack and so run stack-down first. `backup.sh` needs no demo: it runs in containers of its own |
| `test/` | Other tests: `iam-smoke.sh`, `loadtest.sh`, `acceptance/` (field drills and GCF exactness) and `conformance/` (checks against ObsPy and reference vectors) |
| `replay/` | A real eruption's data through the platform's own calculations, compared with the published catalogue; needs no running platform (see its README) |
| `tools/` | Builds and generators: `authz-model.sh` (tests and compiles the authorization model), the locator's external programs, PRIDE PPP-AR and its sample data, `docs-translations.mjs` (which translated guides are out of date) |
| `pki/` | Certificates: the development PKI and exporting a device certificate |
