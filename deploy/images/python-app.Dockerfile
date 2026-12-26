# syntax=docker/dockerfile:1.7
# The event applications (services/magnitude, classifier, detector and locator), similarity, momenttensor, infrasound and thermal, with the platform SDK. Build from the
# repository root, one image per application:
#   docker build -f deploy/images/python-app.Dockerfile --build-arg APP=magnitude -t harbor.local/kaldera/magnitude:0.1.0 .
# Air-gapped: the base image comes from the Harbor mirror and packages from the internal PyPI mirror.
# The locator also gets NonLinLoc and GrowClust (GPL-3, run as separate programs), built from pinned sources by
# scripts/tools/build-location-tools.sh into /opt/location-tools with their licences; set LOCATION_TOOLS_MIRROR when the
# build has no internet access.
ARG REGISTRY=harbor.local/mirror-docker.io
FROM ${REGISTRY}/library/python:3.12-slim AS location-tools
ARG APP
ARG LOCATION_TOOLS_MIRROR=
COPY scripts/tools/build-location-tools.sh /src/scripts/tools/build-location-tools.sh
RUN mkdir -p /opt/location-tools && if [ "${APP}" = locator ]; then \
      apt-get update && apt-get install -y --no-install-recommends build-essential cmake gfortran curl ca-certificates \
      && LOCATION_TOOLS_MIRROR="${LOCATION_TOOLS_MIRROR}" /src/scripts/tools/build-location-tools.sh /opt/location-tools; fi

FROM ${REGISTRY}/library/python:3.12-slim
ARG APP
ARG PIP_INDEX_URL=https://pypi.office.kaldera.lan/simple
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 MPLCONFIGDIR=/tmp/matplotlib HOME=/tmp APP=${APP} \
    LOCATOR_TOOLS=/opt/location-tools LOCATOR_DATA=/tmp/locator
RUN test -n "${APP}" && pip install --index-url "${PIP_INDEX_URL}" "obspy==1.5.*" "numpy<3" "scipy>=1.11,<2" \
    && if [ "${APP}" = classifier ]; then pip install --index-url "${PIP_INDEX_URL}" "scikit-learn>=1.4,<2" "joblib>=1.3"; fi \
    && if [ "${APP}" = similarity ]; then pip install --index-url "${PIP_INDEX_URL}" "psycopg[binary]>=3.2,<4"; fi \
    && if [ "${APP}" = momenttensor ]; then pip install --index-url "${PIP_INDEX_URL}" "psycopg[binary]>=3.2,<4"; fi \
    && if [ "${APP}" = infrasound ]; then pip install --index-url "${PIP_INDEX_URL}" "psycopg[binary]>=3.2,<4" "pillow>=13,<14"; fi \
    && if [ "${APP}" = thermal ]; then pip install --index-url "${PIP_INDEX_URL}" "psycopg[binary]>=3.2,<4" "pillow>=13,<14"; fi \
    && if [ "${APP}" = locator ]; then apt-get update && apt-get install -y --no-install-recommends libgfortran5 \
      && rm -rf /var/lib/apt/lists/*; fi
COPY --from=location-tools /opt/location-tools /opt/location-tools
# app.py finds the SDK at ../../platform/sdk/python and its package next to it, so the layout mirrors the repository.
COPY platform/sdk/python/kaldera /app/platform/sdk/python/kaldera
COPY services/${APP}/app.py /app/services/${APP}/app.py
COPY services/${APP}/${APP} /app/services/${APP}/${APP}
COPY LICENSE THIRD_PARTY.md /usr/share/licenses/kaldera/
ARG COMMIT=
ARG INPUTS=
ENV KALDERA_COMMIT=${COMMIT} KALDERA_INPUTS=${INPUTS}
USER 65532:65532
ENTRYPOINT ["sh", "-c", "exec python /app/services/${APP}/app.py \"$@\"", "--"]
