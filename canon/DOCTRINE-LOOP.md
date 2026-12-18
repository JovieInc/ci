# Doctrine loop

Applies in full to every JovieInc repo. Registry: `canon/doctrine.json`. Runner:
`scripts/doctrine-loop.mjs`. Workflow: `.github/workflows/doctrine-loop.yml`.

Tim 2026-12-17: "how to make it so that I am not the one continually having to
search for the gaps ... not just patching the gap, but ... at the highest level,
what about the company could we tweak? That would eliminate this subset of
problems entirely." And: "it's not just improvements at the constraints. It's
also improvements at the generations."

## What it does

The loop finds where agents went wrong because the company never said what the
architecture, contract or policy is, and closes each class of failure with one
change at the highest layer that removes it. It also removes doctrine that a
newer model no longer needs.

## When it runs (events, never a timer)

| Event | Emitted by | Loop does |
| --- | --- | --- |
| `model-released` | the model-map bump (Jovie `ops/registry/capacity.json` `modelFamilies` moves a family's latest) | re-tests every rule on the new model, with and without the rule |
| `retro-batch` | a merged postmortem, a batch of agent run retros, or a failure-class count crossing its threshold | groups the new failures by class, re-tests the rules that cover them, and opens a proposal for each class no rule covers |
| `standard-released` | a new open standard, or a second frontier lab adopting one | runs `open-standards` (update the registry, file issues for interfaces that now contradict it) and the allocation audit |
| `spend-changed` | a cost line crosses its budget, a credit nears expiry, a subscription starts or ends | runs the allocation audit (`canon/ALLOCATION-AUDIT.md`) |
| `gate-changed` | a metric gate passes or fails | runs the allocation audit |
| `competitor-registered` | an entry or observation lands in the competitor registry | runs the allocation audit |

A rule's `events` in `canon/doctrine.json` say which of the last four re-run it.
All arrive as `repository_dispatch` on JovieInc/ci. `workflow_dispatch` runs the
same job by hand. The job validates the registry, runs every deterministic eval
and opens or updates one `doctrine-loop` issue with the work packet
(`node scripts/doctrine-loop.mjs plan`). The issue is the queue; Capy captains or
Summer pick it up.

## One change per class

For each failure class, propose exactly one change, the one with the largest
expected effect, on either side:

- **Generation**: what an agent is given before it writes. A contract, a
  template or scaffold, a golden example, a skill, a spec handed over upfront.
  Prefer this when the failure is "the agent did not know": better first drafts
  beat catching the same miss in CI every time.
- **Constraint**: what catches a miss. A type, a deterministic check, a gate or
  a threshold. Prefer one company-wide number over many local patches when it
  removes the whole class (for example a mutation-score floor on control code).

Rank proposals by expected impact: failures removed per week times cost per
failure (red runs, rework, agent time, Tim's attention), against the work and
the risk of the change.

## Every rule is eval-backed

A rule enters `canon/doctrine.json` only with:

- an eval of at least 8 cases taken from real failures where possible
  (`evals/doctrine/<rule>.json`), each with a scenario and a gold answer;
- a deterministic decider or guard, scored on **first-try pass rate** (gold
  answers it gets right) and **caught failures** (red records it flags). Both
  must be 100% for the rule to merge;
- an answer format, so the prune check can score a model.

## Prune check: does a newer model still need it?

On `model-released`, `prune <rule> --model <family>` asks the newest model each
scenario twice: with the rule's doc and without it. It needs
`DOCTRINE_MODEL_CMD` (a command that reads the prompt on stdin and prints the
answer), run from a session on an existing subscription; with no adapter the
command exits 2 and the issue stays open, so a missing run is never a pass.

- **delete**: the model scores at least 95% without the rule and no worse than
  with it. Delete the doc text and keep the eval as a regression.
- **rewrite**: the rule adds less than 2 points. Cut it to what still helps.
- **keep**: the rule still lifts the score.

Guards that enforce invariants (security, privacy, money, data) are not pruned
by this check; only the guidance that generates work is.

## How a change ships

- Reversible work (docs, evals, templates, skills) ships as a PR on green.
- A new or tighter gate ships as a ratchet that blocks only new violations
  against a baseline, plus one paydown job that clears the existing debt at
  once. The workforce never stops to pay its own debt.
- New fleet checks qualify in shadow first (`canon/guards.json` mode `shadow`),
  then move to `ratchet`.
- Anything that spends beyond existing plans, goes outbound or is a taste call
  goes to Tim; everything else is decided by asking what a frontier lab would do.

## Failure classes

Stable ids that rules and retros share. Add a class when a retro batch finds one
no id fits.

- `workflow-dependency-skew`: a step runs without files it needs (old checkout,
  hand-written sparse list, app source imported by path).
- `merge-queue-only`: valid alone, red when combined (shared baselines, check
  contracts).
- `hot-shared-registry`: central lists every PR edits.
- `non-convergent-loop`: repair or claim loops without new evidence.
- `draft-abandoned`: drafts that never go ready and age out.
- `duplicate-work`: two agents on one claim.
- `unverified-bulk-action`: batch closes or changes with one blanket reason.
- `contradictory-doctrine`: two rules or a rule and a guard disagree.
- `unowned-red`: a monitor stays red with no owner.
- `serial-layer-discovery`: one-fix-per-PR chases and PRs used as measurement.
- `late-policy-check`: brand, secret or privacy checks that fire after the work.
- `unplaced-tool`: no contract for where a new tool, service or repo lives.
- `protocol-divergence`: our own protocol or format where an open standard that
  frontier labs agree on already covers the job.
- `misallocated-resources`: agents, money, Tim's attention, vendors or
  go-to-market effort spent where another use returns more.
- `stale-bet`: a bet that kept running after its evidence or gate moved.
