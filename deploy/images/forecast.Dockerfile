# syntax=docker/dockerfile:1.7
# Forecast service (services/forecast) with the platform SDK. Build from the repository root:
#   docker build -f deploy/images/forecast.Dockerfile -t harbor.local/kaldera/forecast:0.1.0 .
# Air-gapped: the base image comes from the Harbor mirror and packages from the internal PyPI mirror.
ARG REGISTRY=harbor.local/mirror-docker.io
FROM ${REGISTRY}/library/python:3.12-slim
ARG PIP_INDEX_URL=https://pypi.office.kaldera.lan/simple
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 MPLCONFIGDIR=/tmp/matplotlib HOME=/tmp
RUN pip install --index-url "${PIP_INDEX_URL}" "obspy==1.5.*" "numpy<3" "scipy>=1.11,<2" "psycopg[binary]>=3.2,<4"
# app.py finds the SDK at ../../platform/sdk/python, so the layout mirrors the repository.
COPY platform/sdk/python/kaldera /app/platform/sdk/python/kaldera
COPY services/forecast/app.py /app/services/forecast/app.py
COPY services/forecast/forecast /app/services/forecast/forecast
WORKDIR /app/services/forecast
COPY LICENSE THIRD_PARTY.md /usr/share/licenses/kaldera/
ARG COMMIT=
ARG INPUTS=
ENV KALDERA_COMMIT=${COMMIT} KALDERA_INPUTS=${INPUTS}
USER 65532:65532
EXPOSE 8124
CMD ["python", "app.py", "serve"]
