# Service template

Copy this folder to `services/<name>/` and edit `service.yaml`. Not deployed.

`service.yaml` names the service and its owner, its `language`, `entry` and `layer`, what it reads (`inputs`) and
publishes (`outputs`) by kind (`streams`, `events`, `segments`, `http`, ...; a kind takes one spec or a list), every
permission it calls, and the `freshness` its newest output keeps. The data API's app catalogue (the console's Tenant
apps page) shows these fields.

A service runs as its own principal, `service:<name>`, and must:

1. Declare in `service.yaml` every permission it calls (`<service>.<resource>.<verb>` from
   `contracts/authz/permissions.yaml`). `scripts/tools/authz-model.sh` reads the manifests into
   `platform/internal/authz/apps.json` and fails on a name it does not know.
2. Read and write only through the platform's APIs, with its own token (`KALDERA_TOKEN`); in Python, through the
   SDK in `platform/sdk/python` (`kaldera.runtime` has the health server, SeedLink input, replay and catalogue
   following).
3. Serve `/healthz` and `/readyz`, and stop cleanly on SIGTERM.
4. Describe an HTTP API, if it has one, in `contracts/openapi/<name>.yaml`.

To deploy it, add `deploy/k8s/base/<name>/` (as the siblings do) and list it in `deploy/k8s/base/kustomization.yaml`.
Its image comes from `deploy/images/python-app.Dockerfile` once the service is listed in
`python-app.Dockerfile.dockerignore`, or from its own `deploy/images/<name>.Dockerfile`; `make check` fails on a
service that nothing deploys. Add its checks to `make python-check` and, to run it locally, a line to
`scripts/local/demo.sh`.
