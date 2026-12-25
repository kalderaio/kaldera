# syntax=docker/dockerfile:1.7
# Console: static build served by unprivileged nginx, which also proxies /api/<service>.
#   docker build -f deploy/images/console.Dockerfile --build-arg VITE_APP_ORIGINS="https://apps.example" \
#     -t kaldera/console:dev .
# VITE_APP_ORIGINS lists the origins third-party apps may load from; it is baked into the CSP at build time.
# VITE_NOTEBOOKS_URL is the notebook hub (https://notebooks.<domain>), which the Notebooks app frames.
# Air-gapped: base images come from the Harbor mirror and packages from the internal npm mirror.
ARG REGISTRY=harbor.local/mirror-docker.io

# The static build is the same for every platform, so it runs on the build machine.
FROM --platform=$BUILDPLATFORM ${REGISTRY}/library/node:22-alpine AS build
ARG NPM_REGISTRY=https://npm.office.kaldera.lan/
ARG VITE_APP_ORIGINS=""
ARG VITE_NOTEBOOKS_URL=""
ENV VITE_APP_ORIGINS=${VITE_APP_ORIGINS} VITE_NOTEBOOKS_URL=${VITE_NOTEBOOKS_URL}
WORKDIR /src/console
COPY console/ ./
# The Developer app bundles the repository's guides, contracts and SDK read-mes at build time.
COPY docs /src/docs
COPY contracts/openapi /src/contracts/openapi
COPY contracts/authz /src/contracts/authz
COPY contracts/resources.yaml /src/contracts/resources.yaml
COPY platform/sdk/python/README.md /src/platform/sdk/python/README.md
COPY edge/sdk/python/README.md /src/edge/sdk/python/README.md
COPY edge/sdk/rust/src/lib.rs /src/edge/sdk/rust/src/lib.rs
RUN npm ci --registry "${NPM_REGISTRY}"
RUN npm run build

FROM ${REGISTRY}/nginxinc/nginx-unprivileged:1.27-alpine
COPY deploy/images/console/nginx.conf /etc/nginx/nginx.conf
COPY deploy/images/console/security-headers.conf /etc/nginx/security-headers.conf
COPY --chmod=0755 deploy/images/console/version.sh /docker-entrypoint.d/40-kaldera-version.sh
COPY --from=build /src/console/dist /usr/share/nginx/html
COPY LICENSE THIRD_PARTY.md /usr/share/licenses/kaldera/
ARG COMMIT=
ARG INPUTS=
ENV KALDERA_COMMIT=${COMMIT} KALDERA_INPUTS=${INPUTS}
USER 65532:65532
EXPOSE 8080
