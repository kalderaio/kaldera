#!/usr/bin/env bash
# Copies the pinned images and charts in images.lock.yaml into Harbor (run on the transfer host that can reach both,
# or in two steps: export to a disk with --dest-dir, carry it in, import). Refuses unpinned entries.
#
#   deploy/mirror/mirror.sh harbor.local            # online transfer host
#   deploy/mirror/mirror.sh --dest-dir /media/usb   # export to removable media
set -euo pipefail
cd "$(dirname "$0")"
dest=${1:?harbor host, or --dest-dir DIR}
dir=${2:-}
python3 - <<'PY' || exit 1
import sys, yaml
lock = yaml.safe_load(open("images.lock.yaml"))
bad = [i["upstream"] for i in lock["images"] if not i["tag"]] + [c["name"] for c in lock["charts"] if not c["version"]]
if bad:
    sys.exit("unpinned (pin them after the pilot test): " + ", ".join(bad))
PY
python3 -c 'import yaml; [print(i["upstream"], i["tag"]) for i in yaml.safe_load(open("images.lock.yaml"))["images"]]' |
while read -r image tag; do
  registry=${image%%/*}
  path=${image#*/}
  if [[ $dest == --dest-dir ]]; then
    mkdir -p "$dir"
    skopeo copy --all "docker://$image:$tag" "oci-archive:$dir/${path//\//_}_$tag.tar"
  else
    skopeo copy --all "docker://$image:$tag" "docker://$dest/mirror-$registry/$path:$tag"
  fi
done
python3 -c 'import yaml; [print(c["repo"], c["name"], c["version"]) for c in yaml.safe_load(open("images.lock.yaml"))["charts"]]' |
while read -r repo name version; do
  helm pull "$name" --repo "$repo" --version "$version" -d "${dir:-.charts}"
  [[ $dest == --dest-dir ]] || helm push "${dir:-.charts}/$name-$version.tgz" "oci://$dest/charts"
done
