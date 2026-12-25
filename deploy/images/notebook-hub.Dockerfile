# syntax=docker/dockerfile:1.7
# JupyterHub for kaldera notebooks: console sign-in, Docker and Kubernetes spawners, and the idle culler. Build from
# the repository root:
#   docker build -f deploy/images/notebook-hub.Dockerfile -t harbor.local/kaldera/notebook-hub:0.1.0 .
# Air-gapped: the base image comes from the Harbor mirror and packages from the internal PyPI mirror.
ARG HUB_BASE=harbor.local/mirror-quay.io/jupyterhub/jupyterhub:5.4
FROM ${HUB_BASE}
ARG PIP_INDEX_URL=https://pypi.office.kaldera.lan/simple
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PYTHONPATH=/srv/kaldera
RUN pip install --index-url "${PIP_INDEX_URL}" "dockerspawner==14.*" "jupyterhub-kubespawner==7.*" "jupyterhub-idle-culler==1.*"
COPY deploy/notebooks/hub/kaldera_hub.py /srv/kaldera/kaldera_hub.py
COPY deploy/notebooks/hub/jupyterhub_config.py /srv/jupyterhub/jupyterhub_config.py
WORKDIR /srv/jupyterhub
RUN mkdir -p /srv/jupyterhub/data
COPY LICENSE THIRD_PARTY.md /usr/share/licenses/kaldera/
ARG COMMIT=
ARG INPUTS=
ENV KALDERA_COMMIT=${COMMIT} KALDERA_INPUTS=${INPUTS}
CMD ["jupyterhub", "-f", "/srv/jupyterhub/jupyterhub_config.py"]
