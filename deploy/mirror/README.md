# deploy/mirror

`images.lock.yaml` pins every image, chart and release manifest; `mirror.sh` copies images and charts into Harbor
from a host that reaches both, and `bundle.sh` carries everything across an air gap as a checksummed bundle
(`export` outside, `import` inside, `list` and `--dry-run` anywhere; `bundle_test.sh` tests it offline). Both put
images at `harbor.local/mirror-<registry>/<path>`; `check_refs.sh` (in `make check`) fails on any image reference in
`deploy/`, `scripts/` or `docs/`, or in the rendered overlays, that does not follow that layout, and runs
`deploy/releases/release.py check` on the release the overlays pin. `bundle.sh --release vX.Y.Z`
carries a platform release: its signed images by digest, verified against `deploy/releases/cosign.pub` on import;
`--since vA.B.C` makes a delta of only the images that changed. See
[docs/operations/releases.md](../../docs/operations/releases.md).
