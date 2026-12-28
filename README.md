# JovieInc/ci

Shared CI source for independently released company repositories. Consumers own
their build commands, tests, required checks, deployment and rollback.

## Implemented on this branch

- `.github/workflows/dependabot-auto-merge.yml`: callable dependency mediation.
- `.github/workflows/patched-dependency-updates.yml`: read-only pnpm 9 qualification called by the consumer's existing trusted release event and backstop. Set `working-directory` to the manifest and lockfile directory. Pass `candidate-package` for one release, or omit it to check all existing patches. `companion-overrides` names existing exact pins that must move together.
  Discovery records per-package evidence. A blocked package produces a bounded repair receipt in the caller run. Requested consumer verification runs on a separate runner without access to the qualified artifact. A fresh runner reconstructs the same integrity-bound candidate. A qualified artifact contains `candidate.patch` and a v2 `receipt.json` bound to the caller repository, source SHA, directory, workflow run and attempt, release integrity, diff digest, and shared qualifier workflow identity and SHA. The receipt also records the consumer verification script when requested. Before opening a PR, the publisher must authenticate the artifact and check the current base, accepted owner, lockfile lease, and pending holds. From the original manifest directory, run `scripts/patched-dependency-update.mjs confirm NAME FROM TO INTEGRITY` with the same companion configuration. Set `PATCH_QUALIFICATION_ARTIFACT` to the downloaded artifact directory, `PATCH_QUALIFICATION_RUN_ID` and `PATCH_QUALIFICATION_RUN_ATTEMPT` from the trusted caller run, and `PATCH_QUALIFIER_PIN` from the approved full workflow pin. `GITHUB_REPOSITORY` identifies the consumer, and `GITHUB_TOKEN` provides Actions read access when needed. Confirmation checks GitHub's recorded workflow revision, recomputes the patch digest, and rechecks the promoted release. Required checks, merge, rollout and runtime receipts belong to the consumer.
- `.github/workflows/secret-scan.yml`: callable pinned-gitleaks scan of the pushed or
  PR range (`full-history`, shadow via `fail-on-findings: false`); behavior tests in
  `tests/test_secret_scan_workflow.py`.
- `.github/workflows/private-data-guard.yml`: callable PII/private-path guard for public
  repos (key/cert/env files, personal-brain dirs, internal hostnames, home paths, private
  IPs); prints rule and file:line only; path allowlist in `.private-data-allowlist`; tests in
  `tests/test_private_data_guard_workflow.py`.
- `actions/slop-guard`: composite action running the company anti-slop ratchets (file size,
  pass-through modules, single-implementation interfaces, prefix sprawl, knip, jscpd) against a
  per-repo policy kept in ci (`actions/slop-guard/policy/`) and a shrink-only baseline owned by the repo. Consumer usage:
  `uses: JovieInc/ci/actions/slop-guard@<sha>` after the repo's install step; tests in
  `actions/slop-guard/slop-guard.test.mjs`, qualified by `slop-guard-self.yml`.
- `actions/setup-node-pnpm`, `actions/setup-ios-build`, `actions/asc-api-key`:
  composite actions; inspect their own inputs and prerequisites before use.
- `actions/setup-github-cli`: installs the registered stable GitHub CLI and verifies
  the release checksum and `gh api --slurp` support. CI consumers can use
  `JovieInc/ci/actions/setup-github-cli@<sha>` or the shared `setup-node-pnpm`
  action. Managed setup can run
  `bash actions/setup-github-cli/install.sh <bin-directory>` from the same pinned
  checkout and put that directory first on PATH.
- `actions/merge-group-checkout`, `actions/git-retry`: the one Git transport path for
  merge_group jobs. Connect, 5xx/429, RPC/EOF, promisor and timeout failures retry with
  exponential backoff for up to `budget-seconds` (default 480), each attempt capped at a third of
  the budget and stalled transfers aborted after 45 s; other Git errors fail fast
  with their own status; an exhausted budget exits 75 with an `Infra failure (exit 75)`
  annotation so queue policy treats it as infrastructure, not code. `git-retry` wraps a
  single `git` command (fetch, or one that may lazy-fetch blobs). Tests in
  `test/merge-group-checkout.test.mjs` and `test/git-retry.test.mjs`.
- `scripts/repository_docs.py`: offline manifest projection and pinned shared-file
  parity. See [documentation parity](docs/DOCUMENTATION-PARITY.md) for tests,
  scope, update procedure, shadow qualification and rollback.
- `policy/`: source policy, risk rules and secret-scanner configuration.

This list describes source, not consumer adoption or effective branch controls.
Previously described `rw-gate-fast`, `rw-gate-risk`, `rw-gate-deep` and
`rw-merge-queue` workflows are not present on this revision. JOV-2970/JOV-2975
track shared CI; existing PRs retain ownership of their separate implementation.

## Portable mutation heatmap + surface tokens

Libraries promoted from JovieInc/Jovie #26159: canonical `scoreMutants`,
baseline+live Mut heatmap feed, and coverage surface-token matching. See
[mutation heatmap](docs/mutation-heatmap.md) and
[templates/mutation-heatmap](templates/mutation-heatmap/README.md). Pin a full
commit SHA; do not weaken required gates. Separate from the CI speed-patterns
promotion (#55). Inheritance surface is this repository — not `summer-config`.

## Portable CI speed patterns

Libraries and YAML fragments promoted from JovieInc/Jovie (#26115 source-guard
pool, #26116 fail-closed fan-in + matrix shards, #26117 docs-only structural
skip). See [ci patterns](docs/ci-patterns.md) and
[templates/ci-patterns](templates/ci-patterns/README.md). Pin a full commit SHA;
do not weaken required gates. Inheritance surface is this repository — not
`summer-config`.

## Typed shard evidence

`actions/ci-shard-contract/` validates provider-neutral shard receipts, exact
inventory aggregation and shadow-only cancellation decisions. Missing controller
identity or malformed evidence is indeterminate and cannot authorize success.

Consumers remain `fail-fast: false` until their own hosted shadow cohort meets
correctness, diagnostic-loss, cost and rollback thresholds. Every shadow, timing
and remediation decision requires the controller's current identity tuple.

## Distribution

JOV-6555 supersedes the old moving-`@v1` proposal: consumers use reviewed full
commit SHAs and separate upgrade PRs. A central commit does not automatically
change consumers. Qualify a candidate with relevant tests and a consumer canary,
then roll out independently; retain known-good pins for rollback.

Existing consumer checks and release guarantees remain in force. New fleet
requirements qualify in shadow before enforcement. No sibling repo's healthy
build depends on every other consumer being green.

## Repository documentation

See [source parity](docs/DOCUMENTATION.md) and the generated
[source map](docs/REPOSITORY_SOURCES.md). Shared policy is pinned; local
manifest, build, test and release instructions remain owned by this repository.

## Optional incident metadata scaffold

The [bootstrap](templates/jovie-ci-release-prevention/README.md) installs a real
consumer scaffold with an explicitly selected full commit pin. Its check validates
metadata and file references, not regression execution or prevention coverage.
Adopt and qualify independently under JOV-6555; preserve existing required gates.

## Security ratchet

`actions/security-ratchet` (pin a full SHA): `mode: pr` blocks a PR that adds a critical/high code-scanning alert
the base lacks; `mode: baseline` fails when open alerts exceed `.github/security-baseline.json`, which only shrinks.
Missing current analysis and unreadable sources exit indeterminate and nonzero. During shadow qualification, set
`continue-on-error: true` on the caller, then remove that caller policy for enforcement. Pair with `secret-scan.yml`
and dependency-review (`fail-on-severity: high`).
