#!/usr/bin/env bash
# Offline test of bundle.sh: listing, the unpinned refusal, export and import plans (--dry-run), the checksum
# check on import, and platform releases, full and delta. Needs only python3 with PyYAML and sha256sum or shasum.
set -euo pipefail
bundle=$(cd "$(dirname "$0")" && pwd)/bundle.sh
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fails=0

check() {
  local name=$1 pattern=$2 output=$3
  if grep -qF -- "$pattern" <<<"$output"; then
    echo "ok   $name"
  else
    echo "FAIL $name: no '$pattern' in:" >&2
    echo "$output" >&2
    fails=$((fails + 1))
  fi
}

cat >"$tmp/pinned.yaml" <<'YAML'
images:
  - { upstream: quay.io/example/app, tag: "1.2.3" }
charts:
  - { repo: https://charts.example.org, name: example, version: "0.4.0" }
manifests:
  - { name: example-components, url: "https://example.org/releases/{version}/components.yaml", version: "v1.0.0" }
YAML
sed 's/"1.2.3"/""/' "$tmp/pinned.yaml" >"$tmp/unpinned.yaml"

out=$("$bundle" --lock "$tmp/unpinned.yaml" list)
check "list marks unpinned" "UNPINNED" "$out"
check "list shows pinned chart" "0.4.0" "$out"

if out=$("$bundle" --dry-run --lock "$tmp/unpinned.yaml" export "$tmp/b" 2>&1); then
  echo "FAIL export of an unpinned lock succeeded" >&2
  fails=$((fails + 1))
else
  check "export refuses unpinned" "unpinned (pin them after the pilot test): quay.io/example/app" "$out"
fi

out=$("$bundle" --dry-run --lock "$tmp/pinned.yaml" export "$tmp/b")
check "export copies the image" "skopeo copy --all docker://quay.io/example/app:1.2.3 oci-archive:$tmp/b/images/quay.io_example_app_1.2.3.tar" "$out"
check "export pulls the chart" "helm pull example --repo https://charts.example.org --version 0.4.0" "$out"
check "export fetches the manifest" "https://example.org/releases/v1.0.0/components.yaml" "$out"
check "export mirrors the tofu provider" "providers mirror $tmp/b/tofu-providers" "$out"
if [[ -e $tmp/b ]]; then
  echo "FAIL dry-run wrote $tmp/b" >&2
  fails=$((fails + 1))
else
  echo "ok   dry-run writes nothing"
fi

# A real export with stand-ins for skopeo, helm, curl and tofu that write their output files, then a dry-run import
# of the result: the checksums written on one side verify on the other.
stubs=$tmp/stubs
mkdir -p "$stubs"
cat >"$stubs/skopeo" <<'SH'
#!/usr/bin/env bash
dest=${!#}; echo image >"${dest#oci-archive:}"
SH
cat >"$stubs/helm" <<'SH'
#!/usr/bin/env bash
[[ $1 == pull ]] && echo chart >"${!#}/$2-${6}.tgz"
SH
cat >"$stubs/curl" <<'SH'
#!/usr/bin/env bash
while [[ $# -gt 0 ]]; do [[ $1 == -o ]] && { echo manifest >"$2"; exit 0; }; shift; done
SH
printf '#!/usr/bin/env bash\n' >"$stubs/tofu"
chmod +x "$stubs"/*
PATH=$stubs:$PATH "$bundle" --lock "$tmp/pinned.yaml" export "$tmp/real" >/dev/null
check "export writes checksums" "images/quay.io_example_app_1.2.3.tar" "$(cat "$tmp/real/SHA256SUMS")"
out=$("$bundle" --dry-run import "$tmp/real" harbor.test)
check "an exported bundle imports" "docker://harbor.test/mirror-quay.io/example/app:1.2.3" "$out"

b=$tmp/bundle
mkdir -p "$b/images" "$b/charts" "$b/manifests"
cp "$tmp/pinned.yaml" "$b/images.lock.yaml"
echo image >"$b/images/quay.io_example_app_1.2.3.tar"
echo chart >"$b/charts/example-0.4.0.tgz"
echo manifest >"$b/manifests/example-components-v1.0.0.yaml"
if command -v sha256sum >/dev/null; then sum="sha256sum"; else sum="shasum -a 256"; fi
(cd "$b" && $sum images.lock.yaml images/* charts/* manifests/* >SHA256SUMS)

out=$("$bundle" --dry-run import "$b" harbor.test)
check "import pushes the image to the mirror path" "docker://harbor.test/mirror-quay.io/example/app:1.2.3" "$out"
check "import pushes the chart" "helm push $b/charts/example-0.4.0.tgz oci://harbor.test/charts" "$out"
check "import pushes the manifest" "oras push harbor.test/manifests/example-components:v1.0.0 example-components-v1.0.0.yaml:application/yaml" "$out"

echo tampered >"$b/charts/example-0.4.0.tgz"
if out=$("$bundle" --dry-run import "$b" harbor.test 2>&1); then
  echo "FAIL import of an altered bundle succeeded" >&2
  fails=$((fails + 1))
else
  check "import refuses an altered bundle" "checksums do not match" "$out"
fi

# A platform release: exactly the manifest's digests, signatures verified against the key before anything is pushed.
d1=sha256:$(printf 'a%.0s' {1..64})
d2=sha256:$(printf 'b%.0s' {1..64})
cat >"$tmp/v1.2.0.yaml" <<YAML
version: "1.2.0"
commit: "c0ffee"
source: "ghcr.io/example/kaldera"
images:
  - { name: ingest, digest: "$d1", inputs: "sha256:$(printf '1%.0s' {1..64})", built_in: "1.2.0", carried: false }
  - { name: console, digest: "$d2", inputs: "sha256:$(printf '2%.0s' {1..64})", built_in: "1.2.0", carried: false }
YAML
sed 's/digest: "sha256:b*"/digest: ""/' "$tmp/v1.2.0.yaml" >"$tmp/v1.3.0.yaml"
if out=$("$bundle" --dry-run --release "$tmp/v1.3.0.yaml" export "$tmp/r" 2>&1); then
  echo "FAIL export of a planned release succeeded" >&2
  fails=$((fails + 1))
else
  check "export refuses a planned release" "planned, not built" "$out"
fi
if out=$("$bundle" --dry-run --release v9.9.9 export "$tmp/r" 2>&1); then
  echo "FAIL export of an unknown release succeeded" >&2
  fails=$((fails + 1))
else
  check "a release by version is read from deploy/releases" "releases/v9.9.9.yaml" "$out"
fi
out=$("$bundle" --dry-run --release "$tmp/v1.2.0.yaml" export "$tmp/r")
check "release export saves by digest" "cosign save --dir $tmp/r/release/ingest ghcr.io/example/kaldera/ingest@$d1" "$out"
if grep -q skopeo <<<"$out"; then
  echo "FAIL a release export also copies the lock's images" >&2
  fails=$((fails + 1))
else
  echo "ok   release export holds only the release"
fi

cat >"$stubs/cosign" <<'SH'
#!/usr/bin/env bash
case $1 in
  save) mkdir -p "$3" && echo "${4#*@}" >"$3/index.json" ;;
  verify) [[ -z ${STUB_UNSIGNED:-} ]] || exit 1
    if [[ ${!#} == *@* ]]; then grep -qxF "${!#}" "${STUB_HARBOR:-/dev/null}" || exit 1; d=${!#}; d=${d#*@}
    else d=${STUB_DIGEST:-$(cat "${!#}/index.json")}; fi
    echo "[{\"critical\":{\"image\":{\"docker-manifest-digest\":\"$d\"}}}]" ;;
  load) echo "$*" >>"$STUB_LOG" ;;
esac
SH
chmod +x "$stubs/cosign"
PATH=$stubs:$PATH "$bundle" --release "$tmp/v1.2.0.yaml" export "$tmp/rel" >/dev/null
check "release export writes checksums" "release/console/index.json" "$(cat "$tmp/rel/SHA256SUMS")"
echo key >"$tmp/cosign.pub"
export STUB_LOG=$tmp/loads COSIGN_KEY=$tmp/cosign.pub
if out=$(PATH=$stubs:$PATH STUB_DIGEST=$d1 "$bundle" import "$tmp/rel" harbor.test 2>&1); then
  echo "FAIL import of a release whose signed digest differs succeeded" >&2
  fails=$((fails + 1))
else
  check "import refuses a digest other than the manifest's" "is not $d2 from the release manifest" "$out"
fi
if out=$(PATH=$stubs:$PATH STUB_UNSIGNED=1 "$bundle" import "$tmp/rel" harbor.test 2>&1); then
  echo "FAIL import of an unsigned release succeeded" >&2
  fails=$((fails + 1))
else
  check "import refuses an unsigned image" "ingest: no valid signature" "$out"
fi
if out=$(PATH=$stubs:$PATH COSIGN_KEY=$tmp/none "$bundle" import "$tmp/rel" harbor.test 2>&1); then
  echo "FAIL import without the public key succeeded" >&2
  fails=$((fails + 1))
else
  check "import needs the public key" "no cosign public key" "$out"
fi
if [[ -e $STUB_LOG ]]; then
  echo "FAIL pushed before every check passed: $(cat "$STUB_LOG")" >&2
  fails=$((fails + 1))
else
  echo "ok   nothing pushed before every check passed"
fi
out=$(PATH=$stubs:$PATH "$bundle" import "$tmp/rel" harbor.test)
check "a signed release imports" "release 1.2.0 imported into harbor.test/kaldera" "$out"
check "every image is loaded" "load --dir $tmp/rel/release/ingest harbor.test/kaldera/ingest:1.2.0" "$(cat "$STUB_LOG")"
out=$(PATH=$stubs:$PATH "$bundle" --dry-run import "$tmp/rel" harbor.test)
check "release import verifies with the key" "cosign verify --key $tmp/cosign.pub --insecure-ignore-tlog=true --local-image $tmp/rel/release/ingest" "$out"
check "release import loads into the platform project" "cosign load --dir $tmp/rel/release/console harbor.test/kaldera/console:1.2.0" "$out"

# A delta: v1.2.1 rebuilt only the console and carried ingest from 1.2.0.
d3=sha256:$(printf 'c%.0s' {1..64})
sed -e '/^version:/s/1\.2\.0/1.2.1/' -e "s/\"1.2.0\", carried: false }/\"1.2.0\", carried: true }/" -e "/name: console/s/$d2/$d3/" \
  -e '/name: console/s/built_in: "1.2.0", carried: true/built_in: "1.2.1", carried: false/' "$tmp/v1.2.0.yaml" >"$tmp/v1.2.1.yaml"
check "the patch release carries ingest" 'name: ingest, digest: "'"$d1"'"' "$(cat "$tmp/v1.2.1.yaml")"
out=$("$bundle" --dry-run --release "$tmp/v1.2.1.yaml" --since "$tmp/v1.2.0.yaml" export "$tmp/d" 2>&1)
check "a delta saves the changed image" "cosign save --dir $tmp/d/release/console ghcr.io/example/kaldera/console@$d3" "$out"
check "a delta carries both manifests" "cp $tmp/v1.2.0.yaml $tmp/d/since.yaml" "$out"
check "a delta says what it holds" "delta from 1.2.0: 1 of 2 images" "$out"
if grep -q "release/ingest" <<<"$out"; then
  echo "FAIL a delta packs an image both releases share" >&2
  fails=$((fails + 1))
else
  echo "ok   a delta leaves out the carried image"
fi
PATH=$stubs:$PATH "$bundle" --release "$tmp/v1.2.1.yaml" --since "$tmp/v1.2.0.yaml" export "$tmp/delta" >/dev/null 2>&1
full=$(cd "$tmp/rel" && find release -type f | wc -l | tr -d ' ')
part=$(cd "$tmp/delta" && find release -type f | wc -l | tr -d ' ')
if [[ $part -lt $full && -f $tmp/delta/since.yaml ]]; then
  echo "ok   the delta is smaller than the full bundle ($part of $full images)"
else
  echo "FAIL delta $part images, full $full" >&2
  fails=$((fails + 1))
fi
rm -f "$STUB_LOG"
if out=$(PATH=$stubs:$PATH STUB_HARBOR=$tmp/none "$bundle" import "$tmp/delta" harbor.test 2>&1); then
  echo "FAIL a delta imported into a Harbor without the carried images" >&2
  fails=$((fails + 1))
else
  check "a delta refuses when Harbor lacks a carried image" "ingest@$d1 (from 1.2.0)" "$out"
fi
if [[ -e $STUB_LOG ]]; then
  echo "FAIL a refused delta pushed" >&2
  fails=$((fails + 1))
else
  echo "ok   a refused delta pushes nothing"
fi
echo "harbor.test/kaldera/ingest@$d1" >"$tmp/harbor"
out=$(PATH=$stubs:$PATH STUB_HARBOR=$tmp/harbor "$bundle" import "$tmp/delta" harbor.test)
check "a delta imports onto the release it extends" "release 1.2.1 imported into harbor.test/kaldera" "$out"
check "a delta loads only the changed image" "load --dir $tmp/delta/release/console harbor.test/kaldera/console:1.2.1" "$(cat "$STUB_LOG")"
if grep -q ingest "$STUB_LOG"; then
  echo "FAIL a delta loaded a carried image" >&2
  fails=$((fails + 1))
else
  echo "ok   a delta loads nothing carried"
fi
out=$(PATH=$stubs:$PATH "$bundle" --dry-run import "$tmp/delta" harbor.test)
check "a delta verifies the carried image in Harbor" "cosign verify --key $tmp/cosign.pub --insecure-ignore-tlog=true harbor.test/kaldera/ingest@$d1" "$out"

if [[ $fails -ne 0 ]]; then
  echo "bundle.sh: $fails failed" >&2
  exit 1
fi
echo "bundle.sh: all tests passed"
