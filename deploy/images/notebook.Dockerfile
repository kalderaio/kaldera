# syntax=docker/dockerfile:1.7
# A researcher's notebook server: JupyterLab, the kaldera SDK, ObsPy and the scientific stack, and starter notebooks.
# It runs as the unprivileged user "researcher" with a read-only root file system; home is the person's own volume.
#   docker build -f deploy/images/notebook.Dockerfile -t harbor.local/kaldera/notebook:0.1.0 .
# Air-gapped: the base image comes from the Harbor mirror and packages from the internal PyPI mirror.
ARG REGISTRY=harbor.local/mirror-docker.io
# ObsPy has no wheel for every platform (linux/arm64): build its wheels with a compiler that stays out of the image.
FROM ${REGISTRY}/library/python:3.12-slim AS wheels
ARG PIP_INDEX_URL=https://pypi.office.kaldera.lan/simple
RUN apt-get update && apt-get install -y --no-install-recommends build-essential \
    && pip wheel --wheel-dir /wheels --index-url "${PIP_INDEX_URL}" "obspy==1.5.*" "numpy<3" "scipy>=1.11,<2"

FROM ${REGISTRY}/library/python:3.12-slim
ARG PIP_INDEX_URL=https://pypi.office.kaldera.lan/simple
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 MPLCONFIGDIR=/tmp/matplotlib \
    HOME=/home/researcher SHELL=/bin/bash
RUN --mount=type=bind,from=wheels,source=/wheels,target=/wheels \
    pip install --find-links /wheels --index-url "${PIP_INDEX_URL}" "jupyterhub==5.4.*" "jupyterlab==4.*" \
      "obspy==1.5.*" "numpy<3" "scipy>=1.11,<2" "pandas>=2,<3" "matplotlib>=3.8,<4" \
    && useradd --uid 1000 --gid 100 --home-dir /home/researcher --create-home --shell /bin/bash researcher
COPY platform/sdk/python /opt/kaldera/sdk
RUN pip install --index-url "${PIP_INDEX_URL}" --no-deps /opt/kaldera/sdk && rm -rf /opt/kaldera/sdk
COPY deploy/notebooks/user/starters /opt/kaldera/starters
# Servers have no internet: JupyterLab does not offer news or update checks.
COPY deploy/notebooks/user/lab/overrides.json /usr/local/share/jupyter/lab/settings/overrides.json
COPY --chmod=0755 deploy/notebooks/user/start-notebook.sh /usr/local/bin/start-notebook.sh
COPY LICENSE THIRD_PARTY.md /usr/share/licenses/kaldera/
ARG COMMIT=
ARG INPUTS=
ENV KALDERA_COMMIT=${COMMIT} KALDERA_INPUTS=${INPUTS}
USER 1000:100
WORKDIR /home/researcher
CMD ["/usr/local/bin/start-notebook.sh"]
