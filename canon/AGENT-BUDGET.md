# Agent usage budget

Canonical for every agent loop (Claude threads, routines, Codex, Summer, Ovie).
Tim (2026-11-29): "is there a way we can codify policy on this so we keep cost
optimized but not overly restrict future models that might be hindered by
overly strict garurdrails?" So this is budgets and outcomes, not hard caps.
Numbers live in `canon/agent-budget.json`; `lib/agent-budget.mjs` reads them.

## The rules

1. **Every loop has a budget and an outcome.** A loop is a thread or routine
   that runs longer than a day. It gets a soft weekly share of fleet usage
   (`defaultWeeklyShare`, or its own entry in `budgets`) and an outcome it
   counts: merged PRs, certified checks, shipped pages. What we manage is cost
   per shipped outcome, not raw tokens.
2. **Thresholds scale with the model.** Restart from notes when a session's
   context passes `restartFraction` of its own context window, not a fixed
   token count. Cost is read from each session's own usage, so a new model with
   a bigger window or a lower price moves the limits by itself.
3. **Soft, never a kill.** Past the restart fraction: write `HANDOFF.md` (under
   `handoffMaxBytes`) in the task's notes folder, end at the next natural stop,
   and continue in a fresh session on the same thread. Over its share: a loop
   whose cost per outcome is at or below the fleet median keeps the extra
   budget (`over-share-claimed`); otherwise it gets a review: restart, smaller
   steps or a slower cadence (`over-share-review`). Nothing stops a turn
   mid-change or work Tim is waiting on.
   **Hard ceiling per session (Tim, 2026-12-06):** past 300K context tokens
   or $20 cumulative, whichever comes first, a session writes its handoff and
   stops for a fresh one. It is enforced by the Stop hook in
   JovieInc/Jovie `.claude/hooks/session-budget.mjs`; the numbers live only in
   its `session-budget.json`. The hook alerts once on JOV-16737 and asks once
   more at 2x, at most once per tier per session. It still finishes the change
   in hand before stopping. The fresh session starts from the handoff, not
   from carried history, so it starts well under the ceiling.
4. **Wakes carry work.** Subscribe to PR and CI activity only for PRs you own
   and still need. A PR you only wait on (someone else's fix, a size fix on
   main) goes in your notes as the trigger, not a subscription. A wake that ends
   with nothing to do is counted as waste (`noop-wakes`).
5. **Retune by measurement.** Monthly and on each new model release, compare
   cost per outcome before and after, then change `canon/agent-budget.json`,
   not this file. Record the date in `lastTuned`. The hard per-session ceiling
   is the one exception: change it in the Jovie hook's `session-budget.json`.

## What this does not limit

Model choice, reasoning effort, tool calls, subagents and run length stay the
agent's call. Use the strongest model and the deepest effort the outcome needs;
a long run that keeps shipping is not waste. The policy only prices the result.

## HANDOFF.md

The shared copy is the `## Handoff v1` section of the Linear issue
([HANDOFF.md](HANDOFF.md)), so Codex and Summer can resume it too. For a fresh session that has only this file: the goal in Tim's words, the state
of each step, every open PR (repo, number, branch, what it waits on, whether to
resubscribe), Tim's rules and limits for the task, decisions and why, what was
ruled out, and the exact next step with its trigger.

## Measure

For each completed run, attach `runCost(inferenceUsd, externalHits)` from
`lib/run-cost.mjs` as `cost` on the existing receipt. Use the run's inference
delta and one `{provider, unit, count, mocked}` entry per usage group, including
retries. Never include credentials, URLs or payloads. For a loop snapshot,
pass the window's hits once as `externalHits` alongside the lifetime inference
counters. Legacy snapshots without hits retain inference-only accounting.

`canon/api-prices.json` lists marginal USD equivalents, not cash charges.
Count overage units only where applicable, normalize Capy hours by RAM / 4 GB,
and treat Resend's bucket rate as a per-email estimate. Unknown prices leave
`totalUsd` null; `knownUsd` is a lower bound. Check `withinGoalBudget` with
the current UTC day's receipts and proposed cost before admitting goal work
under the daily dollar cap. Serialize admissions including outstanding reservations.
Compare a closed month's records with matching variable ledger charges only
using `monthlyDrift`; file one fix per provider and month when `needsFix` is
true. Missing comparable billing data is not evidence of zero drift.

A routine gathers one snapshot per run (session id, title, context used and
window, lifetime cost, cost at window start, outcomes, wakes, no-op wakes) and
reports per-loop spend:

    node lib/agent-budget.mjs report snapshot.json          # summary lines
    node lib/agent-budget.mjs report snapshot.json --json   # full report

The report flags `restart-from-notes`, `over-share-review`,
`over-share-claimed`, `noop-wakes` and `no-outcome-metric`. It exits 2 only on
a malformed snapshot, so a bad collector fails loud while a busy week never
blocks work.

## Tuning log

- 2026-11-29: `restartFraction` 0.4 to 0.7. Measured: a session restarted from
  its handoff starts at about half its window (250K to 270K of 500K) because
  recent history is carried in, so restarting below 0.7 buys little. Per-step
  re-reads and no-op wakes are the bigger lever.
- 2026-12-06: added the hard per-session ceiling above after a Pen session ran
  to about $520 unnoticed. Ship now: 300K or $20. Re-evaluate when: the hook's
  ledger shows a week of crossings. Then: raise the dollar line if most
  crossings are productive sessions, lower it if they are idle re-reads.
