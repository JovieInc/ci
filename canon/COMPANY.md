# Company canon

Source of truth for rules that apply to every JovieInc repo. Taste, opinionated
and architecture calls are company-wide, not repo-wide. A repo's AGENTS.md points
here and adds only a small repo-specific delta. Where this file and a repo copy
disagree, this file wins; a repo may be stricter, never looser.

Do not write things off because they are new. Make their newness a reason to do a shadow run or test instead.

AGENTS.md is the canonical agent doc in every repo: it is the real file.
CLAUDE.md, if a repo has one, is a symlink to it (`ln -s AGENTS.md CLAUDE.md`),
never the other way round. Checked by `guards/run.mjs` (agents-pointer).

Pointer line every repo AGENTS.md must contain (checked by `guards/run.mjs`):

    Company canon: JovieInc/ci canon/COMPANY.md (applies in full; this file is the repo delta).

## How a guard becomes company-wide

1. Ship the guard once, as a module in `guards/plugins/` (see `guards/run.mjs`).
   Register it in `canon/guards.json` with an id, owner and ratchet mode.
2. Guards are ratchets: existing violations are baselined in the consumer
   (`.company-guards/*-baseline.json`); new or worse violations fail.
3. Merging to `main` here triggers `pin-bump.yml`, which opens a PR in every
   repo in `canon/consumers.json` moving its SHA pin, closes the older open
   bump PRs it supersedes, and enables auto-merge so the pin lands on green.
   Consumers never track a branch.
4. Drift check (`guards/drift.mjs`, inside the shared workflow): a repo whose
   pin is more than 72h behind the newest canon/guard commit fails CI.

## Data vs behaviour (ratchet)

Data lives in runtime stores; git holds behaviour. Wins, receipts, proof stats,
metric and capacity snapshots, evidence, handoff notes and generated daily
baselines are data: write them to the runtime store (Summer store, Linear,
Ovie DB or the capacity feed) through its API or CLI, never through a
PR. Registries that define behaviour stay in git, and a row changes only when
the behaviour changes, never as a log. The `data-paths` plugin
(`guards/plugins/data-paths.mjs`) fails a PR whose diff is only data paths or
only appended registry rows, and fails any new tracked data file (the count in
`.company-guards/data-paths-baseline.json` may only shrink). Globs per repo live
in `canon/data-paths.json` only; label `data-exception` waives one PR.

## Agent rules (all repos)

- What is automated and what needs Tim: `canon/AUTOMATION.md` (applies in full).
  Correctness calls ship on green without asking; check an ask with
  `lib/tim-ask.mjs` before it goes to Tim.

- Ask ladder: `canon/ASK-LADDER.md` (applies in full). A stuck agent goes up in
  order: more context, a stronger model, the YC agent for business calls, then
  Tim for his own calls only. Every step carries what was tried and why it
  failed. Check a question for Tim with `node scripts/ask-ladder.mjs lint`.

- Pre-flight: `canon/PREFLIGHT.md` (applies in full). On every ask, before
  acting, run the deterministic pre-flight and put its catches, Tim's steps and
  open questions in your first reply; every miss adds a row and an eval case.

- Handoff: `canon/HANDOFF.md` (applies in full). Open work keeps a `## Handoff v1`
  section on its Linear issue so any agent can resume it.

- Usage budget: `canon/AGENT-BUDGET.md` (applies in full). Budgets and cost per
  shipped outcome, not hard caps; restart from notes past a fraction of your
  context window; wakes carry work. Model, effort and run length stay yours.

- Placement: `canon/PLACEMENT.md` (applies in full). Where a new tool, service,
  package or repo lives, the new-repo starter checklist, and event-driven by
  default. Checked by the `placement` guard.

- Open standards: `canon/OPEN-STANDARDS.md` (applies in full). Where 2+ frontier
  labs back an open standard for agent-facing work (MCP, MCP Apps, Agent Skills,
  AGENTS.md, A2A, ...), build on it and never ship a protocol that contradicts or
  supersedes it without a recorded need. Pre-flight: `node scripts/open-standards.mjs check --area <area>`.
- Spend asks: `canon/SPEND-ASKS.md` (applies in full). Project usage and cost
  first and run on machines we own until a metric says renting pays; every spend
  ask to Tim carries projection, budget, our recommendation and value case; a
  spend class earns autonomy by Tim's thumbs up. Check: `lib/tim-ask.mjs --lint`.
- Secrets: `canon/SECRETS.md` (applies in full). OIDC where the provider offers
  it; otherwise an agent pipes the secret CLI to CLI and the value is never shown;
  untrusted runs get none; Tim only for a sign-in only he can do, named as one
  step. Check: `lib/tim-ask.mjs --lint`.
- Flip the switch: `canon/FLIP-THE-SWITCH.md` (applies in full). A change
  measured better than what runs goes on now and fixes forward; before about 10
  paying customers, check who the users are before citing user impact, and ship
  whole instead of phasing. Check: guard `pre-scale-rollout`.
- Build where the industry accelerates us: `canon/BUILD-WHERE-ACCELERATED.md`
  (applies in full). Pick dependencies that are maintained and moving, record
  per-run latency of agent pipeline steps, adopt faster or better tools once
  benchmarked, never keep one because we already have it, run every agent
  workstream as an eval/RSI/memory loop, and let dependencies upgrade
  themselves. Switches are balanced against revenue work by payback: within 4
  weeks they are scheduled now, slower ones wait behind revenue work, none sits
  unscored. Work may wait for the next model only after a probe on today's
  model fails, off the revenue path, on the model-released event. Move fast:
  anything that runs repeatedly uses the fastest implementation, with up to 20%
  of build time spent finding a Go or Rust port first. Check: guard
  `dependency-velocity`.
- Offer release gate: `canon/OFFER-RELEASE-GATE.md` (applies in full). Build
  every offer experiment now; hold its public release until the whole flow it
  depends on passes end-to-end certification by a `certifyBy` date set at the
  start; a missed date opens a repair job; outreach stays drafts for Tim's yes.
- Allocation audit: `canon/ALLOCATION-AUDIT.md` (applies in full). The Strategy
  captain audits where agents, money, Tim's attention, vendors and go-to-market
  effort go, on events, and outputs at most five ranked calls with evidence.
- Doctrine loop: `canon/DOCTRINE-LOOP.md` (applies in full). On every new model
  and every retro batch, one eval-backed change per failure class (generation
  or constraint), and rules a newer model no longer needs are pruned.

- Models: `canon/MODELS.md` (applies in full). Every model tracks the latest of
  its family: name the family, keep concrete ids in the repo's one model map,
  and let the bump job move it. Checked by the `model-pin` guard.

- Fleet authority: who can direct agents and what still needs Tim is in
  `canon/FLEET-AUTHORITY.md` (applies in full). Agents never ask Tim to approve
  work directed by authenticated `summer` or `claude`, except the reserved list.

- Output quality: every output an agent produces (memo, text, email, post,
  video, deck, UI, artifact) follows `canon/OUTPUT-QUALITY-LOOP.md` in full:
  mission and audience declared, brand/DS, slop, claims-ledger and harm gates,
  then an audience-intent eval loop until it passes. Never ship the first draft.

- Single source of truth: every fact has one canonical source; copies fail lint.
  Before creating a repo, Vercel project, domain, Doppler project or worker, look
  it up in `canon/resources.json`; `guards/resources.mjs can-create` refuses when
  an entry with the same purpose exists. Merge into the existing one instead.
- Tools: before adding or using a skill, plugin, MCP server, CLI, hook or worker, look it up in
  `canon/tooling.json` (purpose, owner, when to use, token cost, status). Add new ones in the same
  change; `scripts/tooling-drift.mjs scan` fails on installed-but-unregistered.
- Never @mention a person unless they are in `canon/mention-allowlist.json`.
  Agent mentions are limited to one per person per hour. Bot and tool names in
  prose go in backticks.
- Never delete or archive a resource on your own; destructive steps need Tim's yes.
- Never `--no-verify`, never stash, never run git in a human's main checkout.
- Fix red CI; do not skip it. Machines review code, humans review taste.
- Waste is continuously detected and fixed. Waste is money, API calls, tokens, CI
  minutes, queue rework, agent time, Tim's attention, notifications, storage, idle
  compute and tech debt. Tech debt is waste: no quarterly paydowns. Every waste
  class is normalised to an outcome (per active user, per merged PR) in the
  product repo's waste registry (Jovie `ops/registry/waste.json`), so anomalies show
  while absolute numbers are small. Each detection becomes a tracked fix with an
  owner, a generalization sweep (other apps, ops, agents), a fix at the highest
  layer, a durable guard, and before/after numbers in the wins store. A standing
  share of fleet capacity ships waste fixes every day.

## Guardrail with every fix (ratchet)

Every fix, PR or change ships a guardrail for the class of failure it addresses
(type/schema → deterministic check → CI gate → runtime monitor + auto-remediation
→ doc last), scenario-simulated before adoption ("what if we actually followed
this?": trivial, high-volume, literal/gaming agent; desired result and worst case
both acceptable). Review findings are system defects: encode each at the layer
that should have caught it and log it in the repo's review-findings ledger; a
finding becomes a rule after 2 recurrences or a hard-constraint break.
Deterministic only; never an AI-taste or AI-review merge gate.

PRs land autonomously: green required checks, a valid `Guardrail:` section and
the lane's autonomous review. Promote draft → ready (auto-merge armed) only at
≥90% estimated clean-landing chance; humans never approve PRs. Reserved actions
(spend, secrets, destructive ops, running prod migrations, outbound messages,
public posts) still wait for Tim after their code merges.

The `guardrail-section` plugin (`guards/plugins/guardrail-section.mjs`) checks
the PR body: Class, Mechanism or Existing (must name a real path/check id),
Enforced at, Status (NOW, or LATER with an issue link), Simulation (three
scenarios plus a worst case), and Encoded in when the PR resolves review findings.
It starts non-required and becomes required autonomously after ≥20 consecutive
runs or 7 days with zero false positives, then auto-demotes above 2% false
positives.

## Compounding reliability and performance

Every part of the company should become more reliable and performant over time.
Use the existing waste-fix loop and verification contract below:

- Build depth on high-risk, high-frequency customer and shipping paths first.
  Rank bounded improvements by expected repeated time/cost saved, failure risk,
  evidence and opportunity cost. Run independent work in parallel when it does
  not compete for ownership or constrained capacity; existing limits still apply.
- Measure a reliable baseline, then compare outcomes with the same method and
  representative workload: correctness, failures detected, latency and cost.
  Prove real failure detection with negative controls before trusting green;
  speed or cost gains never justify weaker correctness or security.
- Raise reliability and performance floors only from verified outcomes. Missing,
  skipped or blocked evidence remains unknown. Turn escaped failures into reusable
  regressions that prove both the repair and the detector.
- Once a segment is proven, carry its contracts and regressions to the next
  important segment, verify them there, and repeat across the company. Widen the
  proven approach instead of endlessly polishing one local optimum.

## Verification: verify the outcome, not the action

A check that confirms something happened (a 200, a visible element, exit 0, a
non-empty reply) without confirming it was the right thing is false green
(Jovie JOV-9625: the golden path certified a chat reply that was a quota wall).
Every gate, canary, certification step and agent verify step:

- asserts the semantic outcome with an oracle (this artist, a real release, the
  value the probe asked for), never presence alone;
- treats error, quota, unavailable, empty and placeholder content as failure,
  including a 200 with an error body (Jovie `scripts/lib/outcome-verifier.mjs`);
- ships red before green: a negative control (known-bad input or seeded bug)
  proves the check fails before its green is trusted;
- folds strictly: pass needs at least one check and every check passed; no
  checks, skipped, blocked or a missing result is never green
  (`guards/plugins/vacuous-verdict.mjs`).

## Public apps: certified, guarded, inherited by default

Every public-facing paid or freemium app (Jovie web and iOS, LogYourBody, and
any new one) follows `canon/PUBLIC-APP-CERTIFICATION.md` in full: golden-path
walk on video judged frame by frame, the buyer eval ("would this person pay"),
the privacy compliance loop (stricter `health` profile for health data),
customer voice to Tim, and waste and capacity registration. One shared
implementation (`certify/`), one small per-app config. Registering an app in
`canon/public-apps.json` scaffolds it on the next pin bump; every public
surface must be classified there; an app cannot move to stage `public`
without a fresh passing receipt. No per-app opt-in.

## Architecture and anti-slop (ratchets)

- File size: no source file over 500 lines; baselined files may not grow
  (`guards/size.mjs`).
- Pass-through wrappers, single-implementation abstractions and similar slop
  guards land as `guards/plugins/*.mjs` (JOV-9975), not per repo.
- Build vs buy: check the existing capability and the registry before building.
- YAGNI: a speculative need is skipped with a one-line note, not built (replaces the ponytail persona).
- Shared config (biome, knip, jscpd, tsconfig base) lives in `canon/config/`
  and repos extend it. Taste and design tokens: the Jovie `canon/DESIGN.md`
  and `design.tokens.json` remain authoritative until moved here.
