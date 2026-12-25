# syntax=docker/dockerfile:1.7
# Deformation service (services/deformation) with the platform SDK and PRIDE PPP-AR. Build from the repository root:
#   docker build -f deploy/images/deformation.Dockerfile -t harbor.local/kaldera/deformation:0.1.0 .
# Air-gapped: the base image comes from the Harbor mirror, packages from the internal PyPI mirror, and the PRIDE
# PPP-AR source from PRIDE_MIRROR (a base URL serving PRIDE-PPPAR-<commit>.tar.gz); the checksum still applies.
#
# PRIDE PPP-AR (Wuhan University, GPL-3.0) is built from a pinned commit of github.com/PrideLab/PRIDE-PPPAR
# (v3.2.13; the repository's tags stop at 2023) and runs as separate programs; its licence and the source URL are
# kept in /usr/share/licenses/pride-pppar.
ARG REGISTRY=harbor.local/mirror-docker.io
FROM ${REGISTRY}/library/python:3.12-slim AS pride
ARG PRIDE_COMMIT=12352d9821aaf307f74dc131a2f2b62eeb9b4754
ARG PRIDE_SHA256=00e3ab62990c35e90bab8fe7d3268f85cf35f09cd1eca5aaafa5006334f8bb1b
ARG PRIDE_MIRROR=
RUN apt-get update && apt-get install -y --no-install-recommends gfortran gcc make curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN url="${PRIDE_MIRROR:-https://github.com/PrideLab/PRIDE-PPPAR/archive}/${PRIDE_MIRROR:+PRIDE-PPPAR-}${PRIDE_COMMIT}.tar.gz" \
    && curl -fsSL -o pride.tar.gz "$url" \
    && echo "${PRIDE_SHA256}  pride.tar.gz" | sha256sum -c - \
    && tar -xzf pride.tar.gz --exclude='*/example' --exclude='*/gui' --exclude='*/doc' \
    && mv PRIDE-PPPAR-${PRIDE_COMMIT} pride && rm pride.tar.gz
RUN cd pride/src && make -j"$(nproc)" && make install \
    && mkdir -p /opt/pride/bin /usr/share/licenses/pride-pppar \
    && cp ../bin/* /opt/pride/bin/ \
    && cp ../scripts/pdp3.sh /opt/pride/bin/pdp3 \
    && cp ../scripts/merge2brdm.py ../scripts/leoatx.py ../scripts/pso2kin.py /opt/pride/bin/ \
    && sed -i 's|^#!/usr/bin/env python$|#!/usr/bin/env python3|' /opt/pride/bin/*.py \
    && chmod 755 /opt/pride/bin/* \
    && cp -r ../table /opt/pride/table \
    && cp ../LICENSE.txt /usr/share/licenses/pride-pppar/LICENSE \
    && printf 'PRIDE PPP-AR 3.2.13\nhttps://github.com/PrideLab/PRIDE-PPPAR/tree/%s\n' "${PRIDE_COMMIT}" \
      >/usr/share/licenses/pride-pppar/SOURCE

FROM ${REGISTRY}/library/python:3.12-slim
ARG PIP_INDEX_URL=https://pypi.office.kaldera.lan/simple
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 HOME=/tmp \
    DEFORMATION_PRIDE_BIN=/opt/pride/bin DEFORMATION_PRIDE_TABLES=/opt/pride/table PATH=/opt/pride/bin:$PATH
# pdp3 is a bash script that needs gawk, bc, GNU date and diff; the Fortran programs need libgfortran.
RUN apt-get update && apt-get install -y --no-install-recommends libgfortran5 gawk bc diffutils \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --index-url "${PIP_INDEX_URL}" "numpy<3" "scipy>=1.11,<2" "psycopg[binary]>=3.2,<4" "hatanaka>=2.8,<3"
COPY --from=pride /opt/pride /opt/pride
COPY --from=pride /usr/share/licenses/pride-pppar /usr/share/licenses/pride-pppar
# app.py finds the SDK at ../../platform/sdk/python, so the layout mirrors the repository.
COPY platform/sdk/python/kaldera /app/platform/sdk/python/kaldera
COPY services/deformation/app.py /app/services/deformation/app.py
COPY services/deformation/deformation /app/services/deformation/deformation
WORKDIR /app/services/deformation
COPY LICENSE THIRD_PARTY.md /usr/share/licenses/kaldera/
ARG COMMIT=
ARG INPUTS=
ENV KALDERA_COMMIT=${COMMIT} KALDERA_INPUTS=${INPUTS}
USER 65532:65532
EXPOSE 8113
CMD ["python", "app.py", "serve"]
