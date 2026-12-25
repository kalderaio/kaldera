# syntax=docker/dockerfile:1.7
# The machine-learning picker (services/mlpicker) with the platform SDK, PyTorch (CPU) and SeisBench.
# Build from the repository root:
#   docker build -f deploy/images/mlpicker.Dockerfile -t harbor.local/kaldera/mlpicker:0.1.0 .
# Air-gapped: the base image comes from the Harbor mirror and packages from the internal PyPI mirror. The model
# weights are fetched once, at build time, from SEISBENCH_REMOTE (the internal mirror of SeisBench's repository),
# into the image (an empty SEISBENCH_REMOTE uses SeisBench's own); on site nothing is downloaded at run time.
ARG REGISTRY=harbor.local/mirror-docker.io
FROM ${REGISTRY}/library/python:3.12-slim
ARG PIP_INDEX_URL=https://pypi.office.kaldera.lan/simple
ARG TORCH_INDEX_URL=https://pypi.office.kaldera.lan/torch-cpu/simple
ARG SEISBENCH_REMOTE=https://seisbench.office.kaldera.lan/
ARG WEIGHTS=instance
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 MPLCONFIGDIR=/tmp/matplotlib HOME=/tmp \
    SEISBENCH_CACHE_ROOT=/opt/seisbench MLPICKER_WEIGHTS=${WEIGHTS}
RUN pip install --index-url "${PIP_INDEX_URL}" --extra-index-url "${TORCH_INDEX_URL}" \
      "torch>=2.2,<3" "seisbench>=0.10,<1" "obspy==1.5.*" "numpy<3"
RUN if [ -n "${SEISBENCH_REMOTE}" ]; then export SEISBENCH_REMOTE_ROOT="${SEISBENCH_REMOTE}"; fi \
    && python -c "import seisbench.models as m; m.PhaseNet.from_pretrained('${WEIGHTS}')" \
    && chmod -R a+rX /opt/seisbench
COPY platform/sdk/python/kaldera /app/platform/sdk/python/kaldera
COPY services/mlpicker/app.py /app/services/mlpicker/app.py
COPY services/mlpicker/mlpicker /app/services/mlpicker/mlpicker
COPY LICENSE THIRD_PARTY.md /usr/share/licenses/kaldera/
ARG COMMIT=
ARG INPUTS=
ENV KALDERA_COMMIT=${COMMIT} KALDERA_INPUTS=${INPUTS}
USER 65532:65532
ENTRYPOINT ["python", "/app/services/mlpicker/app.py"]
