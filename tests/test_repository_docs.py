import importlib.util
import json
import subprocess
import tempfile
import runpy
from unittest.mock import patch
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("repository_docs", Path(__file__).resolve().parents[1] / "scripts/repository_docs.py")
docs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(docs)


class DocumentationParity(unittest.TestCase):
    def git(self, *args):
        return subprocess.run(
            ["git", "-C", str(self.root), *args], check=True, capture_output=True
        ).stdout.decode().strip()

    def trust(self, *extra):
        self.save()
        paths = {"repository-docs.json", self.config["output"], *extra}
        paths.update(item["destination"] for item in self.config["imports"])
        self.git("add", "--", *sorted(paths))
        self.git("commit", "--allow-empty", "-m", "trusted documentation policy")
        self.trusted_revision = self.git("rev-parse", "HEAD")

    def write(self, upstreams=None, trusted_revision=None):
        return docs.run(
            self.root,
            True,
            upstreams,
            self.trusted_revision if trusted_revision is None else trusted_revision,
        )

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / "README.md").write_text("Local owner instructions\n")
        (self.root / "package.json").write_text(json.dumps({"packageManager": "pnpm@9.15.4", "engines": {"node": ">=24"}, "scripts": {"test": "vitest run"}, "dependencies": {"eve": "0.47.7"}}))
        self.config = {"schemaVersion": 1, "repository": "example/app", "entrypoints": ["README.md"], "sources": [{"path": "package.json", "purpose": "Actual runtime"}], "imports": [], "output": "docs/SOURCES.md"}
        (self.root / "docs").mkdir()
        (self.root / "docs/SOURCES.md").write_text("pending projection\n")
        self.save()
        self.git("init")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "user.name", "Test")
        self.git("add", ".")
        self.git("commit", "-m", "trusted fixture")
        self.trusted_revision = self.git("rev-parse", "HEAD")

    def save(self):
        (self.root / "repository-docs.json").write_text(json.dumps(self.config))

    def test_source_change_detected_and_regeneration_preserves_local_instructions(self):
        self.assertTrue(docs.run(self.root))
        self.assertEqual(self.write(), [])
        self.assertEqual(docs.run(self.root), [])
        before = (self.root / "README.md").read_bytes()
        (self.root / "package.json").write_text('{"dependencies":{"eve":"1.0.0"}}')
        self.assertTrue(docs.run(self.root))
        self.write()
        self.assertIn('"eve": "1.0.0"', (self.root / "docs/SOURCES.md").read_text())
        self.assertEqual((self.root / "README.md").read_bytes(), before)

    def test_missing_entrypoint_and_invalid_registry_fail(self):
        (self.root / "README.md").unlink()
        with self.assertRaises(ValueError): self.write()
        self.config["schemaVersion"] = 2
        self.save()
        with self.assertRaises(ValueError): docs.run(self.root)

    def test_traversal_and_symlink_escape_rejected(self):
        for name in ("../escape", "/tmp/escape", ""):
            with self.assertRaises(ValueError): docs.local(self.root, name)
        (self.root / "escape").symlink_to(self.root.parent, target_is_directory=True)
        with self.assertRaises(ValueError): docs.local(self.root, "escape/out")

    def test_write_policy_rejects_untrusted_vcs_and_untracked_destinations(self):
        with self.assertRaises(ValueError):
            docs.run(self.root, True)
        git_config = self.root / ".git/config"
        original = git_config.read_bytes()
        self.config["output"] = ".git/config"
        self.save()
        with self.assertRaises(ValueError):
            self.write()
        self.assertEqual(git_config.read_bytes(), original)

        self.config["output"] = "docs/SOURCES.md"
        self.config["imports"] = [{"repository": "x/y", "revision": "a" * 40, "path": "p", "destination": ".git/hooks/pre-commit", "sha256": docs.digest(b"hook")}]
        self.save()
        with self.assertRaises(ValueError):
            self.write()
        self.assertFalse((self.root / ".git/hooks/pre-commit").exists())

        self.config["imports"] = []
        self.config["output"] = "docs/SOURCES.md"
        (self.root / "unrelated.md").write_text("unrelated\n")
        self.trust("unrelated.md")
        self.config["output"] = "unrelated.md"
        self.save()
        with self.assertRaises(ValueError):
            self.write()
        self.assertEqual((self.root / "unrelated.md").read_text(), "unrelated\n")

        self.config["output"] = "docs/SOURCES.md"
        self.config["imports"] = [{"repository": "x/y", "revision": "a" * 40, "path": "p", "destination": "unrelated.md", "sha256": docs.digest(b"replacement")}]
        self.save()
        with self.assertRaises(ValueError):
            self.write()
        self.assertEqual((self.root / "unrelated.md").read_text(), "unrelated\n")

    def test_write_policy_rejects_symlinked_destination_leaf_and_parent(self):
        output = self.root / "docs/SOURCES.md"
        readme = self.root / "README.md"
        original = readme.read_bytes()
        output.unlink()
        output.symlink_to(readme)
        with self.assertRaises(ValueError):
            self.write()
        self.assertEqual(readme.read_bytes(), original)

        output.unlink()
        output.write_text("pending projection\n")
        docs_dir = self.root / "docs"
        real_docs = self.root / "real-docs"
        docs_dir.rename(real_docs)
        docs_dir.symlink_to(real_docs, target_is_directory=True)
        with self.assertRaises(ValueError):
            self.write()
        self.assertEqual((real_docs / "SOURCES.md").read_text(), "pending projection\n")

    def test_write_policy_requires_destination_tracked_by_trusted_registry(self):
        self.config["output"] = "docs/new.md"
        self.save()
        self.git("add", "repository-docs.json")
        self.git("commit", "-m", "untracked destination policy")
        untracked_policy = self.git("rev-parse", "HEAD")
        with self.assertRaises(ValueError):
            self.write(trusted_revision=untracked_policy)
        self.assertFalse((self.root / "docs/new.md").exists())

    def test_pinned_update_drift_and_independent_rollback(self):
        upstream = self.root / "upstream"
        upstream.mkdir()
        def git(*args):
            return subprocess.run(["git", "-C", str(upstream), *args], check=True, capture_output=True).stdout.decode().strip()
        git("init")
        git("config", "user.email", "test@example.invalid")
        git("config", "user.name", "Test")
        (upstream / "policy.md").write_text("first")
        git("add", ".")
        git("commit", "-m", "first")
        first = git("rev-parse", "HEAD")
        item = {"repository": "example/canon", "revision": first, "path": "policy.md", "destination": "company/policy.md", "sha256": docs.digest(b"first")}
        self.config["imports"] = [item]
        (self.root / "company").mkdir()
        (self.root / "company/policy.md").write_text("pending")
        self.trust()
        self.assertTrue(docs.run(self.root))
        mapping = {"example/canon": upstream}
        self.assertTrue(docs.run(self.root, upstreams=mapping))
        self.write(mapping)
        self.assertEqual(docs.run(self.root, upstreams=mapping), [])
        (upstream / "policy.md").write_text("second")
        git("commit", "-am", "second")
        # An upstream change leaves the pinned consumer unchanged.
        self.assertEqual(docs.run(self.root, upstreams=mapping), [])
        item["revision"] = git("rev-parse", "HEAD")
        self.save()
        with self.assertRaises(ValueError): self.write(mapping)
        self.assertEqual((self.root / "company/policy.md").read_text(), "first")
        item["sha256"] = docs.digest(b"second")
        self.save()
        self.write(mapping)
        self.assertEqual((self.root / "company/policy.md").read_text(), "second")
        item.update(revision=first, sha256=docs.digest(b"first"))
        self.save()
        self.write(mapping)
        self.assertEqual((self.root / "company/policy.md").read_text(), "first")
        item["revision"] = "main"
        self.save()
        with self.assertRaises(ValueError): docs.run(self.root)

    def test_trusted_destination_cannot_be_a_git_symlink(self):
        output = self.root / self.config["output"]
        output.unlink()
        output.symlink_to("../README.md")
        self.trust()
        output.unlink()
        output.write_text("pending projection\n")
        with self.assertRaisesRegex(ValueError, "not a regular tracked file"):
            self.write()
        self.assertEqual(output.read_text(), "pending projection\n")

    def test_trust_anchor_must_be_a_commit_not_an_annotated_tag(self):
        self.git("tag", "--no-sign", "-a", "trusted-tag", "-m", "fixture tag")
        tag = self.git("rev-parse", "trusted-tag")
        with self.assertRaisesRegex(ValueError, "name a commit directly"):
            self.write(trusted_revision=tag)

    def test_trusted_registry_schema_is_validated_independently(self):
        self.config["schemaVersion"] = 2
        self.trust()
        self.config["schemaVersion"] = 1
        self.save()
        with self.assertRaisesRegex(ValueError, "invalid trusted documentation registry"):
            self.write()

    def test_duplicate_destinations_and_source_overwrite_rejected(self):
        item = {"repository": "x/y", "revision": "a" * 40, "path": "p", "destination": "copy", "sha256": docs.digest(b"ok")}
        (self.root / "copy").write_bytes(b"ok")
        self.config["imports"] = [item]
        self.trust()
        self.config["imports"] = [item, item]
        self.save()
        with self.assertRaises(ValueError): self.write()
        self.config["imports"] = []
        self.config["output"] = "package.json"
        self.save()
        with self.assertRaises(ValueError): docs.run(self.root)

    def test_entrypoints_and_aliases_cannot_be_overwritten(self):
        original = (self.root / "README.md").read_bytes()
        projection = (self.root / "docs/SOURCES.md").read_bytes()
        (self.root / "readme-alias").symlink_to("README.md")
        for destination in ("README.md", "readme-alias"):
            with self.subTest(destination=destination):
                self.config["imports"] = []
                self.config["output"] = destination
                self.save()
                with self.assertRaises(ValueError): docs.run(self.root)
                self.config["output"] = "docs/SOURCES.md"
                self.config["imports"] = [{"repository": "x/y", "revision": "a" * 40, "path": "p", "destination": destination, "sha256": docs.digest(original)}]
                self.save()
                with self.assertRaises(ValueError): docs.run(self.root)
                self.assertEqual((self.root / "README.md").read_bytes(), original)
                self.assertEqual((self.root / "docs/SOURCES.md").read_bytes(), projection)

    def test_symlinked_registry_cannot_be_overwritten(self):
        registry = self.root / "repository-docs.json"
        projection = (self.root / "docs/SOURCES.md").read_bytes()
        registry.rename(self.root / "config.json")
        registry.symlink_to("config.json")
        (self.root / "config-alias").symlink_to("config.json")
        for destination in ("repository-docs.json", "config.json", "config-alias"):
            for writer in ("output", "import"):
                with self.subTest(destination=destination, writer=writer):
                    self.config["output"] = destination if writer == "output" else "docs/SOURCES.md"
                    self.config["imports"] = [] if writer == "output" else [{"repository": "x/y", "revision": "a" * 40, "path": "p", "destination": destination, "sha256": docs.digest(b"replacement")}]
                    self.save()
                    before = registry.read_bytes()
                    with self.assertRaises(ValueError): docs.run(self.root)
                    self.assertEqual(registry.read_bytes(), before)
                    self.assertTrue(registry.is_symlink())
                    self.assertEqual((self.root / "docs/SOURCES.md").read_bytes(), projection)

    def test_imported_sources_use_pending_bytes_before_any_mutation(self):
        upstream = self.root / "upstream"
        upstream.mkdir()
        def git(*args):
            return subprocess.run(["git", "-C", str(upstream), *args], check=True, capture_output=True).stdout.decode().strip()
        git("init")
        git("config", "user.email", "test@example.invalid")
        git("config", "user.name", "Test")
        old = (self.root / "package.json").read_bytes()
        (upstream / "package.json").write_bytes(old)
        git("add", ".")
        git("commit", "-m", "old manifest")
        first = git("rev-parse", "HEAD")
        item = {"repository": "x/y", "revision": first, "path": "package.json", "destination": "package.json", "sha256": docs.digest(old)}
        self.config["imports"] = [item]
        self.trust()
        mapping = {"x/y": upstream}
        self.write(mapping)
        original_projection = (self.root / "docs/SOURCES.md").read_bytes()
        for content in (b'{"dependencies":{"eve":"2.0.0"}}', b'{'):
            (upstream / "package.json").write_bytes(content)
            git("commit", "-am", "update manifest")
            item.update(revision=git("rev-parse", "HEAD"), sha256=docs.digest(content))
            self.save()
            before = (self.root / "package.json").read_bytes()
            projection = (self.root / "docs/SOURCES.md").read_bytes()
            if content == b'{':
                with self.assertRaises(ValueError): self.write(mapping)
                self.assertEqual((self.root / "package.json").read_bytes(), before)
                self.assertEqual((self.root / "docs/SOURCES.md").read_bytes(), projection)
            else:
                self.assertEqual(self.write(mapping), [])
                self.assertEqual(docs.run(self.root), [])
                self.assertIn('"eve": "2.0.0"', (self.root / "docs/SOURCES.md").read_text())
        item.update(revision=first, sha256=docs.digest(old))
        self.save()
        self.assertEqual(self.write(mapping), [])
        self.assertEqual(docs.run(self.root), [])
        self.assertEqual((self.root / "docs/SOURCES.md").read_bytes(), original_projection)

    def test_cli_entrypoint_and_non_json_source_are_measured(self):
        self.config["sources"].append({"path": "README.md", "purpose": "Local guidance"})
        self.save()
        argv = [str(Path(docs.__file__)), "--root", str(self.root)]
        with patch("sys.argv", argv):
            self.assertEqual(docs.main(), 1)
        with patch("sys.argv", argv + ["--write", "--trusted-revision", self.trusted_revision]):
            self.assertEqual(docs.main(), 0)
        with patch("sys.argv", argv):
            with self.assertRaises(SystemExit) as result:
                runpy.run_path(docs.__file__, run_name="__main__")
            self.assertEqual(result.exception.code, 0)
        with patch("sys.argv", argv + ["--upstream", "malformed"]):
            with self.assertRaises(SystemExit) as result:
                docs.main()
            self.assertEqual(result.exception.code, 1)

    def test_cli_success_drift_and_malformed_config(self):
        script = str(Path(docs.__file__))
        def cli(*args):
            return subprocess.run(["python3", script, "--root", str(self.root), *args], capture_output=True)
        self.assertEqual(cli().returncode, 1)
        self.assertEqual(cli("--write", "--trusted-revision", self.trusted_revision).returncode, 0)
        self.assertEqual(cli().returncode, 0)
        (self.root / "repository-docs.json").write_text("{")
        self.assertEqual(cli().returncode, 1)


if __name__ == "__main__":
    unittest.main()
