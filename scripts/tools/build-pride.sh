#!/usr/bin/env bash
# Build PRIDE PPP-AR (Wuhan University, GPL-3.0) from its pinned source into bin/pride-pppar (or $1), with bin/ and
# table/ as the deformation service expects (DEFORMATION_PRIDE_BIN, DEFORMATION_PRIDE_TABLES). The same pin and
# checksum as the service image. Needs curl, make and gfortran (macOS: brew install gcc). Running it again with the
# same pin does nothing. Offline, set PRIDE_MIRROR to a base URL serving PRIDE-PPPAR-<commit>.tar.gz.
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT=${1:-$(pwd)/bin/pride-pppar}
PRIDE_COMMIT=12352d9821aaf307f74dc131a2f2b62eeb9b4754
PRIDE_SHA256=00e3ab62990c35e90bab8fe7d3268f85cf35f09cd1eca5aaafa5006334f8bb1b
URL=https://github.com/PrideLab/PRIDE-PPPAR/archive/$PRIDE_COMMIT.tar.gz
[[ -n ${PRIDE_MIRROR:-} ]] && URL=$PRIDE_MIRROR/PRIDE-PPPAR-$PRIDE_COMMIT.tar.gz

STAMP="pride-pppar $PRIDE_COMMIT $PRIDE_SHA256"
if [[ -f $OUT/VERSION && "$(cat "$OUT/VERSION")" == "$STAMP" ]]; then
  echo "PRIDE PPP-AR up to date in $OUT"
  exit 0
fi
FC=${FC:-$(command -v gfortran || echo /opt/homebrew/bin/gfortran)}
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

W=$(mktemp -d)
trap 'rm -rf "$W"' EXIT
curl -fsSL -o "$W/pride.tar.gz" "$URL"
[[ $(sha256 "$W/pride.tar.gz") == "$PRIDE_SHA256" ]] || { echo "checksum mismatch for $URL" >&2; exit 1; }
tar -xzf "$W/pride.tar.gz" -C "$W" --exclude='*/example' --exclude='*/gui' --exclude='*/doc'
SRC=$W/PRIDE-PPPAR-$PRIDE_COMMIT
(cd "$SRC/src" && make -j4 FTN="$FC" && make install)
rm -rf "$OUT"
mkdir -p "$OUT/bin"
cp "$SRC"/bin/* "$OUT/bin/"
cp "$SRC/scripts/pdp3.sh" "$OUT/bin/pdp3"
cp "$SRC/scripts/merge2brdm.py" "$SRC/scripts/leoatx.py" "$SRC/scripts/pso2kin.py" "$OUT/bin/"
chmod 755 "$OUT"/bin/*
cp -r "$SRC/table" "$OUT/table"
cp "$SRC/LICENSE.txt" "$OUT/LICENSE.txt"
echo "$STAMP" >"$OUT/VERSION"
echo "PRIDE PPP-AR built into $OUT"
