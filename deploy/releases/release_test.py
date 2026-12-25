#!/usr/bin/env python3
"""Tests of release.py: the image list comes from deploy/k8s and the Dockerfiles, every service is in the pinned
release, a new service missing from it fails, the version scheme, the generated component, the build commands, the
inputs hash of each image and the carry-forward of unchanged images."""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path
from typing import ClassVar

import yaml

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import release

ROOT = release.ROOT


def write(root: Path, rel: str, text: str) -> None:
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(textwrap.dedent(text))


def mini_repo(root: Path) -> None:
    """A repository with one Go service, one Python service, the console and a release pinning all three."""
    workload = """
        apiVersion: apps/v1
        kind: Deployment
        metadata: {{ name: {n} }}
        spec: {{ template: {{ spec: {{ containers: [{{ name: {n}, image: kaldera/{n} }}] }} }} }}
    """
    for n in ("ingest", "asl", "console"):
        write(root, f"deploy/k8s/base/{n}/workload.yaml", workload.format(n=n))
    write(root, "platform/cmd/ingest/main.go", 'package main\nfunc main() { server.Run("ingest", ":1", nil) }\n')
    write(root, "services/asl/app.py", "")
    write(root, "services/asl/asl/__init__.py", "")
    write(root, "deploy/images/go.Dockerfile", "ARG REGISTRY\nARG VERSION\n")
    write(root, "deploy/images/python-app.Dockerfile", "ARG APP\n")
    write(root, "deploy/images/python-app.Dockerfile.dockerignore", "**\n!services/asl/app.py\n")
    write(root, "deploy/images/console.Dockerfile", "ARG NPM_REGISTRY\n")
    for ov in release.OVERLAYS:
        write(root, f"{ov}/kustomization.yaml", "resources: [../../base]\ncomponents:\n  - ../../../releases/v1.0.0\n")
    m = root / release.RELEASES / "v1.0.0.yaml"
    m.parent.mkdir(parents=True, exist_ok=True)
    release.write_manifest(m, "1.0.0", "", "", {"ingest": {}, "asl": {}, "console": {}})
    release.write_component(m, root)


class Repository(unittest.TestCase):
    def test_every_deployed_image_has_a_recipe_and_every_service_is_deployed(self) -> None:
        self.assertEqual(release.unreferenced(ROOT), [])
        names = {i.name for i in release.images(ROOT)}
        for n in (
            "ingest",
            "qc",
            "alarms",
            "health",
            "console",
            "similarity",
            "momenttensor",
            "asl",
            "forecast",
            "thermal",
            "infrasound",
        ):
            self.assertIn(n, names)

    def test_the_overlays_pin_a_release_with_every_image(self) -> None:
        self.assertEqual(release.check(ROOT, render=False), [])

    def test_health_reads_every_service_version(self) -> None:
        names = {i.name for i in release.images(ROOT)}
        docs = yaml.safe_load_all((ROOT / "deploy/k8s/base/health/workload.yaml").read_text())
        doc = next(d for d in docs if d and d.get("kind") == "Deployment")
        env = {e["name"]: e.get("value", "") for e in doc["spec"]["template"]["spec"]["containers"][0]["env"]}
        probed = {p.split("=")[0] for k in ("HEALTH_SERVICES", "HEALTH_VERSION_SERVICES") for p in env[k].split(",")}
        served = set()
        for p in (ROOT / "deploy/k8s/base").rglob("*.yaml"):
            for d in yaml.safe_load_all(p.read_text()):
                if (
                    isinstance(d, dict)
                    and d.get("kind") == "Service"
                    and d["metadata"]["name"] in names
                    and any(port.get("port") == 80 for port in d["spec"].get("ports", []))
                ):
                    served.add(d["metadata"]["name"])
        self.assertEqual(sorted(served - probed), [], "add them to HEALTH_VERSION_SERVICES in base/health")

    def test_health_reaches_each_version_on_its_http_port_only(self) -> None:
        ports = release.version_ports(ROOT)
        self.assertEqual(ports["events"], 8099)
        self.assertEqual(ports["console"], 8080)
        docs = [d for d in yaml.safe_load_all(release.health_policies(ROOT)) if d]
        egress = docs[0]["spec"]["egress"]
        self.assertTrue(all(r["to"][0]["podSelector"]["matchExpressions"] and len(r["ports"]) == 1 for r in egress))
        self.assertEqual(sorted(n for r in egress for n in r["to"][0]["podSelector"]["matchExpressions"][0]["values"]), sorted(ports))
        self.assertEqual((ROOT / release.HEALTH_POLICIES).read_text(), release.health_policies(ROOT))

    def test_the_assistant_reaches_each_tool_service_on_its_http_port_only(self) -> None:
        ports = release.assistant_ports(ROOT)
        self.assertEqual(ports["events"], 8099)
        self.assertEqual(ports["dataapi"], 8085)
        self.assertNotIn("iam", ports)
        docs = [d for d in yaml.safe_load_all(release.assistant_policies(ROOT)) if d]
        egress = docs[0]["spec"]["egress"]
        self.assertTrue(all(len(r["ports"]) == 1 for r in egress))
        self.assertEqual(sorted(n for r in egress for n in r["to"][0]["podSelector"]["matchExpressions"][0]["values"]), sorted(ports))
        self.assertEqual((ROOT / release.ASSISTANT_POLICIES).read_text(), release.assistant_policies(ROOT))


class NewService(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        mini_repo(self.root)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_mini_repo_is_consistent(self) -> None:
        self.assertEqual(release.check(self.root, render=False), [])

    def test_a_deployed_service_missing_from_the_release_fails(self) -> None:
        write(
            self.root,
            "deploy/k8s/base/thermal/workload.yaml",
            "kind: Job\nmetadata: {name: t}\nimage: kaldera/thermal\n",
        )
        write(self.root, "services/thermal/app.py", "")
        with open(self.root / "deploy/images/python-app.Dockerfile.dockerignore", "a") as f:
            f.write("!services/thermal/app.py\n")
        fails = release.check(self.root, render=False)
        self.assertTrue(any("kaldera/thermal is deployed but not in the release" in f for f in fails), fails)

    def test_a_service_without_a_deployment_fails(self) -> None:
        write(self.root, "platform/cmd/gas/main.go", "package main\nfunc main() { server.RunWith(o, nil) }\n")
        write(self.root, "services/forecast/app.py", "")
        write(self.root, "services/forecast/forecast/__init__.py", "")
        write(self.root, "deploy/images/rsam.Dockerfile", "")
        fails = release.unreferenced(self.root)
        self.assertEqual(len(fails), 3, fails)

    def test_an_image_without_a_recipe_fails(self) -> None:
        write(
            self.root, "deploy/k8s/base/x/workload.yaml", "kind: Pod\nmetadata: {name: x}\nimage: kaldera/mystery\n"
        )
        self.assertTrue(
            any("no build recipe for kaldera/mystery" in f for f in release.check(self.root, render=False))
        )

    def test_hand_kept_tags_in_an_overlay_fail(self) -> None:
        ov = self.root / release.OVERLAYS[0] / "kustomization.yaml"
        ov.write_text(ov.read_text() + "images:\n  - { name: kaldera/asl, newTag: 0.9.0 }\n")
        self.assertTrue(any("the release pins platform images" in f for f in release.check(self.root, render=False)))

    def test_assistant_tools_without_a_service_or_policy_fail(self) -> None:
        write(self.root, str(release.ASSISTANT_CATALOGUE), '{"egress": ["asl", "events"]}')
        write(
            self.root,
            str(release.ASSISTANT_WORKLOAD),
            """
            kind: Deployment
            metadata: { name: assistant }
            spec: { template: { spec: { containers: [{ name: assistant, image: kaldera/ingest, env: [{ name: ASSISTANT_SERVICES, value: "asl=http://asl" }] }] } } }
            """,
        )
        release.write_component(self.root / release.RELEASES / "v1.0.0.yaml", self.root)
        self.assertTrue(any("has no URL for events" in f for f in release.check(self.root, render=False)))
        write(self.root, str(release.ASSISTANT_CATALOGUE), '{"egress": ["asl"]}')
        self.assertTrue(any("no Service asl" in f for f in release.check(self.root, render=False)))
        write(self.root, "deploy/k8s/base/asl/service.yaml", "kind: Service\nmetadata: {name: asl}\nspec: {selector: {app.kubernetes.io/name: asl}, ports: [{port: 80, targetPort: 8122}]}\n")
        write(self.root, "deploy/k8s/base/asl/workload.yaml", "kind: Deployment\nmetadata: {name: asl}\nspec: {template: {metadata: {labels: {app.kubernetes.io/name: asl}}, spec: {containers: [{name: asl, image: kaldera/asl}]}}}\n")
        self.assertTrue(any("run release.py assistant-policies" in f for f in release.check(self.root, render=False)))
        (self.root / release.ASSISTANT_POLICIES).write_text(release.assistant_policies(self.root))
        self.assertEqual(release.check(self.root, render=False), [])

    def test_an_edited_component_fails(self) -> None:
        c = self.root / release.RELEASES / "v1.0.0/kustomization.yaml"
        c.write_text(c.read_text().replace('newTag: "1.0.0"', 'newTag: "0.9.0"', 1))
        self.assertTrue(any("does not match v1.0.0.yaml" in f for f in release.check(self.root, render=False)))

    def test_the_component_sets_the_release_on_every_platform_container(self) -> None:
        c = yaml.safe_load((self.root / release.RELEASES / "v1.0.0/kustomization.yaml").read_text())
        targets = {p["target"]["name"]: yaml.safe_load(p["patch"]) for p in c["patches"]}
        self.assertEqual(sorted(targets), ["asl", "console", "ingest"])
        self.assertEqual(
            targets["asl"][1],
            {"op": "add", "path": "/spec/template/spec/containers/0/env", "value": [{"name": "KALDERA_RELEASE", "value": "1.0.0"}]},
        )
        write(
            self.root,
            "deploy/k8s/base/asl/workload.yaml",
            """
            apiVersion: batch/v1
            kind: CronJob
            metadata: { name: asl }
            spec: { jobTemplate: { spec: { template: { spec: { containers: [{ name: side, image: busybox }, { name: asl, image: kaldera/asl, env: [] }] } } } } }
            """,
        )
        c = yaml.safe_load(release.component(release.load_manifest(self.root / release.RELEASES / "v1.0.0.yaml"), {}, release.workloads(self.root)))
        patch = yaml.safe_load(next(p for p in c["patches"] if p["target"]["kind"] == "CronJob")["patch"])
        self.assertEqual(patch[0]["path"], "/spec/jobTemplate/spec/template/spec/containers/1/name")
        self.assertEqual(patch[1]["path"], "/spec/jobTemplate/spec/template/spec/containers/1/env/-")
        self.assertTrue(any("does not match v1.0.0.yaml" in f for f in release.check(self.root, render=False)))
        self.assertTrue(any("does not match v1.0.0.yaml" in f for f in release.check(self.root, render=False)))


class Version(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = Path(self.tmp.name)
        env = {
            "GIT_AUTHOR_NAME": "t",
            "GIT_AUTHOR_EMAIL": "t@example.org",
            "GIT_COMMITTER_NAME": "t",
            "GIT_COMMITTER_EMAIL": "t@example.org",
        }
        self.env = {**os.environ, **env}
        self.git("init", "-q", "-b", "main")
        (self.repo / "f").write_text("1")
        self.git("add", "f")
        self.git("commit", "-q", "-m", "one")
        self.saved = {k: os.environ.pop(k, None) for k in ("GITHUB_REF_NAME", "GITHUB_REF_TYPE")}

    def tearDown(self) -> None:
        for k, v in self.saved.items():
            if v is not None:
                os.environ[k] = v
        self.tmp.cleanup()

    def git(self, *args: str) -> str:
        return subprocess.run(
            ["git", *args], cwd=self.repo, env=self.env, check=True, capture_output=True, text=True
        ).stdout.strip()

    def test_scheme(self) -> None:
        sha = self.git("rev-parse", "--short=7", "HEAD")
        self.assertEqual(release.platform_version(self.repo), f"0.0.0-main.{sha}")
        self.git("tag", "v1.2.3")
        self.git("tag", "v1.10.0")
        self.git("tag", "edge-v9")
        self.assertEqual(release.platform_version(self.repo), "1.10.0")
        (self.repo / "f").write_text("2")
        self.assertEqual(release.platform_version(self.repo), f"0.0.0-main.{sha}.dirty")
        self.git("commit", "-q", "-am", "two")
        self.git("switch", "-q", "-c", "release/1.10")
        sha = self.git("rev-parse", "--short=7", "HEAD")
        self.assertEqual(release.platform_version(self.repo), f"0.0.0-release-1-10.{sha}")
        os.environ.update(GITHUB_REF_TYPE="branch", GITHUB_REF_NAME="main")
        self.assertEqual(release.platform_version(self.repo), f"0.0.0-main.{sha}")


class Component(unittest.TestCase):
    def test_digest_tag_and_env(self) -> None:
        d = "sha256:" + "a" * 64
        m = {
            "version": "1.2.0",
            "images": [
                {"name": "ingest", "built_in": "1.1.0", "digest": d, "carried": True},
                {"name": "notebook", "built_in": "1.2.0", "digest": "", "carried": False},
            ],
        }
        refs = {"notebook": [release.EnvRef("Deployment", "notebooks-hub", 0, 10, "NOTEBOOKS_IMAGE")]}
        c = yaml.safe_load(release.component(m, refs, []))
        self.assertEqual(c["kind"], "Component")
        self.assertEqual(
            c["images"][0],
            {"name": "kaldera/ingest", "newName": "harbor.local/kaldera/ingest", "newTag": "1.1.0", "digest": d},
        )
        self.assertNotIn("digest", c["images"][1])
        patch = yaml.safe_load(c["patches"][0]["patch"])
        self.assertEqual(
            patch[0], {"op": "test", "path": "/spec/template/spec/containers/0/env/10/name", "value": "NOTEBOOKS_IMAGE"}
        )
        self.assertEqual(patch[1]["value"], "harbor.local/kaldera/notebook:1.2.0")

    def test_bad_digest_is_refused(self) -> None:
        with tempfile.NamedTemporaryFile("w", suffix=".yaml") as f:
            f.write('version: "1.0.0"\nimages:\n  - { name: a, digest: "sha256:zz", inputs: "", built_in: "1.0.0", carried: false }\n')
            f.flush()
            with self.assertRaises(release.ReleaseError):
                release.load_manifest(Path(f.name))


class Build(unittest.TestCase):
    def test_commands(self) -> None:
        go = release.recipe("ingest", ROOT)
        cmd = release.build_command(
            go,
            tag="1.2.0",
            commit="c0ffee",
            inputs="sha256:" + "1" * 64,
            args=release.build_args(go, "public", "linux/amd64"),
            registry="ghcr.io/o/kaldera",
            push=True,
            cache="gha",
            metadata=Path("m.json"),
        )
        s = " ".join(cmd)
        for want in (
            "-f deploy/images/go.Dockerfile",
            "--build-arg CMD=ingest",
            "--build-arg COMMIT=c0ffee",
            f"--build-arg INPUTS=sha256:{'1' * 64}",
            f"--build-arg SOURCE_DATE_EPOCH={release.SOURCE_DATE_EPOCH}",
            "--build-arg REGISTRY=docker.io",
            "--tag ghcr.io/o/kaldera/ingest:1.2.0",
            "--output type=registry,rewrite-timestamp=true --sbom=true --provenance=mode=max",
            "type=gha,scope=ingest",
            "--platform linux/amd64",
        ):
            self.assertIn(want, s)
        self.assertNotIn("VERSION", s, "the image carries its source, not the release")
        self.assertNotIn("PIP_INDEX_URL", s, "only the arguments the Dockerfile declares")
        py = release.recipe("similarity", ROOT)
        s = " ".join(
            release.build_command(
                py,
                tag="1.2.0",
                commit="c",
                inputs="sha256:" + "2" * 64,
                args=release.build_args(py, "harbor", "linux/amd64"),
                registry="r",
                push=False,
                cache="none",
                metadata=Path("m.json"),
            )
        )
        self.assertIn("--build-arg APP=similarity", s)
        self.assertIn("--output type=docker,rewrite-timestamp=true", s)
        self.assertNotIn("docker.io", s, "inside the observatory the Dockerfiles' mirrors apply")


class Inputs(unittest.TestCase):
    """The inputs hash of each image covers exactly the files that go into it."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.imgs = release.images(ROOT)
        cls.base_tree = release.Tree(ROOT)
        cls.base = cls.hashes(cls.base_tree)

    @classmethod
    def hashes(cls, tree: release.Tree) -> dict[str, str]:
        return {i.name: release.inputs_hash(i, tree, release.build_args(i, "public", "linux/amd64")) for i in cls.imgs}

    def changed(self, rel: str, data: bytes = b"changed\n") -> set[str]:
        after = self.hashes(self.base_tree.derive({rel: data}))
        return {n for n in after if after[n] != self.base[n]}

    def first(self, prefix: str, suffix: str = "") -> str:
        return next(f for f in self.base_tree.files if f.startswith(prefix) and f.endswith(suffix) and not f.endswith("_test.go"))

    def test_the_same_files_give_the_same_hashes(self) -> None:
        self.assertEqual(self.hashes(self.base_tree.derive({})), self.base)
        hub = release.recipe("notebook-hub", ROOT)
        args = release.build_args(hub, "public", "linux/amd64")
        self.assertEqual(release.inputs_hash(hub, release.Tree(ROOT), args), self.base["notebook-hub"])
        self.assertTrue(all(release.INPUTS.match(h) for h in self.base.values()))

    def test_a_docs_change_changes_only_the_console(self) -> None:
        self.assertEqual(self.changed(self.first("docs/", ".md")), {"console"})
        self.assertEqual(self.changed("docs/a-new-guide.md"), {"console"})

    def test_a_change_to_the_server_package_changes_every_go_image(self) -> None:
        go = {i.name for i in self.imgs if i.dockerfile.endswith("go.Dockerfile")}
        self.assertGreater(len(go), 20)
        self.assertEqual(self.changed(self.first("platform/internal/server/", ".go")), go)

    def test_a_change_to_one_service_changes_only_its_image(self) -> None:
        self.assertEqual(self.changed(self.first("services/asl/asl/", ".py")), {"asl"})
        self.assertEqual(self.changed(self.first("services/similarity/similarity/", ".py")), {"similarity"})

    def test_a_licence_change_changes_every_image(self) -> None:
        self.assertEqual(self.changed("THIRD_PARTY.md"), {i.name for i in self.imgs})

    def test_tests_and_unrelated_files_change_nothing(self) -> None:
        self.assertEqual(self.changed("platform/internal/server/new_x_test.go"), set())
        self.assertEqual(self.changed("services/asl/tests/test_new.py"), set())
        self.assertEqual(self.changed("README.md"), set())

    def test_the_build_arguments_count(self) -> None:
        go = release.recipe("ingest", ROOT)
        self.assertNotEqual(
            release.inputs_hash(go, self.base_tree, release.build_args(go, "public", "linux/amd64")),
            release.inputs_hash(go, self.base_tree, release.build_args(go, "harbor", "linux/amd64")),
        )

    def test_dockerignore_rules(self) -> None:
        rules = release.dockerignore(ROOT / "deploy/images/console.Dockerfile.dockerignore")
        self.assertTrue(release.in_context("console/src/main.tsx", rules))
        self.assertTrue(release.in_context("docs/README.md", rules))
        self.assertFalse(release.in_context("console/node_modules/x/index.js", rules))
        self.assertFalse(release.in_context("console/packages/a/node_modules/x.js", rules))
        self.assertFalse(release.in_context("nocommit/x", rules))
        go = release.dockerignore(ROOT / "deploy/images/go.Dockerfile.dockerignore")
        self.assertTrue(release.in_context("go.work", go))
        self.assertFalse(release.in_context("go.work.bak", go))
        self.assertFalse(release.in_context("platform/internal/server/server_test.go", go))
        self.assertFalse(release.in_context("platform/internal/x/testdata/a.json", go))


class Licences(unittest.TestCase):
    def test_every_image_carries_the_licence_files(self) -> None:
        for df in sorted((ROOT / release.IMAGES).glob("*.Dockerfile")):
            final = df.read_text().rsplit("\nFROM ", 1)[-1]
            self.assertIn("COPY LICENSE THIRD_PARTY.md /usr/share/licenses/kaldera/\n", final, df.name)
            rules = release.dockerignore(Path(f"{df}.dockerignore"))
            for f in release.LICENCES:
                self.assertTrue(release.in_context(f, rules), f"{df.name}.dockerignore leaves out {f}")


class Carry(unittest.TestCase):
    D: ClassVar[dict[str, str]] = {n: f"sha256:{c * 64}" for n, c in (("ingest", "a"), ("asl", "b"), ("console", "c"))}
    H: ClassVar[dict[str, str]] = {n: f"sha256:{c * 64}" for n, c in (("ingest", "1"), ("asl", "2"), ("console", "3"))}

    def manifest(self, version: str, source: str = "ghcr.io/o/kaldera") -> dict[str, object]:
        return {
            "version": version,
            "source": source,
            "images": [
                {"name": n, "digest": self.D[n], "inputs": self.H[n], "built_in": "1.0.0", "carried": False}
                for n in self.D
            ],
        }

    def test_unchanged_images_are_carried_by_digest(self) -> None:
        now = {**self.H, "console": "sha256:" + "4" * 64}
        out = release.carry(self.manifest("1.0.0"), "ghcr.io/o/kaldera", now, set())
        self.assertEqual(sorted(out), ["asl", "ingest"])
        self.assertEqual(out["ingest"], {"digest": self.D["ingest"], "inputs": self.H["ingest"], "built_in": "1.0.0", "carried": True})

    def test_rebuild_another_registry_or_no_previous_release_builds(self) -> None:
        m = self.manifest("1.0.0")
        self.assertEqual(sorted(release.carry(m, "ghcr.io/o/kaldera", self.H, {"asl"})), ["console", "ingest"])
        self.assertEqual(release.carry(m, "ghcr.io/o/kaldera", self.H, {"all"}), {})
        self.assertEqual(release.carry(m, "registry.example/kaldera", self.H, set()), {})
        self.assertEqual(release.carry(None, "ghcr.io/o/kaldera", self.H, set()), {})

    def test_the_manifest_records_digest_inputs_built_in_and_carried(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / release.RELEASES).mkdir(parents=True)
            for v in ("1.0.0", "1.1.0", "1.3.0"):
                entries = {
                    n: {"digest": self.D[n], "inputs": self.H[n], "built_in": "1.0.0", "carried": v != "1.0.0"}
                    for n in self.D
                }
                release.write_manifest(Path(tmp) / release.RELEASES / f"v{v}.yaml", v, "c0ffee", "ghcr.io/o/kaldera", entries)
            release.write_manifest(Path(tmp) / release.RELEASES / "v1.4.0.yaml", "1.4.0", "", "", {n: {} for n in self.D})
            m = release.load_manifest(Path(tmp) / release.RELEASES / "v1.1.0.yaml")
            self.assertEqual(m["images"][0], {"name": "asl", "digest": self.D["asl"], "inputs": self.H["asl"], "built_in": "1.0.0", "carried": True})
            self.assertEqual(release.previous_manifest("1.2.0", root=Path(tmp))["version"], "1.1.0")
            self.assertEqual(release.previous_manifest("1.0.0", root=Path(tmp)), None)
            self.assertEqual(release.previous_manifest("0.0.0-main.abc1234", root=Path(tmp))["version"], "1.3.0", "planned releases are skipped")


SIGNED = {
    "version": "1.1.0",
    "source": "ghcr.io/o/kaldera",
    "images": [
        {"name": "ingest", "digest": "sha256:" + "a" * 64, "inputs": "sha256:" + "1" * 64, "built_in": "1.1.0", "carried": False},
        {"name": "asl", "digest": "sha256:" + "b" * 64, "inputs": "sha256:" + "2" * 64, "built_in": "1.0.0", "carried": True},
    ],
}



class Sign(unittest.TestCase):
    def test_only_built_images_are_signed_and_verified_by_digest(self) -> None:
        cmds = release.sign_commands(SIGNED, "env://COSIGN_PRIVATE_KEY", Path("cosign.pub"))
        self.assertEqual(len(cmds), 2)
        ref = "ghcr.io/o/kaldera/ingest@sha256:" + "a" * 64
        self.assertEqual(cmds[0][:2], ["cosign", "sign"])
        self.assertIn("--tlog-upload=false", cmds[0])
        self.assertEqual(cmds[0][-1], ref)
        self.assertEqual(cmds[1][:2], ["cosign", "verify"])
        self.assertIn("--insecure-ignore-tlog=true", cmds[1])
        self.assertEqual(cmds[1][-1], ref)

    def test_an_unbuilt_release_is_refused(self) -> None:
        planned = {**SIGNED, "source": "", "images": [{**i, "digest": ""} for i in SIGNED["images"]]}
        with self.assertRaises(release.ReleaseError):
            release.sign_commands(planned, "k", Path("cosign.pub"))

    def test_the_key_comes_from_the_environment(self) -> None:
        self.assertEqual(release.signing_key({"COSIGN_KEY": "release.key"}), "release.key")
        self.assertEqual(release.signing_key({"COSIGN_PRIVATE_KEY": "-----BEGIN"}), "env://COSIGN_PRIVATE_KEY")
        with self.assertRaises(release.ReleaseError):
            release.signing_key({})


if __name__ == "__main__":
    unittest.main()
