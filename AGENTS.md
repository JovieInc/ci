# Shared CI repository

Keep consumer builds and releases independent. Preserve existing required checks
and native merge queues. New fleet checks qualify in shadow before enforcement.
Use full commit pins and separate consumer upgrade/rollback PRs (JOV-6555).
Do not change credentials, branch protections, deployments or live controllers.

For documentation tooling, read docs/DOCUMENTATION-PARITY.md and run its exact
coverage commands. Local consumer README/AGENTS and manifests remain repo-owned.
The older policy/POLICY.md and README distribution claims predate JOV-6555;
this task does not certify their planned workflows as implemented.

## Repository documentation

See [source parity](docs/DOCUMENTATION.md) and the generated
[source map](docs/REPOSITORY_SOURCES.md). Shared policy is pinned; local
manifest, build, test and release instructions remain owned by this repository.

## Anti-slop ratchets

`actions/slop-guard` is the company-wide suite (size, pass-through, single-implementation, prefix
sprawl, knip, jscpd). Rule semantics live in its header comment; policy lives in `actions/slop-guard/policy/<owner>__<repo>/`; consumers own only a
baseline that can shrink, never grow. Change a rule or policy here, with a deliberate-red fixture in its test.

Company canon: JovieInc/ci canon/COMPANY.md (applies in full; this file is the repo delta).
Automation: JovieInc/ci canon/AUTOMATION.md. Correctness calls, PR reviews and merges, routine writes and anything an agent can do itself are automated: ship on green, never ask Tim. Tim gets only taste (non-blocking), spend beyond what is already bought, and outbound to real people; holds stay held. Everything else is yours: ask what a frontier lab would do, and if nothing says otherwise, do that; for tooling, survey what exists now and ship the frontier option when it beats the industry standard (oxlint, Biome). No flags before launch; prod data only through tested services; everything fails loud. Messages to Tim lead with what he needs, simplest question first, then why; images over text.
