#!/usr/bin/env bash
# Fetch one real day for exercising the deformation service's PRIDE PPP-AR path: JOG2 (a public IGS reference station)
# on 2026-10-14, and the Wuhan rapid (and, when reachable, final) products, broadcast navigation and PRIDE tables for
# that day, laid out as a product mirror (the same relative paths as ftp://igs.gnsswhu.cn/pub), plus an IGS ANTEX.
# Nothing is committed: everything goes to .state/pride-sample/ (about 60 MB; Wuhan's FTP server can be slow).
#
#   scripts/tools/pride-sample.sh
#   scripts/tools/build-pride.sh      # PRIDE PPP-AR into bin/pride-pppar (gfortran)
#   DEFORMATION_PRIDE_BIN=$PWD/bin/pride-pppar/bin DEFORMATION_PRIDE_TABLES=$PWD/bin/pride-pppar/table \
#     DEFORMATION_PRIDE_SAMPLE=$PWD/.state/pride-sample "$SCI_PYTHON" -m pytest services/deformation/tests/test_pride.py -k real
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT=.state/pride-sample
YEAR=2026 DOY=287 WEEK=2440
WHU=${PRIDE_SAMPLE_PRODUCTS:-ftp://igs.gnsswhu.cn/pub}
WCC=${PRIDE_SAMPLE_FINAL:-ftps://bdspride.com}
BKG=https://igs.bkg.bund.de/root_ftp/IGS

get() { # get url dest
  [[ -s $2 ]] && return
  mkdir -p "$(dirname "$2")"
  for i in 1 2 3 4 5; do
    curl -fsS --max-time 600 -o "$2.part" "$1" && mv "$2.part" "$2" && return
    echo "retrying $1" >&2
    sleep 5
  done
  rm -f "$2.part"
  echo "failed: $1" >&2
  return 1
}

get "$BKG/obs/$YEAR/$DOY/JOG200IDN_R_${YEAR}${DOY}0000_01D_30S_MO.crx.gz" "$OUT/obs/JOG200IDN_R_${YEAR}${DOY}0000_01D_30S_MO.crx.gz"
get "$BKG/BRDC/$YEAR/$DOY/BRDC00IGS_R_${YEAR}${DOY}0000_01D_MN.rnx.gz" \
  "$OUT/mirror/gps/data/daily/$YEAR/$DOY/${YEAR:2:2}p/BRDC00IGS_R_${YEAR}${DOY}0000_01D_MN.rnx.gz"
for f in 01D_05M_ORB.SP3 01D_30S_CLK.CLK 01D_01D_OSB.BIA 01D_01D_ERP.ERP 01D_30S_ATT.OBX; do
  case $f in *CLK*) sub=clock ;; *OSB*) sub=bias ;; *) sub=orbit ;; esac
  path="whu/phasebias/$YEAR/$sub/WUM0MGXRAP_${YEAR}${DOY}0000_$f.gz"
  get "$WHU/$path" "$OUT/mirror/$path"
  # Final products (WCC) live on bdspride.com over FTPS; optional here, as its certificate may not verify.
  path="wcc/$WEEK/WCC0OPSFIN_${YEAR}${DOY}0000_$f.gz"
  get "$WCC/$path" "$OUT/mirror/$path" || echo "final products not fetched: $path" >&2
done
# PRIDE's time-dependent tables, and the IGS ANTEX nearest to the one the products name (IGS20_2438, unpublished).
get "$WHU/whu/phasebias/table/leap.sec" "$OUT/mirror/whu/phasebias/table/leap.sec"
get "$WHU/whu/phasebias/table/sat_parameters" "$OUT/mirror/whu/phasebias/table/sat_parameters"
if [[ ! -s $OUT/antex/igs20_2437.atx ]]; then
  get https://files.igs.org/pub/station/general/pcv_archive/igs20_2437.atx.gz "$OUT/antex/igs20_2437.atx.gz"
  gunzip -f "$OUT/antex/igs20_2437.atx.gz"
fi
echo "sample in $OUT"
