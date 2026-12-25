#!/bin/sh
# GET /version: the release from the pod (KALDERA_RELEASE), the commit and inputs hash from the image.
set -eu
printf '{"release":"%s","commit":"%s","inputs":"%s"}\n' \
  "${KALDERA_RELEASE:-0.0.0-dev}" "${KALDERA_COMMIT:-}" "${KALDERA_INPUTS:-}" >/tmp/version.json
