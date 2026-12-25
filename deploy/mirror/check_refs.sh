#!/usr/bin/env bash
# Every image reference uses the layout mirror.sh and bundle.sh write into Harbor:
#   harbor.local/mirror-<registry>/<path>  a third-party image
#   harbor.local/kaldera/<name>          the platform's own images
#   oci://harbor.local/charts, harbor.local/manifests/<name>
# or names its upstream registry, which containerd on every node redirects to mirror-<registry> (hosts.toml).
# Checks the files in deploy/, scripts/ and docs/ (not the local stack), the rendered overlays, the registries of the
# lock's images, and the platform release the overlays pin.
set -euo pipefail
cd "$(dirname "$0")/../.."
registries='docker.io quay.io ghcr.io registry.k8s.io gcr.io'
re_regs=$(sed 's/\./\\./g; s/ /|/g' <<<"$registries")
fails=0

fail() {
  echo "FAIL $*" >&2
  fails=$((fails + 1))
}

# Harbor references written out in files.
while IFS= read -r hit; do
  ref=${hit#*:*:}
  if ! grep -qE "^(harbor\.local|\\\$\{HARBOR_HOST\})/(v2/)?(mirror-($re_regs)(/|$)|kaldera/|charts$|manifests/|mirror-<registry>/)" <<<"$ref"; then
    fail "${hit%%:*}: $ref is not harbor.local/mirror-<registry>/..."
  fi
done < <(grep -rnoIE '(harbor\.local|\$\{HARBOR_HOST\})/[^ "'"'"'`),]*' deploy scripts docs --exclude-dir=local --exclude=check_refs.sh || true)

# Images in what ArgoCD applies.
for d in deploy/k8s/overlays/office deploy/k8s/overlays/national deploy/openstack/platform deploy/remote-access/headscale \
  deploy/data deploy/rook-ceph deploy/strimzi/overlays/office; do
  while IFS= read -r img; do
    if ! grep -qE "^(harbor\.local/(kaldera|mirror-($re_regs))/|($re_regs)/)" <<<"$img"; then
      fail "$d: image $img is neither in Harbor's layout nor from a mirrored registry ($registries)"
    fi
  done < <(kubectl kustomize "$d" | sed -nE 's/^[[:space:]-]*image:[[:space:]]*"?([^"[:space:]]+)"?.*/\1/p' | sort -u)
done

# Every image in the lock comes from a registry the nodes redirect to Harbor.
while IFS= read -r up; do
  [[ " $registries " == *" ${up%%/*} "* ]] || fail "images.lock.yaml: $up is from a registry the nodes do not mirror"
done < <(sed -nE 's/.*upstream:[[:space:]]*([^,[:space:]]+).*/\1/p' deploy/mirror/images.lock.yaml)

# Platform images come from one release: each overlay pins it, and its manifest covers every image deploy/k8s uses.
python3 deploy/releases/release.py check >/dev/null || fail "deploy/releases: the overlays' release pins"

if ((fails)); then
  echo "$fails image reference(s) outside the Harbor layout" >&2
  exit 1
fi
echo "image references ok"
