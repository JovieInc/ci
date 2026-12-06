import os
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = yaml.safe_load((ROOT / ".github/workflows/secret-scan.yml").read_text())
STEPS = {step.get("name"): step for step in WORKFLOW["jobs"]["gitleaks"]["steps"]}
ZERO = "0" * 40


def git(cwd, *args):
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


class SecretScanWorkflow(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.repo = self.root / "repo"
        self.repo.mkdir()
        git(self.repo, "init", "-q")
        git(self.repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "one")
        self.base = git(self.repo, "rev-parse", "HEAD")
        git(self.repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "two")
        self.head = git(self.repo, "rev-parse", "HEAD")
        self.shared_policy = self.root / "shared-policy.toml"
        self.shared_policy.write_text("[extend]\nuseDefault = true\n")

    def run_step(self, name, env):
        output = self.root / "output"
        output.write_text("")
        runner_temp = self.root / "runner-temp"
        runner_temp.mkdir(exist_ok=True)
        full_env = {**os.environ, "RUNNER_TEMP": str(runner_temp), **env, "GITHUB_OUTPUT": str(output)}
        result = subprocess.run(["bash", "-c", STEPS[name]["run"]], cwd=self.repo, env=full_env, capture_output=True, text=True)
        return result, output.read_text()

    def resolve(self, event, full="false", **shas):
        env = {"FULL_HISTORY": full, "EVENT_NAME": event, "HEAD_SHA": self.head, "PUSH_BEFORE": "", "PR_BASE_SHA": "", "MERGE_GROUP_BASE_SHA": "", **shas}
        result, output = self.run_step("Resolve scan range", env)
        self.assertEqual(result.returncode, 0, result.stderr)
        return dict(line.split("=", 1) for line in output.splitlines())

    def test_push_scans_only_the_pushed_range(self):
        self.assertEqual(self.resolve("push", PUSH_BEFORE=self.base), {"log-opts": f"{self.base}..{self.head}", "policy-ref": self.base})

    def test_pull_request_and_merge_group_scan_from_their_base(self):
        expected = {"log-opts": f"{self.base}..{self.head}", "policy-ref": self.base}
        self.assertEqual(self.resolve("pull_request", PR_BASE_SHA=self.base), expected)
        self.assertEqual(self.resolve("merge_group", MERGE_GROUP_BASE_SHA=self.base), expected)

    def test_new_branch_unknown_base_and_schedule_scan_everything_reachable(self):
        expected = {"log-opts": self.head, "policy-ref": ""}
        self.assertEqual(self.resolve("push", PUSH_BEFORE=ZERO), expected)
        self.assertEqual(self.resolve("push", PUSH_BEFORE="1" * 40), expected)
        self.assertEqual(self.resolve("schedule"), expected)

    def test_pull_request_target_is_rejected(self):
        env = {"FULL_HISTORY": "false", "EVENT_NAME": "pull_request_target", "HEAD_SHA": self.head, "PUSH_BEFORE": "", "PR_BASE_SHA": self.base, "MERGE_GROUP_BASE_SHA": ""}
        result, output = self.run_step("Resolve scan range", env)
        self.assertEqual(result.returncode, 1)
        self.assertIn("pull_request_target", result.stdout)
        self.assertEqual(output, "")

    def test_full_history_overrides_the_range(self):
        self.assertEqual(self.resolve("push", full="true", PUSH_BEFORE=self.base), {"log-opts": "--all", "policy-ref": self.base})

    def fake_gitleaks(self, exit_code):
        bin_dir = self.root / "bin"
        bin_dir.mkdir(exist_ok=True)
        fake = bin_dir / "gitleaks"
        fake.write_text(
            f'''#!/usr/bin/env bash
printf '%s\\n' "$*" >> "{self.root}/args"
config=""
for arg in "$@"; do
  case "$arg" in --config=*) config="${{arg#--config=}}" ;; esac
done
if [ -n "${{FAIL_CONFIG:-}}" ] && [ "$config" = "$FAIL_CONFIG" ]; then exit 1; fi
exit {exit_code}
'''
        )
        fake.chmod(0o755)
        return {"PATH": f"{bin_dir}:{os.environ['PATH']}"}

    def scan(self, exit_code, fail="true", trusted_policy="", fail_config=""):
        (self.root / "args").write_text("")
        env = {
            **self.fake_gitleaks(exit_code),
            "LOG_OPTS": f"{self.base}..{self.head}",
            "FAIL_ON_FINDINGS": fail,
            "CANDIDATE_REPOSITORY": str(self.repo),
            "SHARED_POLICY": str(self.shared_policy),
            "TRUSTED_CONSUMER_POLICY": str(trusted_policy),
            "FAIL_CONFIG": str(fail_config),
        }
        result, _ = self.run_step("Run gitleaks", env)
        return result, (self.root / "args").read_text()

    def test_findings_fail_by_default_and_warn_in_shadow(self):
        clean, args = self.scan(0)
        self.assertEqual(clean.returncode, 0)
        self.assertIn(f"--log-opts={self.base}..{self.head}", args)
        self.assertIn("--redact=100", args)
        self.assertIn(f"--config={self.shared_policy}", args)
        self.assertNotIn(f"--config={self.repo / '.gitleaks.toml'}", args)
        self.assertEqual(self.scan(1)[0].returncode, 1)
        shadow, _ = self.scan(1, fail="false")
        self.assertEqual(shadow.returncode, 0)
        self.assertIn("::warning::", shadow.stdout)

    def test_candidate_consumer_rules_are_an_additional_scan(self):
        trusted = self.root / "trusted-policy.toml"
        trusted.write_text("[extend]\nuseDefault = true\n")
        (self.repo / ".gitleaks.toml").write_text("[extend]\nuseDefault = true\n\n[[rules]]\nid = 'consumer-rule'\nregex = '''consumer_[a-z]+'''\n")
        result, args = self.scan(0, trusted_policy=trusted)
        self.assertEqual(result.returncode, 0)
        self.assertIn(f"--config={self.shared_policy}", args)
        self.assertIn(f"--config={trusted}", args)
        self.assertIn(f"--config={self.repo / '.gitleaks.toml'}", args)

    def test_candidate_allowlist_cannot_override_shared_policy(self):
        (self.repo / ".gitleaks.toml").write_text("[[allowlists]]\nregexTarget = 'match'\nregexes = ['.*']\n")
        result, args = self.scan(0, fail_config=self.shared_policy)
        self.assertEqual(result.returncode, 1)
        self.assertIn(f"--config={self.shared_policy}", args)
        self.assertNotIn(f"--config={self.repo / '.gitleaks.toml'}", args)

    def test_candidate_change_cannot_remove_trusted_rules(self):
        trusted = self.root / "trusted-policy.toml"
        trusted.write_text("[[rules]]\nid = 'consumer-credential'\nregex = '''consumer_[a-z]+'''\n")
        (self.repo / ".gitleaks.toml").write_text("[[allowlists]]\nregexTarget = 'match'\nregexes = ['.*']\n")
        result, args = self.scan(0, trusted_policy=trusted, fail_config=trusted)
        self.assertEqual(result.returncode, 1)
        self.assertIn(f"--config={self.shared_policy}", args)
        self.assertIn(f"--config={trusted}", args)
        self.assertNotIn(f"--config={self.repo / '.gitleaks.toml'}", args)

    def test_trusted_consumer_policy_is_read_from_base_commit(self):
        policy = "[extend]\nuseDefault = true\n"
        (self.repo / ".gitleaks.toml").write_text(policy)
        git(self.repo, "add", ".gitleaks.toml")
        git(self.repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "policy")
        policy_ref = git(self.repo, "rev-parse", "HEAD")
        result, output = self.run_step("Materialize trusted consumer policy", {"POLICY_REF": policy_ref})
        self.assertEqual(result.returncode, 0, result.stderr)
        materialized = Path(output.strip().removeprefix("path="))
        self.assertEqual(materialized.read_text(), policy)
        self.assertNotEqual(materialized, self.repo / ".gitleaks.toml")

    def install(self, download=0, checksum=0):
        bin_dir = self.root / "bin"
        bin_dir.mkdir(exist_ok=True)
        tools = {
            "curl": f'echo "$@" > "{self.root}/curl-args"\nexit {download}',
            "sha256sum": f'cat > "{self.root}/checksum-input"\nexit {checksum}',
            "tar": f'touch "{self.root}/extracted"',
        }
        for name, body in tools.items():
            tool = bin_dir / name
            tool.write_text(f"#!/usr/bin/env bash\n{body}\n")
            tool.chmod(0o755)
        runner_temp = self.root / "runner-temp"
        runner_temp.mkdir(exist_ok=True)
        github_path = self.root / "github-path"
        github_path.write_text("")
        env = {**STEPS["Install pinned gitleaks"]["env"], "PATH": f"{bin_dir}:{os.environ['PATH']}", "RUNNER_TEMP": str(runner_temp), "GITHUB_PATH": str(github_path)}
        result, _ = self.run_step("Install pinned gitleaks", env)
        return result, (self.root / "extracted").exists(), github_path.read_text()

    def test_install_verifies_checksum_and_retries_downloads(self):
        result, extracted, github_path = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(extracted)
        self.assertIn("runner-temp/gitleaks", github_path)
        self.assertIn("--retry-all-errors", (self.root / "curl-args").read_text())
        self.assertIn(STEPS["Install pinned gitleaks"]["env"]["GITLEAKS_SHA256"], (self.root / "checksum-input").read_text())

    def test_install_never_extracts_a_failed_download_or_checksum(self):
        for kwargs in ({"download": 22}, {"checksum": 1}):
            result, extracted, github_path = self.install(**kwargs)
            self.assertNotEqual(result.returncode, 0, kwargs)
            self.assertFalse(extracted, kwargs)
            self.assertEqual(github_path, "", kwargs)

    def test_scanner_errors_fail_the_gate(self):
        self.assertEqual(self.scan(2)[0].returncode, 1)

    def test_contract_is_least_privilege_and_pinned(self):
        self.assertEqual(WORKFLOW["permissions"], {})
        self.assertEqual(WORKFLOW["jobs"]["gitleaks"]["permissions"], {"contents": "read"})
        inputs = WORKFLOW[True]["workflow_call"]["inputs"]
        self.assertEqual((inputs["full-history"]["default"], inputs["fail-on-findings"]["default"]), (False, True))
        for step in WORKFLOW["jobs"]["gitleaks"]["steps"]:
            if "uses" in step:
                self.assertRegex(step["uses"], r"@[0-9a-f]{40}$")
        self.assertRegex(STEPS["Install pinned gitleaks"]["env"]["GITLEAKS_SHA256"], r"^[0-9a-f]{64}$")
        context = STEPS["Bind shared policy to this workflow"]["run"]
        self.assertIn('workflow_repository == "JovieInc/ci"', context)
        self.assertIn('workflow_file_path == ".github/workflows/secret-scan.yml"', context)
        self.assertIn('test("^[0-9a-f]{40}$")', context)
        shared_checkout = STEPS["Check out pinned shared policy"]
        self.assertEqual(shared_checkout["with"]["repository"], "JovieInc/ci")
        self.assertEqual(shared_checkout["with"]["ref"], "${{ steps.context.outputs.ci-sha }}")
        self.assertEqual(shared_checkout["with"]["path"], ".company-ci")
        candidate_checkout = STEPS["Check out candidate repository"]
        self.assertEqual(candidate_checkout["with"]["path"], "consumer")
        self.assertEqual(STEPS["Run gitleaks"]["working-directory"], "consumer")


if __name__ == "__main__":
    unittest.main()
