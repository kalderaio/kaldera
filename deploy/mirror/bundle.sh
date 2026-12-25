#!/usr/bin/env bash
# Air-gap transfer of everything in images.lock.yaml as one bundle directory: images as OCI archives, charts as
# packages, release manifests as files, the lock itself, and SHA256SUMS over all of it. Refuses unpinned entries.
#
#   connected side:  deploy/mirror/bundle.sh export /media/usb/kaldera-bundle
#   inside:          deploy/mirror/bundle.sh import /media/usb/kaldera-bundle harbor.local
#   either side:     deploy/mirror/bundle.sh list            (what the lock holds, pinned or not; no network)
#
# --dry-run prints the commands instead of running them (import still verifies the checksums). --lock FILE reads
# another lock. Export needs skopeo, helm, curl and tofu (TOFU=terraform to use that); import needs skopeo, helm
# and oras, logged in to Harbor. Images land where mirror.sh puts them: <harbor>/mirror-<registry>/<path>:<tag>;
# charts in oci://<harbor>/charts; manifests as OCI artifacts in <harbor>/manifests/<name>:<version>.
#
# A platform release travels the same way: export --release vX.Y.Z (a version in deploy/releases, or a manifest file)
# packs exactly the images that manifest names, by digest, with their signatures and attestations (cosign save).
# Import verifies each signature against deploy/releases/cosign.pub (COSIGN_KEY for another key) and its digest
# against the manifest, and only when every image passes pushes them into <harbor>/kaldera/<name>:<built_in>
# (cosign load). Both need cosign.
#
# A delta: export --release vX.Y.Z --since vA.B.C packs only the images whose digest differs between the two
# manifests, plus both manifests. Its import first checks that Harbor already holds every other image of vX.Y.Z,
# signed (cosign verify against Harbor), and refuses with the list of those missing.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
lock=$here/images.lock.yaml
dry=false
release=
since=

usage() { sed -n '2,23p' "$0" >&2; exit 2; }

while [[ $# -gt 0 ]]; do
  case $1 in
    --dry-run) dry=true; shift ;;
    --lock) lock=${2:?--lock needs a file}; shift 2 ;;
    --release) release=${2:?--release needs a release}; shift 2 ;;
    --since) since=${2:?--since needs a release}; shift 2 ;;
    -h | --help) usage ;;
    *) break ;;
  esac
done
cmd=${1:-}
[[ -n $cmd ]] || usage
shift

run() {
  if $dry; then
    printf '+'
    printf ' %q' "$@"
    printf '\n'
  else
    "$@"
  fi
}

sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi
}

# One line per entry: kind, name, version, file in the bundle, source (image reference, chart repo or URL).
plan() {
  python3 - "$1" <<'PY'
import sys, yaml
lock = yaml.safe_load(open(sys.argv[1]))
for i in lock.get("images") or []:
    ref, tag = i["upstream"], i["tag"]
    print("image", ref, tag, "images/%s_%s.tar" % (ref.replace("/", "_"), tag), ref, sep="\t")
for c in lock.get("charts") or []:
    print("chart", c["name"], c["version"], "charts/%s-%s.tgz" % (c["name"], c["version"]), c["repo"], sep="\t")
for m in lock.get("manifests") or []:
    v = m["version"]
    print("manifest", m["name"], v, "manifests/%s-%s.yaml" % (m["name"], v), m["url"].replace("{version}", v), sep="\t")
PY
}

# A release by version (vX.Y.Z or X.Y.Z, from deploy/releases) or by manifest file.
manifest() {
  if [[ -f $1 ]]; then echo "$1"; else echo "$here/../releases/v${1#v}.yaml"; fi
}

# One line per platform image of a release manifest: name, tag (the release that built it), digest, source
# repository, and whether a bundle holds it: "carried" when the second manifest has the same digest, else "packed".
release_plan() {
  python3 - "$1" "${2:-}" <<'PY'
import sys, yaml
def load(path):
    try:
        m = yaml.safe_load(open(path))
    except OSError as e:
        sys.exit("%s: %s" % (path, e.strerror))
    if not m.get("source") or any(not i.get("digest") for i in m["images"]):
        sys.exit("%s: release %s is planned, not built: it has no digests" % (path, m.get("version")))
    return m
m = load(sys.argv[1])
old = {i["name"]: i["digest"] for i in load(sys.argv[2])["images"]} if sys.argv[2] else {}
for i in m["images"]:
    held = "carried" if old.get(i["name"]) == i["digest"] else "packed"
    print(i["name"], i["built_in"], i["digest"], m["source"], held, sep="\t")
PY
}

refuse_unpinned() {
  local unpinned
  unpinned=$(plan "$1" | awk -F'\t' '$3 == "" { print $2 }' | paste -sd, - | sed 's/,/, /g')
  if [[ -n $unpinned ]]; then
    echo "unpinned (pin them after the pilot test): $unpinned" >&2
    exit 1
  fi
}

case $cmd in
  list)
    plan "$lock" | awk -F'\t' '{ printf "%-9s %-70s %s\n", $1, $2, ($3 == "" ? "UNPINNED" : $3) }'
    ;;

  export)
    dir=${1:?export needs a destination directory}
    if [[ -n $release ]]; then
      release=$(manifest "$release")
      [[ -z $since ]] || since=$(manifest "$since")
      rows=$(release_plan "$release" "$since")
      run mkdir -p "$dir/release"
      while IFS=$'\t' read -r name _ digest source held; do
        [[ $held == packed ]] || continue
        run cosign save --dir "$dir/release/$name" "$source/$name@$digest"
      done <<<"$rows"
      run cp "$release" "$dir/release.yaml"
      [[ -z $since ]] || run cp "$since" "$dir/since.yaml"
      [[ -z $since ]] || echo "delta from $(sed -nE 's/^version: "?([^"]*)"?/\1/p' "$since"): $(grep -c $'\tpacked$' <<<"$rows") of $(wc -l <<<"$rows" | tr -d ' ') images" >&2
    else
      [[ -z $since ]] || { echo "--since needs --release" >&2; exit 2; }
      refuse_unpinned "$lock"
      run mkdir -p "$dir/images" "$dir/charts" "$dir/manifests"
      while IFS=$'\t' read -r kind name version file source; do
        case $kind in
          image) run skopeo copy --all "docker://$source:$version" "oci-archive:$dir/$file" ;;
          chart) run helm pull "$name" --repo "$source" --version "$version" -d "$dir/charts" ;;
          manifest) run curl -fsSL --retry 3 -o "$dir/$file" "$source" ;;
        esac
      done < <(plan "$lock")
      # The OpenStack provider for deploy/openstack/tofu, for a filesystem_mirror on the inside.
      run "${TOFU:-tofu}" -chdir="$here/../openstack/tofu" providers mirror "$dir/tofu-providers"
      run cp "$lock" "$dir/images.lock.yaml"
    fi
    if $dry; then
      echo "+ (checksums of every file into $dir/SHA256SUMS)"
    else
      files=$(cd "$dir" && find . -type f ! -name SHA256SUMS | LC_ALL=C sort | sed 's#^\./##')
      (cd "$dir" && while read -r f; do sha256 "$f"; done <<<"$files" >SHA256SUMS)
      echo "bundle written: $dir ($(wc -l <"$dir/SHA256SUMS" | tr -d ' ') files)"
    fi
    ;;

  import)
    dir=${1:?import needs the bundle directory}
    harbor=${2:?import needs the Harbor host}
    [[ -f $dir/SHA256SUMS && (-f $dir/images.lock.yaml || -f $dir/release.yaml) ]] ||
      { echo "$dir is not a bundle (no SHA256SUMS, lock or release)" >&2; exit 1; }
    (cd "$dir" && sha256 -c --quiet SHA256SUMS) || { echo "checksums do not match: the bundle is damaged or altered" >&2; exit 1; }
    if [[ -f $dir/release.yaml ]]; then
      key=${COSIGN_KEY:-$here/../releases/cosign.pub}
      [[ -f $key ]] || { echo "no cosign public key at $key: the release's signatures cannot be verified" >&2; exit 1; }
      if [[ -f $dir/since.yaml ]]; then rows=$(release_plan "$dir/release.yaml" "$dir/since.yaml"); else rows=$(release_plan "$dir/release.yaml"); fi
      missing=()
      while IFS=$'\t' read -r name tag digest _ held; do
        [[ $held == carried ]] || continue
        verify=(cosign verify --key "$key" --insecure-ignore-tlog=true "$harbor/kaldera/$name@$digest")
        if $dry; then
          run "${verify[@]}"
        elif ! "${verify[@]}" </dev/null >/dev/null 2>&1; then
          missing+=("$name@$digest (from $tag)")
        fi
      done <<<"$rows"
      if [[ ${#missing[@]} -gt 0 ]]; then
        {
          echo "this delta bundle needs images that $harbor/kaldera does not hold, signed:"
          printf '  %s\n' "${missing[@]}"
          echo "import the release they come from first, or a full bundle of this release"
        } >&2
        exit 1
      fi
      while IFS=$'\t' read -r name _ digest _ held; do
        [[ $held == packed ]] || continue
        grep -q "  release/$name/index.json\$" "$dir/SHA256SUMS" || { echo "$name is in the release but not in the bundle" >&2; exit 1; }
        verify=(cosign verify --key "$key" --insecure-ignore-tlog=true --local-image "$dir/release/$name")
        if $dry; then
          run "${verify[@]}"
        else
          signed=$("${verify[@]}" 2>/dev/null) || { echo "$name: no valid signature by $key" >&2; exit 1; }
          python3 -c 'import json, sys; sys.exit(sys.argv[1] not in {p["critical"]["image"]["docker-manifest-digest"] for p in json.loads(sys.argv[2])})' \
            "$digest" "$signed" || { echo "$name: the signed image is not $digest from the release manifest" >&2; exit 1; }
        fi
      done <<<"$rows"
      while IFS=$'\t' read -r name tag _ _ held; do
        [[ $held == packed ]] || continue
        run cosign load --dir "$dir/release/$name" "$harbor/kaldera/$name:$tag"
      done <<<"$rows"
      $dry || echo "release $(sed -nE 's/^version: "?([^"]*)"?/\1/p' "$dir/release.yaml") imported into $harbor/kaldera"
    fi
    [[ -f $dir/images.lock.yaml ]] || exit 0
    refuse_unpinned "$dir/images.lock.yaml"
    while IFS=$'\t' read -r kind name version file source; do
      grep -q "  $file\$" "$dir/SHA256SUMS" || { echo "$file is in the lock but not in the bundle" >&2; exit 1; }
      case $kind in
        image)
          registry=${source%%/*}
          run skopeo copy --all "oci-archive:$dir/$file" "docker://$harbor/mirror-$registry/${source#*/}:$version"
          ;;
        chart) run helm push "$dir/$file" "oci://$harbor/charts" ;;
        manifest)
          (cd "$dir/manifests" && run oras push "$harbor/manifests/$name:$version" "$(basename "$file"):application/yaml")
          ;;
      esac
    done < <(plan "$dir/images.lock.yaml")
    $dry || echo "imported into $harbor"
    ;;

  *) usage ;;
esac
