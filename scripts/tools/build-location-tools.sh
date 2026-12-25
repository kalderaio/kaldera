#!/usr/bin/env bash
# Build the locator's external programs from pinned source releases into bin/location-tools (or $1):
#   NonLinLoc (Vel2Grid, Grid2Time, NLLoc) and GrowClust. Both are GPL-3 and run as separate programs.
# Needs curl, a C compiler, cmake and gfortran. Running it again with the same pins does nothing. Offline, set
# LOCATION_TOOLS_MIRROR to a base URL serving the same archives (by their names below); the checksums still apply.
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT=${1:-$(pwd)/bin/location-tools}

NLL_TAG=v7.00.16-beta
NLL_URL=https://github.com/alomax/NonLinLoc/archive/refs/tags/$NLL_TAG.tar.gz
NLL_SHA256=c47bffccab409b26f900fae12cece4de31521d6c7e58a63fdf90b141e1f7dfea
GC_COMMIT=53226cf7662ab5bab5db87138d1ae63227d4ba63
GC_URL=https://github.com/dttrugman/GrowClust/archive/$GC_COMMIT.tar.gz
GC_SHA256=8e1ea9928d421d06eebd85a2bb5b1676dcc529008ab0b77056866d18eeac613d

if [[ -n ${LOCATION_TOOLS_MIRROR:-} ]]; then
  NLL_URL=$LOCATION_TOOLS_MIRROR/NonLinLoc-$NLL_TAG.tar.gz
  GC_URL=$LOCATION_TOOLS_MIRROR/GrowClust-$GC_COMMIT.tar.gz
fi

STAMP="nonlinloc $NLL_TAG $NLL_SHA256; growclust $GC_COMMIT $GC_SHA256"
if [[ -f $OUT/VERSION && "$(cat "$OUT/VERSION")" == "$STAMP" ]]; then
  echo "location tools up to date in $OUT"
  exit 0
fi

CC=${CC:-cc}
FC=${FC:-$(command -v gfortran || echo /opt/homebrew/bin/gfortran)}
CMAKE=${CMAKE:-$(command -v cmake || echo /opt/homebrew/bin/cmake)}

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

fetch() { # url sha256 dest
  curl -fsSL -o "$3" "$1"
  local got
  got=$(sha256 "$3")
  if [[ $got != "$2" ]]; then
    echo "checksum mismatch for $1: $got" >&2
    exit 1
  fi
}

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/nll" "$WORK/gc" "$OUT/licenses"

fetch "$NLL_URL" "$NLL_SHA256" "$WORK/nll.tar.gz"
tar xzf "$WORK/nll.tar.gz" -C "$WORK/nll" --strip-components 1
src="$WORK/nll/src"
rm -rf "$src/bin" "$src/CMakeCache.txt"
mkdir -p "$src/bin"
(cd "$src" && CC=$CC "$CMAKE" -DCMAKE_C_COMPILER="$CC" -DCMAKE_C_FLAGS="-w" . >/dev/null &&
  make -j4 NLLoc Vel2Grid Grid2Time >/dev/null)
cp "$src/bin/NLLoc" "$src/bin/Vel2Grid" "$src/bin/Grid2Time" "$OUT/"
cp "$WORK/nll/LICENSE" "$OUT/licenses/NonLinLoc-LICENSE"

fetch "$GC_URL" "$GC_SHA256" "$WORK/gc.tar.gz"
tar xzf "$WORK/gc.tar.gz" -C "$WORK/gc" --strip-components 1
(cd "$WORK/gc/SRC" && make FC="$FC" CFLAGS="-O -w" >/dev/null)
cp "$WORK/gc/SRC/growclust" "$OUT/"
cp "$WORK/gc/license.txt" "$OUT/licenses/GrowClust-LICENSE"

{
  echo "NonLinLoc $NLL_TAG (A. Lomax), GNU GPL v3: https://github.com/alomax/NonLinLoc"
  echo "GrowClust 1.x at $GC_COMMIT (D. Trugman, P. Shearer), GNU GPL v3: https://github.com/dttrugman/GrowClust"
  echo "Built unmodified from these sources; the locator runs them as separate programs."
} >"$OUT/licenses/NOTICE"
printf '%s\n' "$STAMP" >"$OUT/VERSION"
echo "location tools built in $OUT: $(cd "$OUT" && ls NLLoc Vel2Grid Grid2Time growclust | tr '\n' ' ')"
