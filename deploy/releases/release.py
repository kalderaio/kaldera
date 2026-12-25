#!/usr/bin/env python3
"""One platform version for the whole repository: the images it is made of, how each is built, the release manifest
and the kustomize component that pins a site to it.

  release.py version                      the version of HEAD: X.Y.Z on a vX.Y.Z tag, else 0.0.0-<branch>.<sha>
  release.py images                       every platform image and its build recipe
  release.py inputs [--previous M]        every image's inputs hash, and whether a release would carry or build it
  release.py build [--push] [--only a,b]  build every image (buildx); with --push, push and write the manifest
  release.py plan VERSION                 write a manifest without digests (a release not yet built)
  release.py component MANIFEST           (re)write the component a manifest pins
  release.py sign MANIFEST | --check      sign the images the release built (carried ones keep their signatures)
  release.py health-policies              (re)write the network policies that let health read each /version
  release.py assistant-policies           (re)write the network policies to the services the assistant's tools call
  release.py check                        overlays, manifests, components and those policies agree with deploy/k8s

The images are the kaldera/<name> references in deploy/k8s (container images and env values such as the notebook
image), never a list kept by hand. Each is built from deploy/images/<name>.Dockerfile, or go.Dockerfile for
platform/cmd/<name>, or python-app.Dockerfile for a service its .dockerignore lets in.

Images carry their source, not the release: each embeds its commit and the hash of its build inputs (the files that
go into it and its build arguments). A release carries forward, by digest, every image whose inputs hash equals the
previous release's, and builds only the rest. The release reaches the pods through KALDERA_RELEASE, which the
component sets on every platform workload.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml

ROOT = Path(__file__).resolve().parents[2]
RELEASES = Path("deploy/releases")
IMAGES = Path("deploy/images")
K8S = Path("deploy/k8s")
OVERLAYS = ("deploy/k8s/overlays/office", "deploy/k8s/overlays/national")
HARBOR = "harbor.local/kaldera/"
REF = re.compile(r"^kaldera/([a-z0-9][a-z0-9-]*)$")
SEMVER = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
MULTI = {"go", "python-app"}
# Copied into every image at /usr/share/licenses/kaldera/.
LICENCES = ("LICENSE", "THIRD_PARTY.md")
INPUTS = re.compile(r"^sha256:[0-9a-f]{64}$")
SOURCE_DATE_EPOCH = "315532800"
WORKLOADS = {"Deployment", "StatefulSet", "DaemonSet", "Job", "CronJob"}

# Build arguments for building outside the observatory, from the public registries and package indexes. Inside, the
# Dockerfiles' defaults point at the Harbor and package mirrors.
PUBLIC = {
    "REGISTRY": "docker.io",
    "DISTROLESS": "gcr.io/distroless",
    "HUB_BASE": "quay.io/jupyterhub/jupyterhub:5.4",
    "GOPROXY": "https://proxy.golang.org,direct",
    "PIP_INDEX_URL": "https://pypi.org/simple",
    "TORCH_INDEX_URL": "https://download.pytorch.org/whl/cpu",
    "NPM_REGISTRY": "https://registry.npmjs.org/",
    "SEISBENCH_REMOTE": "",
}


class ReleaseError(Exception):
    pass


def git(*args: str, cwd: Path = ROOT) -> str:
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


def platform_version(cwd: Path = ROOT) -> str:
    """X.Y.Z when HEAD carries the tag vX.Y.Z; otherwise 0.0.0-<branch>.<short sha> (main gives 0.0.0-main.<sha>),
    with .dirty when the working tree has changes."""
    dirty = ".dirty" if git("status", "--porcelain", "--untracked-files=no", cwd=cwd) else ""
    tags = git("tag", "--points-at", "HEAD", "--list", "v*", cwd=cwd).split()
    released = sorted((t[1:] for t in tags if SEMVER.match(t[1:])), key=lambda v: tuple(map(int, v.split("."))))
    if released and not dirty:
        return released[-1]
    branch = os.environ.get("GITHUB_REF_NAME") if os.environ.get("GITHUB_REF_TYPE") == "branch" else None
    branch = branch or git("branch", "--show-current", cwd=cwd) or "main"
    slug = re.sub(r"[^a-z0-9]+", "-", branch.lower()).strip("-") or "main"
    return f"0.0.0-{slug}.{git('rev-parse', '--short=7', 'HEAD', cwd=cwd)}{dirty}"


@dataclass
class EnvRef:
    """An env value naming a platform image, which the images transformer does not reach."""

    kind: str
    name: str
    container: int
    index: int
    env: str
    template: str = "/spec/template"


@dataclass
class Image:
    name: str
    dockerfile: str
    args: dict[str, str] = field(default_factory=dict)


_LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)
_parsed: dict[tuple[Path, int, int], list[Any]] = {}


def _yaml_docs(p: Path) -> list[Any]:
    st = p.stat()
    key = (p, st.st_mtime_ns, st.st_size)
    if key not in _parsed:
        _parsed[key] = list(yaml.load_all(p.read_text(), Loader=_LOADER))
    return _parsed[key]


def _walk(doc: Any, images: set[str]) -> None:
    """Collects kaldera/<name> under image keys anywhere in a resource."""
    if isinstance(doc, dict):
        for k, v in doc.items():
            if k == "image" and isinstance(v, str) and (m := REF.match(v)):
                images.add(m.group(1))
            else:
                _walk(v, images)
    elif isinstance(doc, list):
        for v in doc:
            _walk(v, images)


def _env_refs(doc: dict[str, Any], refs: dict[str, list[EnvRef]]) -> None:
    spec = doc.get("spec") or {}
    job = "jobTemplate" in spec
    tpl = (spec["jobTemplate"].get("spec") or {} if job else spec).get("template") or {}
    for ci, c in enumerate((tpl.get("spec") or {}).get("containers") or []):
        for ei, e in enumerate(c.get("env") or []):
            if isinstance(e.get("value"), str) and (m := REF.match(e["value"])):
                ref = EnvRef(doc["kind"], doc["metadata"]["name"], ci, ei, e["name"])
                if job:
                    ref.template = "/spec/jobTemplate/spec/template"
                refs.setdefault(m.group(1), []).append(ref)


def references(root: Path = ROOT) -> tuple[set[str], dict[str, list[EnvRef]]]:
    """Every platform image deploy/k8s refers to, and the env values among those references."""
    images: set[str] = set()
    refs: dict[str, list[EnvRef]] = {}
    for p in sorted((root / K8S).rglob("*.yaml")):
        if p.name == "kustomization.yaml":
            continue
        for doc in _yaml_docs(p):
            if not isinstance(doc, dict) or "kind" not in doc:
                continue
            _walk(doc, images)
            _env_refs(doc, refs)
    images.update(refs)
    return images, refs


def _dockerignore_apps(root: Path) -> set[str]:
    p = root / IMAGES / "python-app.Dockerfile.dockerignore"
    return {m.group(1) for m in re.finditer(r"^!services/([a-z0-9-]+)/app\.py$", p.read_text(), re.M)}


def recipe(name: str, root: Path = ROOT) -> Image:
    own = IMAGES / f"{name}.Dockerfile"
    if name not in MULTI and (root / own).is_file():
        return Image(name, str(own))
    if (root / "platform/cmd" / name / "main.go").is_file():
        return Image(name, str(IMAGES / "go.Dockerfile"), {"MODULE": "platform", "CMD": name})
    if name in _dockerignore_apps(root) and (root / "services" / name / "app.py").is_file():
        return Image(name, str(IMAGES / "python-app.Dockerfile"), {"APP": name})
    raise ReleaseError(
        f"no build recipe for kaldera/{name}: add deploy/images/{name}.Dockerfile, platform/cmd/{name}, "
        f"or services/{name} to python-app.Dockerfile.dockerignore"
    )


def images(root: Path = ROOT) -> list[Image]:
    names, _ = references(root)
    return [recipe(n, root) for n in sorted(names)]


def unreferenced(root: Path = ROOT) -> list[str]:
    """Services the repository builds that no deployment uses: a Dockerfile of its own, a Go command that serves
    (internal/server), or a Python service package."""
    names, _ = references(root)
    found = []
    for p in sorted((root / IMAGES).glob("*.Dockerfile")):
        n = p.name.removesuffix(".Dockerfile")
        if n not in MULTI and n not in names:
            found.append(f"{p.relative_to(root)} builds kaldera/{n}, which deploy/k8s does not use")
    for d in sorted((root / "platform/cmd").iterdir()):
        src = "".join(f.read_text() for f in d.glob("*.go") if not f.name.endswith("_test.go"))
        if re.search(r"\bserver\.Run(With)?\(", src) and d.name not in names:
            found.append(f"platform/cmd/{d.name} serves but deploy/k8s does not deploy kaldera/{d.name}")
    for d in sorted((root / "services").iterdir()):
        if (d / "app.py").is_file() and (d / d.name / "__init__.py").is_file() and d.name not in names:
            found.append(f"services/{d.name} is a platform service but deploy/k8s does not deploy kaldera/{d.name}")
    return found


def dockerfile_args(path: Path) -> set[str]:
    return set(re.findall(r"^ARG\s+([A-Z_][A-Z0-9_]*)", path.read_text(), re.M))


class Tree:
    """The repository's files as a build sees them (tracked, or untracked and not ignored by git), each by content
    hash and mode. overrides replaces or adds file contents, for tests."""

    def __init__(self, root: Path = ROOT, overrides: dict[str, bytes] | None = None) -> None:
        self.root = root
        self.overrides = overrides or {}
        self._files: list[str] | None = None
        self._digests: dict[str, str] = {}
        self._go: dict[str, dict[str, tuple[list[str], list[str]]]] = {}
        self._held: dict[tuple[str, str], bool] = {}

    def derive(self, overrides: dict[str, bytes]) -> Tree:
        """This tree with some file contents replaced or added, reusing what it has read."""
        t = Tree(self.root, {**self.overrides, **overrides})
        t._files = sorted(set(self.files) | set(overrides))
        t._digests = {k: v for k, v in self._digests.items() if k not in overrides}
        t._go, t._held = self._go, self._held
        return t

    def context(self, ignore: str) -> list[str]:
        """The files a build context filtered by this .dockerignore holds."""
        rules = dockerignore(self.root / ignore)
        out = []
        for f in self.files:
            if (ignore, f) not in self._held:
                self._held[(ignore, f)] = in_context(f, rules)
            if self._held[(ignore, f)]:
                out.append(f)
        return out

    @property
    def files(self) -> list[str]:
        if self._files is None:
            try:
                out = subprocess.run(
                    ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
                    cwd=self.root,
                    check=True,
                    capture_output=True,
                ).stdout.decode()
                names = {n for n in out.split("\0") if n}
            except subprocess.CalledProcessError:
                names = {str(p.relative_to(self.root)) for p in self.root.rglob("*") if p.is_file()}
            names = {n for n in names if (self.root / n).is_file() or (self.root / n).is_symlink()}
            self._files = sorted(names | set(self.overrides))
        return self._files

    def digest(self, rel: str) -> str:
        """The file's mode and content hash; empty when it went away since the listing."""
        if rel not in self._digests:
            if rel in self.overrides:
                data, mode = self.overrides[rel], "644"
            else:
                p = self.root / rel
                try:
                    data = os.readlink(p).encode() if p.is_symlink() else p.read_bytes()
                except FileNotFoundError:
                    self._digests[rel] = ""
                    return ""
                mode = "755" if os.access(p, os.X_OK) else "644"
            self._digests[rel] = f"{mode} {hashlib.sha256(data).hexdigest()}"
        return self._digests[rel]

    def go(self, module: str) -> dict[str, tuple[list[str], list[str]]]:
        """Per command of a Go module: the source files of every workspace package it compiles in (with their go.mod
        and go.work), and the other modules it compiles in as path@version, as `go list -deps` sees a linux build."""
        if module in self._go:
            return self._go[module]
        env = {**os.environ, "GOOS": "linux", "GOARCH": "amd64", "CGO_ENABLED": "0", "GOFLAGS": "-mod=readonly"}
        fields = "ImportPath,Name,Dir,Standard,Module,GoFiles,IgnoredGoFiles,EmbedFiles,SFiles,Deps"
        out = subprocess.run(
            ["go", "list", "-deps", f"-json={fields}", "./cmd/..."],
            cwd=self.root / module,
            env=env,
            check=True,
            capture_output=True,
            text=True,
        ).stdout
        pkgs: dict[str, dict[str, Any]] = {}
        dec, i = json.JSONDecoder(), 0
        while i < len(out):
            if out[i].isspace():
                i += 1
                continue
            p, i = dec.raw_decode(out, i)
            pkgs[p["ImportPath"]] = p
        root = self.root.resolve()
        cmds = root / module / "cmd"
        res: dict[str, tuple[list[str], list[str]]] = {}
        for p in pkgs.values():
            d = Path(p["Dir"]).resolve()
            if p.get("Name") != "main" or d.parent != cmds:
                continue
            files, mods = {"go.work"}, set()
            for ip in [p["ImportPath"], *p.get("Deps", [])]:
                q = pkgs.get(ip)
                if not q or q.get("Standard"):
                    continue
                m = q.get("Module") or {}
                m = m.get("Replace") or m
                qd = Path(q["Dir"]).resolve()
                if m.get("Version") or not qd.is_relative_to(root):
                    mods.add(f"{m.get('Path')}@{m.get('Version')}")
                    continue
                rel = qd.relative_to(root)
                for k in ("GoFiles", "IgnoredGoFiles", "EmbedFiles", "SFiles"):
                    files.update(str(rel / f) for f in q.get(k) or [])
                if m.get("GoMod"):
                    files.add(str(Path(m["GoMod"]).resolve().relative_to(root)))
            res[d.name] = (sorted(files), sorted(mods))
        self._go[module] = res
        return res


def _ignore_pattern(pattern: str) -> re.Pattern[str]:
    out, i = "", 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out, i = out + "(?:.*/)?", i + 3
        elif pattern.startswith("**", i):
            out, i = out + ".*", i + 2
        elif pattern[i] == "*":
            out, i = out + "[^/]*", i + 1
        elif pattern[i] == "?":
            out, i = out + "[^/]", i + 1
        else:
            out, i = out + re.escape(pattern[i]), i + 1
    return re.compile(out)


def dockerignore(path: Path) -> list[tuple[bool, re.Pattern[str]]]:
    """A .dockerignore as (re-include, pattern) rules, in order."""
    rules = []
    for line in path.read_text().splitlines() if path.is_file() else []:
        line = line.strip()
        if line and not line.startswith("#"):
            keep = line.startswith("!")
            rules.append((keep, _ignore_pattern(os.path.normpath(line.lstrip("!").strip()).lstrip("/"))))
    return rules


def in_context(rel: str, rules: list[tuple[bool, re.Pattern[str]]]) -> bool:
    """Whether the build context holds a file: the last rule matching it or one of its directories decides."""
    parts = rel.split("/")
    candidates = ["/".join(parts[:i]) for i in range(1, len(parts) + 1)]
    keep = True
    for again, rx in rules:
        if any(rx.fullmatch(c) for c in candidates):
            keep = again
    return keep


def input_files(img: Image, tree: Tree) -> tuple[list[str], list[str]]:
    """The files that go into an image and the Go modules compiled into it: its Dockerfile and .dockerignore, then a Go
    command's packages, or the build context the .dockerignore lets in (for python-app, the one application's)."""
    ignore = f"{img.dockerfile}.dockerignore"
    files = {img.dockerfile} | ({ignore, *LICENCES} & set(tree.files))
    if "CMD" in img.args:
        go = tree.go(img.args["MODULE"])
        if img.args["CMD"] not in go:
            raise ReleaseError(f"go list found no command {img.args['CMD']} in {img.args['MODULE']}")
        src, mods = go[img.args["CMD"]]
        return sorted(files | set(src)), mods
    app = img.args.get("APP")
    for f in tree.context(ignore):
        if not (app and f.startswith("services/") and not f.startswith(f"services/{app}/")):
            files.add(f)
    return sorted(files), []


def build_args(img: Image, upstream: str, platforms: str, root: Path = ROOT) -> dict[str, str]:
    """The build arguments that shape an image: all but COMMIT and INPUTS, which only label it."""
    declared = dockerfile_args(root / img.dockerfile)
    args = dict(img.args)
    if upstream == "public":
        args.update({k: v for k, v in PUBLIC.items() if k in declared})
    args["SOURCE_DATE_EPOCH"] = SOURCE_DATE_EPOCH
    return {**args, "platforms": platforms}


def inputs_hash(img: Image, tree: Tree, args: dict[str, str]) -> str:
    files, mods = input_files(img, tree)
    h = hashlib.sha256()
    for f in files:
        if d := tree.digest(f):
            h.update(f"file {f} {d}\n".encode())
    for m in mods:
        h.update(f"module {m}\n".encode())
    for k, v in sorted(args.items()):
        h.update(f"arg {k}={v}\n".encode())
    return "sha256:" + h.hexdigest()


def build_command(
    img: Image,
    *,
    tag: str,
    commit: str,
    inputs: str,
    args: dict[str, str],
    registry: str,
    push: bool,
    cache: str,
    metadata: Path,
) -> list[str]:
    args = dict(args)
    platforms = args.pop("platforms")
    args.update({"COMMIT": commit, "INPUTS": inputs})
    cmd = ["docker", "buildx", "build", "-f", img.dockerfile, "--platform", platforms]
    for k, v in args.items():
        cmd += ["--build-arg", f"{k}={v}"]
    for k, v in {
        "org.opencontainers.image.title": img.name,
        "org.opencontainers.image.revision": commit,
        "org.openkaldera.inputs": inputs,
    }.items():
        cmd += ["--label", f"{k}={v}"]
    if cache == "gha":
        cmd += ["--cache-from", f"type=gha,scope={img.name}", "--cache-to", f"type=gha,scope={img.name},mode=max"]
    elif cache == "registry":
        ref = f"{registry}/buildcache:{img.name}"
        cmd += ["--cache-from", f"type=registry,ref={ref}", "--cache-to", f"type=registry,ref={ref},mode=max"]
    cmd += ["--tag", f"{registry}/{img.name}:{tag}", "--metadata-file", str(metadata)]
    if push:
        cmd += ["--output", "type=registry,rewrite-timestamp=true", "--sbom=true", "--provenance=mode=max"]
    else:
        cmd += ["--output", "type=docker,rewrite-timestamp=true"]
    return [*cmd, "."]


def write_manifest(path: Path, version: str, commit: str, source: str, entries: dict[str, dict[str, Any]]) -> None:
    """entries: per image, its digest, inputs hash, built_in (the release that built it) and carried."""
    lines = [
        f"# Platform release {version}: every image by digest, in {source}; built_in is the release that built it."
        if source
        else f"# Platform release {version}, planned: not built yet, so no digests.",
        f"# Harbor holds them at {HARBOR}<name>:<built_in>; the component in v{version}/ pins a site to them.",
        f"version: {json.dumps(version)}",
        f"commit: {json.dumps(commit)}",
        f"source: {json.dumps(source)}",
        "images:",
    ]
    for n, e in sorted(entries.items()):
        lines.append(
            f'  - {{ name: {n}, digest: "{e.get("digest", "")}", inputs: "{e.get("inputs", "")}", '
            f'built_in: "{e.get("built_in") or version}", carried: {"true" if e.get("carried") else "false"} }}'
        )
    path.write_text("\n".join(lines) + "\n")


def parse_manifest(text: str, where: str) -> dict[str, Any]:
    m = yaml.safe_load(text)
    if not isinstance(m, dict) or not isinstance(m.get("images"), list):
        raise ReleaseError(f"{where}: not a release manifest")
    for i in m["images"]:
        d, h = i.get("digest") or "", i.get("inputs") or ""
        if d and not re.fullmatch(r"sha256:[0-9a-f]{64}", d):
            raise ReleaseError(f"{where}: {i.get('name')}: bad digest {d!r}")
        if h and not INPUTS.match(h):
            raise ReleaseError(f"{where}: {i.get('name')}: bad inputs hash {h!r}")
        if not i.get("built_in") or not isinstance(i.get("carried"), bool):
            raise ReleaseError(f"{where}: {i.get('name')}: needs built_in and carried")
    return m


def load_manifest(path: Path) -> dict[str, Any]:
    return parse_manifest(path.read_text(), str(path))


def built(m: dict[str, Any]) -> bool:
    return bool(m.get("source")) and all(i.get("digest") and i.get("inputs") for i in m["images"])


PUBLIC_KEY = RELEASES / "cosign.pub"


def signing_key(env: dict[str, str]) -> str:
    """COSIGN_KEY (a key file or a cosign key reference), else the key in COSIGN_PRIVATE_KEY."""
    if env.get("COSIGN_KEY"):
        return env["COSIGN_KEY"]
    if env.get("COSIGN_PRIVATE_KEY"):
        return "env://COSIGN_PRIVATE_KEY"
    raise ReleaseError("no signing key: set COSIGN_KEY to the release key file, or COSIGN_PRIVATE_KEY to its contents")


def sign_preflight(env: dict[str, str], root: Path = ROOT) -> str:
    """Fails before a long build when signing could not happen afterwards."""
    if not shutil.which("cosign"):
        raise ReleaseError("cosign is not installed")
    if not (root / PUBLIC_KEY).is_file():
        raise ReleaseError(f"{PUBLIC_KEY} is missing: generate the release key pair and commit the public key")
    key = signing_key(env)
    if "://" not in key and not Path(key).is_file():
        raise ReleaseError(f"COSIGN_KEY {key} is not a file")
    return key


def sign_commands(m: dict[str, Any], key: str, public_key: Path) -> list[list[str]]:
    """Sign and verify every image the release built, by digest. No transparency log: an air-gapped site verifies with
    the public key alone."""
    if not built(m):
        raise ReleaseError(f"release {m.get('version')} is not built: nothing to sign")
    out: list[list[str]] = []
    for i in m["images"]:
        if i["carried"]:
            continue
        ref = f"{m['source']}/{i['name']}@{i['digest']}"
        out.append(
            ["cosign", "sign", "--yes", "--key", key, "--use-signing-config=false", "--tlog-upload=false",
             "--new-bundle-format=false", ref]
        )
        out.append(["cosign", "verify", "--key", str(public_key), "--insecure-ignore-tlog=true", ref])
    return out


def _semver(v: str) -> tuple[int, ...] | None:
    return tuple(map(int, v.split("."))) if SEMVER.match(v) else None


def previous_manifest(version: str, *, ref: str = "", root: Path = ROOT) -> dict[str, Any] | None:
    """The newest built release before version (any, when version is not X.Y.Z) in deploy/releases: of the working
    tree, or of a git ref (a tag on a release branch carries forward from main's manifests)."""
    names = (
        git("ls-tree", "--name-only", f"{ref}:{RELEASES}", cwd=root).split()
        if ref
        else [p.name for p in (root / RELEASES).glob("v*.yaml")]
    )

    def read(n: str) -> str:
        return git("show", f"{ref}:{RELEASES}/{n}", cwd=root) if ref else (root / RELEASES / n).read_text()

    cur = _semver(version)
    best: tuple[tuple[int, ...], dict[str, Any]] | None = None
    for n in names:
        v = _semver(n.removeprefix("v").removesuffix(".yaml"))
        if not n.endswith(".yaml") or v is None or (cur is not None and v >= cur):
            continue
        m = parse_manifest(read(n), n)
        if built(m) and (best is None or v > best[0]):
            best = (v, m)
    return best[1] if best else None


def carry(
    previous: dict[str, Any] | None, registry: str, hashes: dict[str, str], rebuild: set[str]
) -> dict[str, dict[str, Any]]:
    """The images a release takes from the previous one, by digest: same inputs hash, same registry, not in rebuild
    ("all" rebuilds every image)."""
    if not previous or previous.get("source") != registry or "all" in rebuild:
        return {}
    out = {}
    for i in previous["images"]:
        n = i["name"]
        if n in hashes and n not in rebuild and i.get("digest") and i.get("inputs") == hashes[n]:
            out[n] = {"digest": i["digest"], "inputs": hashes[n], "built_in": i["built_in"], "carried": True}
    return out


def workloads(root: Path = ROOT) -> list[tuple[dict[str, Any], str, list[tuple[int, str, bool]]]]:
    """Every workload in deploy/k8s running a platform image: the resource, the path to its pod spec, and the index and
    name of each container that runs one, with whether it has an env list."""
    out = []
    for p in sorted((root / K8S).rglob("*.yaml")):
        if p.name == "kustomization.yaml":
            continue
        for doc in _yaml_docs(p):
            if not isinstance(doc, dict) or doc.get("kind") not in WORKLOADS:
                continue
            spec = doc.get("spec") or {}
            path = ["spec", "jobTemplate", "spec", "template", "spec"] if "jobTemplate" in spec else ["spec", "template", "spec"]
            pod: Any = doc
            for k in path:
                pod = (pod or {}).get(k) or {}
            found = [
                (n, c["name"], "env" in c)
                for n, c in enumerate(pod.get("containers") or [])
                if REF.match(str(c.get("image", "")))
            ]
            if found:
                out.append((doc, "/" + "/".join(path), found))
    return out


def component(
    manifest: dict[str, Any],
    refs: dict[str, list[EnvRef]],
    loads: list[tuple[dict[str, Any], str, list[tuple[int, str, bool]]]],
) -> str:
    """The kustomize component that points every platform image at Harbor, by digest once the release is built, and
    sets KALDERA_RELEASE on every container that runs one."""
    v = manifest["version"]
    out = [
        f"# Generated by deploy/releases/release.py from v{v}.yaml. Do not edit.",
        "apiVersion: kustomize.config.k8s.io/v1alpha1",
        "kind: Component",
        "images:",
    ]
    pinned = {}
    for i in manifest["images"]:
        n, tag, d = i["name"], i["built_in"], i.get("digest") or ""
        out.append(
            f'  - {{ name: kaldera/{n}, newName: {HARBOR}{n}, newTag: "{tag}"'
            + (f', digest: "{d}" }}' if d else " }")
        )
        pinned[n] = f"{HARBOR}{n}:{tag}" + (f"@{d}" if d else "")
    patches: list[str] = []
    for n, r in [(name, r) for name in sorted(refs) for r in refs[name] if name in pinned]:
        path = f"{r.template}/spec/containers/{r.container}/env/{r.index}"
        patches += [
            f"  - target: {{ kind: {r.kind}, name: {r.name} }}",
            "    patch: |-",
            f"      - {{ op: test, path: {path}/name, value: {r.env} }}",
            f'      - {{ op: replace, path: {path}/value, value: "{pinned[n]}" }}',
        ]
    env = f'{{ name: KALDERA_RELEASE, value: "{v}" }}'
    for doc, path, found in sorted(loads, key=lambda w: (w[0]["kind"], w[0]["metadata"]["name"])):
        patches += [f"  - target: {{ kind: {doc['kind']}, name: {doc['metadata']['name']} }}", "    patch: |-"]
        for n, name, has_env in found:
            c = f"{path}/containers/{n}"
            patches.append(f"      - {{ op: test, path: {c}/name, value: {name} }}")
            patches.append(
                f"      - {{ op: add, path: {c}/env/-, value: {env} }}"
                if has_env
                else f"      - {{ op: add, path: {c}/env, value: [{env}] }}"
            )
    if patches:
        out += ["patches:", *patches]
    return "\n".join(out) + "\n"


def write_component(manifest_path: Path, root: Path = ROOT) -> Path:
    m = load_manifest(manifest_path)
    _, refs = references(root)
    out = manifest_path.with_suffix("") / "kustomization.yaml"
    out.parent.mkdir(exist_ok=True)
    out.write_text(component(m, refs, workloads(root)))
    return out


def pinned_release(overlay: Path, root: Path = ROOT) -> str:
    """The release an overlay's components name; exactly one."""
    k = yaml.safe_load((overlay / "kustomization.yaml").read_text())
    releases = (root / RELEASES).resolve()
    rels = [
        (overlay / c).resolve().name for c in k.get("components") or [] if (overlay / c).resolve().parent == releases
    ]
    if len(rels) != 1:
        raise ReleaseError(f"{overlay.relative_to(root)}: names {len(rels)} releases in components, not exactly one")
    for i in k.get("images") or []:
        if str(i.get("name", "")).startswith("kaldera/"):
            raise ReleaseError(
                f"{overlay.relative_to(root)}: images: sets {i['name']}; the release pins platform images"
            )
    return rels[0]


HEALTH_WORKLOAD = K8S / "base/health/workload.yaml"
HEALTH_POLICIES = K8S / "base/network-policies/health-versions.yaml"


def _base_docs(root: Path) -> list[dict[str, Any]]:
    return [
        d
        for p in sorted((root / K8S / "base").rglob("*.yaml"))
        for d in _yaml_docs(p)
        if isinstance(d, dict) and "kind" in d
    ]


def _workload_env(root: Path, workload: Path) -> dict[str, str]:
    dep = next(d for d in yaml.safe_load_all((root / workload).read_text()) if d and d.get("kind") == "Deployment")
    return {e["name"]: e.get("value", "") for e in dep["spec"]["template"]["spec"]["containers"][0]["env"]}


def _pod_ports(root: Path, var: str, pairs: list[str]) -> dict[str, int]:
    """For each name=http://<service>[:port] of var, the pod port behind that Service, by the pods'
    app.kubernetes.io/name."""
    docs = _base_docs(root)
    out: dict[str, int] = {}
    for pair in pairs:
        name, url = pair.split("=", 1)
        m = re.match(r"^http://([a-z0-9-]+)(?::(\d+))?$", url)
        if not m:
            raise ReleaseError(f"{var}: {pair} is not http://<service>[:port]")
        svc = next((d for d in docs if d["kind"] == "Service" and d["metadata"]["name"] == m[1]), None)
        if svc is None:
            raise ReleaseError(f"{var}: no Service {m[1]} in {K8S}/base")
        port = int(m[2] or 80)
        sp = next((p for p in svc["spec"]["ports"] if p["port"] == port), None)
        if sp is None:
            raise ReleaseError(f"Service {m[1]} has no port {port}")
        selector = svc["spec"]["selector"]
        pod = next(
            (
                d
                for d in docs
                if d["kind"] in ("Deployment", "StatefulSet")
                and selector.items() <= d["spec"]["template"]["metadata"].get("labels", {}).items()
            ),
            None,
        )
        if pod is None or "app.kubernetes.io/name" not in selector:
            raise ReleaseError(f"Service {m[1]}: no workload in {K8S}/base matches its selector")
        target = sp.get("targetPort", port)
        if isinstance(target, str):
            ports = [p for c in pod["spec"]["template"]["spec"]["containers"] for p in c.get("ports", [])]
            found = next((p["containerPort"] for p in ports if p.get("name") == target), None)
            if found is None:
                raise ReleaseError(f"Service {m[1]}: {pod['metadata']['name']} has no port named {target}")
            target = found
        out[selector["app.kubernetes.io/name"]] = int(target)
    return out


def version_ports(root: Path = ROOT) -> dict[str, int]:
    """The pod port each service in HEALTH_VERSION_SERVICES serves /version on, by its app.kubernetes.io/name: the
    container port behind the Service the health service calls."""
    env = _workload_env(root, HEALTH_WORKLOAD)
    return _pod_ports(root, "HEALTH_VERSION_SERVICES", env["HEALTH_VERSION_SERVICES"].split(","))


def _by_port(ports: dict[str, int]) -> dict[int, list[str]]:
    by_port: dict[int, list[str]] = {}
    for name, port in sorted(ports.items()):
        by_port.setdefault(port, []).append(name)
    return by_port


def health_policies(root: Path = ROOT) -> str:
    """Network policies letting health reach each service in HEALTH_VERSION_SERVICES on its /version port only."""
    by_port = _by_port(version_ports(root))
    egress = [
        {
            "to": [{"podSelector": {"matchExpressions": [{"key": "app.kubernetes.io/name", "operator": "In", "values": names}]}}],
            "ports": [{"protocol": "TCP", "port": port}],
        }
        for port, names in sorted(by_port.items())
    ]
    health = {"matchLabels": {"app.kubernetes.io/name": "health"}}
    docs: list[dict[str, Any]] = [
        {
            "apiVersion": "networking.k8s.io/v1",
            "kind": "NetworkPolicy",
            "metadata": {"name": "egress-health-versions"},
            "spec": {"podSelector": health, "policyTypes": ["Egress"], "egress": egress},
        }
    ]
    for port, names in sorted(by_port.items()):
        docs.append(
            {
                "apiVersion": "networking.k8s.io/v1",
                "kind": "NetworkPolicy",
                "metadata": {"name": f"ingress-versions-from-health-{port}"},
                "spec": {
                    "podSelector": {"matchExpressions": [{"key": "app.kubernetes.io/name", "operator": "In", "values": names}]},
                    "policyTypes": ["Ingress"],
                    "ingress": [{"from": [{"podSelector": health}], "ports": [{"protocol": "TCP", "port": port}]}],
                },
            }
        )
    head = (
        "# Generated by deploy/releases/release.py health-policies from HEALTH_VERSION_SERVICES in base/health: health\n"
        "# reads each service's /version on that service's HTTP port only. Do not edit.\n"
    )
    return head + yaml.safe_dump_all(docs, sort_keys=False, explicit_start=True, width=200)


ASSISTANT_WORKLOAD = K8S / "base/assistant/workload.yaml"
ASSISTANT_CATALOGUE = Path("platform/internal/assistant/tools_gen.json")
ASSISTANT_POLICIES = K8S / "base/assistant/tool-policies.yaml"


def assistant_ports(root: Path = ROOT) -> dict[str, int]:
    """The pod port of each service the assistant's tools call: the catalogue's egress, through ASSISTANT_SERVICES."""
    egress = json.loads((root / ASSISTANT_CATALOGUE).read_text())["egress"]
    pairs = [p for p in _workload_env(root, ASSISTANT_WORKLOAD).get("ASSISTANT_SERVICES", "").split(",") if p]
    named = {p.split("=", 1)[0] for p in pairs}
    if missing := sorted(set(egress) - named):
        raise ReleaseError(f"ASSISTANT_SERVICES in {ASSISTANT_WORKLOAD} has no URL for {', '.join(missing)}, which tools call")
    if extra := sorted(named - set(egress)):
        raise ReleaseError(f"ASSISTANT_SERVICES in {ASSISTANT_WORKLOAD} names {', '.join(extra)}, which no tool calls")
    return _pod_ports(root, "ASSISTANT_SERVICES", pairs)


def assistant_policies(root: Path = ROOT) -> str:
    """Network policies letting the assistant reach each service its read tools call, on that service's HTTP port."""
    by_port = _by_port(assistant_ports(root))
    assistant = {"matchLabels": {"app.kubernetes.io/name": "assistant"}}

    def pods(names: list[str]) -> dict[str, Any]:
        return {"matchExpressions": [{"key": "app.kubernetes.io/name", "operator": "In", "values": names}]}

    docs: list[dict[str, Any]] = [
        {
            "apiVersion": "networking.k8s.io/v1",
            "kind": "NetworkPolicy",
            "metadata": {"name": "egress-assistant-tools"},
            "spec": {
                "podSelector": assistant,
                "policyTypes": ["Egress"],
                "egress": [
                    {"to": [{"podSelector": pods(names)}], "ports": [{"protocol": "TCP", "port": port}]}
                    for port, names in sorted(by_port.items())
                ],
            },
        }
    ]
    for port, names in sorted(by_port.items()):
        docs.append(
            {
                "apiVersion": "networking.k8s.io/v1",
                "kind": "NetworkPolicy",
                "metadata": {"name": f"ingress-from-assistant-{port}"},
                "spec": {
                    "podSelector": pods(names),
                    "policyTypes": ["Ingress"],
                    "ingress": [{"from": [{"podSelector": assistant}], "ports": [{"protocol": "TCP", "port": port}]}],
                },
            }
        )
    head = (
        "# Generated by deploy/releases/release.py assistant-policies from the tool catalogue's egress and ASSISTANT_SERVICES\n"
        "# in base/assistant: the assistant calls each tool's service on its HTTP port only. Do not edit.\n"
    )
    return head + yaml.safe_dump_all(docs, sort_keys=False, explicit_start=True, width=200)


def check(root: Path = ROOT, render: bool = True) -> list[str]:
    fails = list(unreferenced(root))
    if (root / HEALTH_WORKLOAD).is_file():
        try:
            if not (root / HEALTH_POLICIES).is_file() or (root / HEALTH_POLICIES).read_text() != health_policies(root):
                fails.append(f"{HEALTH_POLICIES} does not match HEALTH_VERSION_SERVICES: run release.py health-policies")
        except ReleaseError as e:
            fails.append(str(e))
    if (root / ASSISTANT_WORKLOAD).is_file():
        try:
            want = assistant_policies(root)
            if not (root / ASSISTANT_POLICIES).is_file() or (root / ASSISTANT_POLICIES).read_text() != want:
                fails.append(f"{ASSISTANT_POLICIES} does not match the tool catalogue: run release.py assistant-policies")
        except ReleaseError as e:
            fails.append(str(e))
    try:
        imgs = images(root)
    except ReleaseError as e:
        return [*fails, str(e)]
    want = {i.name for i in imgs}
    _, refs = references(root)
    loads = workloads(root)
    for overlay in OVERLAYS:
        try:
            rel = pinned_release(root / overlay, root)
        except ReleaseError as e:
            fails.append(str(e))
            continue
        mpath = root / RELEASES / f"{rel}.yaml"
        if not mpath.is_file():
            fails.append(f"{overlay}: pins {rel}, but {RELEASES}/{rel}.yaml does not exist")
            continue
        m = load_manifest(mpath)
        have = {i["name"] for i in m["images"]}
        for n in sorted(want - have):
            fails.append(
                f"{RELEASES}/{rel}.yaml: kaldera/{n} is deployed but not in the release; cut a new release "
                f"(or, before the first build, release.py plan {m['version']})"
            )
        for n in sorted(have - want):
            fails.append(f"{RELEASES}/{rel}.yaml: {n} is not an image deploy/k8s uses")
        cpath = root / RELEASES / rel / "kustomization.yaml"
        if not cpath.is_file() or cpath.read_text() != component(m, refs, loads):
            fails.append(f"{cpath.relative_to(root)} does not match {rel}.yaml: run release.py component {mpath}")
        if render:
            fails += _check_rendered(root, overlay, m)
    return fails


def _check_rendered(root: Path, overlay: str, m: dict[str, Any]) -> list[str]:
    out = subprocess.run(
        ["kubectl", "kustomize", str(root / overlay)], check=True, capture_output=True, text=True
    ).stdout
    want = {f"{HARBOR}{i['name']}:{i['built_in']}" + (f"@{i['digest']}" if i.get("digest") else "") for i in m["images"]}
    fails = []
    for img in sorted(set(re.findall(r"(?:image|value):\s*\"?((?:harbor\.local/)?kaldera/[^\s\"]+)", out))):
        if img not in want:
            fails.append(f"{overlay}: renders {img}, which is not in release {m['version']}")
    for doc in yaml.safe_load_all(out):
        if not isinstance(doc, dict) or doc.get("kind") not in WORKLOADS:
            continue
        spec = doc["spec"].get("jobTemplate", {}).get("spec", doc["spec"])
        for c in spec["template"]["spec"].get("containers") or []:
            if str(c.get("image", "")).startswith(HARBOR):
                env = {e["name"]: e.get("value") for e in c.get("env") or []}
                if env.get("KALDERA_RELEASE") != m["version"]:
                    fails.append(
                        f"{overlay}: {doc['kind']} {doc['metadata']['name']}/{c['name']} has KALDERA_RELEASE "
                        f"{env.get('KALDERA_RELEASE')!r}, not {m['version']}"
                    )
    return fails


def _previous(a: argparse.Namespace, version: str) -> dict[str, Any] | None:
    if a.previous:
        m = load_manifest(Path(a.previous))
        return m if built(m) else None
    return previous_manifest(version, ref=a.previous_ref)


def _selected(only: str) -> list[Image]:
    todo = images()
    if only:
        names = set(only.split(","))
        unknown = names - {i.name for i in todo}
        if unknown:
            raise ReleaseError(f"not platform images: {', '.join(sorted(unknown))}")
        todo = [i for i in todo if i.name in names]
    return todo


def _hashes(todo: list[Image], upstream: str, platforms: str) -> dict[str, tuple[dict[str, str], str]]:
    tree = Tree()
    out = {}
    for img in todo:
        args = build_args(img, upstream, platforms)
        out[img.name] = (args, inputs_hash(img, tree, args))
    return out


def _cmd_inputs(a: argparse.Namespace) -> None:
    version = a.version or platform_version()
    prev = _previous(a, version)
    todo = _selected(a.only)
    hashes = _hashes(todo, a.upstream, a.platforms)
    carried = carry(prev, prev["source"] if prev else "", {n: h for n, (_, h) in hashes.items()}, set())
    print(f"# against {('release ' + prev['version']) if prev else 'no earlier release'}", file=sys.stderr)
    for img in todo:
        c = carried.get(img.name)
        print(img.name, hashes[img.name][1], f"carry {c['built_in']}" if c else "build", sep="\t")


def _cmd_build(a: argparse.Namespace) -> None:
    version = a.version or platform_version()
    commit = git("rev-parse", "HEAD")
    if a.push:
        if a.version and a.version != platform_version():
            raise ReleaseError(f"VERSION={a.version}, but HEAD is {platform_version()}: tag v{a.version} first")
        if version.endswith(".dirty"):
            raise ReleaseError("the working tree has changes: commit them before releasing")
        if a.only:
            raise ReleaseError("a release holds every image: --push builds all of them")
    todo = _selected(a.only)
    hashes = _hashes(todo, a.upstream, a.platforms)
    entries: dict[str, dict[str, Any]] = {}
    if a.push:
        rebuild = set(filter(None, a.rebuild.split(",")))
        entries = carry(_previous(a, version), a.registry, {n: h for n, (_, h) in hashes.items()}, rebuild)
    with tempfile.TemporaryDirectory() as tmp:
        for img in todo:
            args, inputs = hashes[img.name]
            if img.name in entries:
                ref = f"{a.registry}/{img.name}@{entries[img.name]['digest']}"
                print(f"= {img.name}: inputs unchanged, carried from {entries[img.name]['built_in']} ({ref})", file=sys.stderr)
                if not a.dry_run:
                    probe = subprocess.run(["docker", "buildx", "imagetools", "inspect", ref], capture_output=True, check=False)
                    if probe.returncode != 0:
                        raise ReleaseError(f"{ref} is gone from the registry: build it again with --rebuild {img.name}")
                continue
            meta = Path(tmp) / f"{img.name}.json"
            cmd = build_command(
                img,
                tag=version,
                commit=commit,
                inputs=inputs,
                args=args,
                registry=a.registry,
                push=a.push,
                cache=a.cache,
                metadata=meta,
            )
            print("+", " ".join(cmd), file=sys.stderr, flush=True)
            if a.dry_run:
                continue
            subprocess.run(cmd, cwd=ROOT, check=True)
            digest = json.loads(meta.read_text()).get("containerimage.digest", "")
            entries[img.name] = {"digest": digest, "inputs": inputs, "built_in": version, "carried": False}
    if a.push and not a.dry_run:
        path = ROOT / RELEASES / f"v{version}.yaml"
        write_manifest(path, version, commit, a.registry, entries)
        print(path.relative_to(ROOT))
        print(write_component(path).relative_to(ROOT))


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("version")
    sub.add_parser("images")
    b = sub.add_parser("build")
    i = sub.add_parser("inputs")
    for x in (b, i):
        x.add_argument("--version", default="")
        x.add_argument("--only", default="")
        x.add_argument("--upstream", choices=["public", "harbor"], default="public")
        x.add_argument("--platforms", default="linux/amd64")
        x.add_argument("--previous", default="", help="the release manifest to carry forward from")
        x.add_argument("--previous-ref", default="", help="take the previous release from deploy/releases at this ref")
    b.add_argument("--registry", required=True)
    b.add_argument("--push", action="store_true")
    b.add_argument("--rebuild", default="", help="images to build even with unchanged inputs (all for every one)")
    b.add_argument("--cache", choices=["none", "gha", "registry"], default="none")
    b.add_argument("--dry-run", action="store_true")
    pl = sub.add_parser("plan")
    pl.add_argument("version")
    c = sub.add_parser("component")
    c.add_argument("manifest", type=Path)
    sg = sub.add_parser("sign")
    sg.add_argument("manifest", type=Path, nargs="?")
    sg.add_argument("--check", action="store_true", help="only check that signing can run")
    sub.add_parser("health-policies")
    sub.add_parser("assistant-policies")
    sub.add_parser("check")
    a = p.parse_args(argv)
    os.chdir(ROOT)
    try:
        if a.cmd == "version":
            print(platform_version())
        elif a.cmd == "images":
            for i in images():
                print(i.name, i.dockerfile, " ".join(f"{k}={v}" for k, v in i.args.items()))
        elif a.cmd == "build":
            _cmd_build(a)
        elif a.cmd == "inputs":
            _cmd_inputs(a)
        elif a.cmd == "plan":
            if not SEMVER.match(a.version):
                raise ReleaseError(f"{a.version} is not X.Y.Z")
            path = ROOT / RELEASES / f"v{a.version}.yaml"
            write_manifest(path, a.version, "", "", {i.name: {} for i in images()})
            print(write_component(path).relative_to(ROOT))
        elif a.cmd == "component":
            print(write_component(a.manifest.resolve()).relative_to(ROOT))
        elif a.cmd == "sign":
            key = sign_preflight(dict(os.environ))
            if not a.check:
                if a.manifest is None:
                    raise ReleaseError("sign needs a manifest")
                cmds = sign_commands(load_manifest(a.manifest.resolve()), key, ROOT / PUBLIC_KEY)
                for cmd in cmds:
                    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL)
                print(f"signed {len(cmds) // 2} images")
        elif a.cmd == "health-policies":
            (ROOT / HEALTH_POLICIES).write_text(health_policies())
            print(HEALTH_POLICIES)
        elif a.cmd == "assistant-policies":
            (ROOT / ASSISTANT_POLICIES).write_text(assistant_policies())
            print(ASSISTANT_POLICIES)
        elif a.cmd == "check":
            fails = check()
            for f in fails:
                print("FAIL", f, file=sys.stderr)
            if fails:
                return 1
            print("release pins ok")
    except (ReleaseError, subprocess.CalledProcessError) as e:
        print(f"release: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
