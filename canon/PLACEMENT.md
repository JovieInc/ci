# Placement: where new things live

Applies in full to every JovieInc repo. Machine-readable rules:
`canon/placement.json`. Checked by the `placement` guard
(`guards/plugins/placement.mjs`) and by the eval in
`evals/doctrine/placement.json`, which runs under the doctrine loop
(`canon/DOCTRINE-LOOP.md`).

Why this exists: agents kept deciding placement per task. A script imported
app source by path and a sparse checkout left it out (73 red runs in 31 hours),
every PR edited one central lane list, a private benchmark doc was written into
the public repo, and nothing said whether a new tool such as the Capy watchdog
belongs in Summer, Ovie, Jovie or a repo of its own.

## Decide in this order

Answer the facts in `canon/placement.json` honestly, then take the first branch
that matches. A fact you cannot answer means the branch is `ask-fleet`: name the
missing fact, decide with the Fleet captain, and add the case to the eval.

1. **Data goes to its runtime store** (`runtime-store`). Records, receipts,
   snapshots, metrics and generated output go to the store that owns them
   (Summer store, Linear, Ovie DB, capacity feed) through its API.
   Never a PR (see COMPANY.md, data vs behaviour).
2. **Private stays private** (`private-home`). Personal non-company data,
   pay and raises, financial, investor or strategy material, chats and private
   topology go to a private repo that already exists (Ops, summer-config),
   Linear or Drive. Design files (Pen and the rest) are fine in public repos.
3. **A product surface extends its product** (`extend-product-surface`).
   Anything a person uses inside Jovie, LogYourBody or Ovie extends that
   product's shell (Jovie `canon/product-surfaces.json`). Never a parallel app.
4. **A new job for an existing service is a module in it**
   (`module-in-owner`), when the same owner keeps it and it can run in that
   service's process and deploy without changing its risk or cost.
5. **Used by two or more repos: JovieInc/ci** (`company-shared`). Guards,
   actions, reusable workflows, canon and shared config. Consumers pin it.
6. **Shared inside one repo: a package** (`monorepo-package`). Constants, types
   and registries that apps, scripts and workflows import live in
   `packages/<name>`. Scripts and workflows never import `apps/*/lib` by
   relative path, and a test or lane declares itself against the package API
   instead of editing a central list.
7. **A new repo only when the toolchain cannot fit** (`new-repo`): its own
   runtime plus a build, test or release the host repo's CI cannot run after a
   real attempt (for example a native app with its own store release). First
   run `guards/resources.mjs can-create`, then meet the starter checklist below.
8. **Its own runtime, same toolchain: a deploy unit in the monorepo**
   (`monorepo-deploy-unit`): `workers/<name>` or `apps/<name>` with its own
   deploy boundary, tests, README and placement record.

"New repo" is never the answer to "where does this live" on its own. Neither is
"its own app" when a module or deploy unit would do.

## Worked example: the Capy watchdog

The watchdog opens one repair job when a Capy captain's run stalls or loops on
the same PR head.

- If Summer already receives the GitHub and Linear webhooks for fleet work,
  owns fleet health and can run it as one more handler, it is a module in
  Summer (branch 4). Its tests run with Summer's and its doc sits beside
  Summer's other handlers.
- If it must keep working when Summer is down (its own process, credential and
  failure domain) and builds like the other workers, it is
  `workers/capy-watchdog` in the monorepo (branch 8), with a placement record,
  README and tests.
- It is not a new repo: nothing about its toolchain is different.

Either way it is event-driven: it consumes `workflow_run`, PR and Linear events.
A timer is only a registered fail-safe.

## One home per item

Applies to every kind of item that already exists, not just new code. Tim,
2026-12-21 (JOV-17774): "one source of truth ... if it's a personal task, then
it has to go to the Hermes board ... If it's a work task, it goes to Linear ...
we have to be stricter on like where the stuff goes and who handles it."
Machine-readable: the `itemHomes` block of `canon/placement.json`. Decider and
ratchet: the `item-homes` guard (`guards/plugins/item-homes.mjs`). Eval:
`evals/doctrine/item-homes.json`. Pre-flight: the `item-home` ask kind.

| Item | Home |
| --- | --- |
| Approval, decision or blocker for Tim | Ovie inbox only |
| Personal task | Ray's Hermes board (on Gem) |
| Work task | Linear (JOV) |
| Meeting | Roam; its notes file into Linear |
| Rule agents follow, two or more repos | JovieInc/ci canon |
| Rule agents follow, one product | That product's repo canon; tool rule files point to it |
| Plan or spec for people | Linear document on the matching project |
| File or media | Ovie library (R2) |
| Status of work | Ovie home, computed from Linear and GitHub |

Google Drive, ChatGPT, Claude, Slack, agent memory and Roam outside meetings
are not the record. Copy anything that matters to its home with a link back;
the home wins.

A copy outside the home is allowed only as a pointer (it names the home) or as
a generated derivative with a drift check. Anything else is a stray.

### Company rules: one source, generated copies

A rule agents follow in two or more repos is written once under
`canon/rules/` and registered in `itemHomes.generatedRules` with every copy
it renders into (repo and path). Today: `canon/rules/capy-autonomy.md`, the
Capy autonomy rules, rendered into Jovie `.cursor/rules/capy-autonomy.mdc` and
summer-config `.capy/rules/autonomy.md`. Lines that only hold in one repo sit
in `<!-- only <owner/repo> -->` ... `<!-- end -->` blocks in the source.

Each copy starts with its frontmatter, then a `Generated from
JovieInc/ci@<sha> ... Do not edit` header. Change the rule in the canon, then
regenerate each consumer from a ci checkout at the pin it ships:

```sh
node scripts/rules-sync.mjs --root <consumer checkout> --repo <owner/repo> --write
```

Without `--write` the script is the drift check: it exits 1 when a copy is
missing or differs from the render (the stamped sha is not compared). The
item-homes guard counts the same thing as the `generated-rule-copy` stray, so
a hand-edited copy is a new stray in the consumer's Company guards run.

### The metric: duplicate homes

Duplicate homes = the kinds of item with at least one stray, plus the stale
copies. The guard counts the strays a repo can prove:

- `repo-task-list`: `TODO.md`, `TODOS.md`, `BACKLOG.md`, `TASKS.md` in git;
- `repo-tim-queue`: `needs-tim.md` and similar files of asks for Tim;
- `hand-kept-status`: `STATUS.md` pages;
- `agent-rule-copy`: the same rule stem in two of `.claude/rules`,
  `.cursor/rules`, `.capy/rules`, `.agents/rules` with neither naming the
  other's path;
- `generated-rule-copy`: a registered copy of a `canon/rules/` rule that is
  missing or differs from its render (the consumer's repo comes from
  `GITHUB_REPOSITORY`, else the origin remote);
- `dead-store`: a reference to a store in `deadStores` (the old Supabase route
  to GBrain). GBrain itself is live on Gem and read only: agents look up past
  decisions there, and the home named above wins when the two differ. Never
  delete a GBrain reference because of this stray; correct the route.

Stale runtime copies, such as a Linear status that disagrees with GitHub, are
counted by the sync that owns that pair, which reconciles from the source on
the source's events.

Ratchet: `node guards/plugins/item-homes.mjs --update` baselines today's strays
in `.company-guards/item-homes-baseline.json`. Only new strays fail, and the
baseline only shrinks. One paydown job per consumer clears the existing debt
in a single pass. `--json` prints the strays and the metric.

## Agent-facing units

If the unit exposes anything to outside agents (tools, UI in a chat host, skills,
agent-to-agent, checkout), run the open-standards pre-flight first
(`canon/OPEN-STANDARDS.md`) and build on what it names.

## Event-driven by default

Every new unit records its trigger as `event:<source>`. A clock is allowed only
as `schedule:<registration>` after the `schedule-registration` guard accepts it
(shared scheduler plus why no event can do the job). Every watcher takes the
first workable rung: event, piggyback, batch, then backoff polling.

## Placement record

Each top-level unit (an immediate child of `apps/`, `workers/`, `packages/`,
`services/` or `tools/`) has an entry in the repo's
`.company-guards/placement.json`:

```json
{
  "units": {
    "workers/capy-watchdog": {
      "branch": "monorepo-deploy-unit",
      "owner": "Fleet",
      "why": "Must keep working when Summer is down; own credential and failure domain.",
      "trigger": "event:github.workflow_run",
      "ruleset": "https://github.com/JovieInc/jovie/rules/<id>"
    }
  }
}
```

The unit also carries its own `README.md` (purpose, owner, events, how to run
its tests). Units that exist today are baselined in
`.company-guards/placement-baseline.json`; the baseline only shrinks, and one
paydown job writes the missing records at once.

## New-repo starter checklist

A new repo ships with all of these in its first PR. The guard proves the file
and grep items; the other guards prove theirs; evidence items go in the
placement record.

| Item | How it is proven |
| --- | --- |
| README: purpose, owner, events consumed, how to test | file |
| AGENTS.md with the company pointer, CLAUDE.md symlinked | agents-pointer guard |
| Proprietary LICENSE, no OSS SPDX in first-party package.json | license check |
| Company guards pinned to a JovieInc/ci SHA, repo in `canon/consumers.json` | file |
| Secret scan on every push and PR | grep |
| Dependency updates per `canon/update-policy.json` | file, auto-update guard |
| Tests on pull_request (and merge_group with a queue), with the repo's coverage and mutation floor in CI | grep |
| No unregistered schedules | schedule-registration guard |
| Registered in `canon/resources.json` with purpose and owner | resource-registry guard |
| Standard ruleset: protected main, required checks, merge queue where volume needs it | evidence |
| Linear team or project named in the README | evidence |

Private by default. A repo is public only for a stated reason such as CI
minutes, and then it also runs the private-data guard.

## Changing this contract

Change `canon/placement.json`, this file and `evals/doctrine/placement.json`
(or `evals/doctrine/item-homes.json` for the item homes) in one PR. The eval
must stay at a 100% first-try pass rate on the decider and catch every red
record. The doctrine loop re-tests this rule on every new model
and deletes or rewrites it when the newest model places work as well without it.
