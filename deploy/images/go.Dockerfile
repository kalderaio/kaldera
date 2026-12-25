# syntax=docker/dockerfile:1.7
# One image per Go service. Build from the repository root, for example:
#   docker build -f deploy/images/go.Dockerfile --build-arg MODULE=platform --build-arg CMD=ingest \
#     -t kaldera/ingest:dev .
# Air-gapped: base images come from the Harbor mirror (REGISTRY for docker.io, DISTROLESS for gcr.io) and Go modules
# from the internal proxy (GOPROXY).
ARG REGISTRY=harbor.local/mirror-docker.io
ARG DISTROLESS=harbor.local/mirror-gcr.io/distroless
ARG GO_VERSION=1.26

# Cross-compiles on the build machine for each target platform.
FROM --platform=$BUILDPLATFORM ${REGISTRY}/library/golang:${GO_VERSION} AS build
ARG TARGETOS
ARG TARGETARCH
ARG MODULE
ARG CMD
ARG COMMIT=
ARG INPUTS=
ARG GOPROXY=https://goproxy.office.kaldera.lan
ENV CGO_ENABLED=0 GOFLAGS=-trimpath GOPROXY=${GOPROXY} GONOSUMDB=github.com/openkaldera/kaldera GOTOOLCHAIN=local
WORKDIR /src
# go.work names every module, so each is copied even when only one is built.
COPY go.work go.work.sum ./
COPY contracts/go contracts/go
COPY shared shared
COPY platform platform
COPY edge edge
RUN test -n "${MODULE}" -a -n "${CMD}" || (echo "MODULE and CMD are required" && exit 1)
RUN --mount=type=cache,target=/root/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    cd "${MODULE}" && GOOS="${TARGETOS}" GOARCH="${TARGETARCH}" go build -o /out/app \
      -ldflags="-s -w -buildid= -X github.com/openkaldera/kaldera/platform/internal/version.Commit=${COMMIT} -X github.com/openkaldera/kaldera/platform/internal/version.Inputs=${INPUTS}" \
      "./cmd/${CMD}"

FROM ${DISTROLESS}/static-debian12:nonroot
COPY --from=build /out/app /app
COPY LICENSE THIRD_PARTY.md /usr/share/licenses/kaldera/
USER 65532:65532
ENTRYPOINT ["/app"]
