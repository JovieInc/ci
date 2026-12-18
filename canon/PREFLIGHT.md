# Pre-flight: check the list before acting on an ask

Applies in full to every JovieInc agent: the coordinator and its threads, Capy
captains and crews, Summer and Rae. Rows: `canon/preflight/`. Matcher:
`lib/preflight.mjs`. Eval: `evals/preflight/asks.json`.

Tim, 2026-12-18: "these should be deterministic pre-flights. You shouldn't just
be sitting there saying, 'Oh, Tim asked for X. Let me go figure out how to do
that.' You should be saying, 'Tim asked for X. Let me check the list of
questions just asked him.'" And: "It should not be a monthly check, because
that violates event based. And it should not be a one off thing."

Why: Tim asked for every Capy captain on Opus. Nobody said up front that an
agent can't switch a captain's model; he found out only when he asked "what's
the catch?".

## When it runs

On every ask, at intake, before any work starts. It is per ask and event-driven;
there is no schedule. Run it from your repo's entry point (Jovie:
`pnpm jovie preflight "<ask>"`, which loads this repo at the ci SHA Jovie pins)
or directly: `node lib/preflight.mjs "<ask>" [--json]`.

## What you do with the result

1. Put every **catch** in your first reply to Tim, before you start. Lead with
   them (simplest first), with **Tim's steps** and the **questions to ask now**.
2. Apply the **prior answers**: Tim already decided these; don't ask again.
3. Respect the **agent limits** and run the **checks**. A `route` of
   `event-registry` means the watch or cadence registers an event source; a
   clock only through the `schedule-registration` guard.
4. Put the receipt line (`Pre-flight <version>`) in your reply or PR. The
   version is a content hash of the rows, so every agent that shows the same
   version loaded the same list.

A reserved match (taste, spend beyond what is bought, outbound, holds) comes
from `canon/automation.json` through `lib/tim-ask.mjs`. The reserved list is
`canon/AUTOMATION.md` and `canon/FLEET-AUTHORITY.md`; this file does not
fork it.

## The rows

| File | One row is |
| --- | --- |
| `ask-kinds.jsonl` | an ask kind: regex `patterns`, the `checks` and `questions` for that kind, and an optional `route` |
| `limits.jsonl` | a known tool or permission limit: the `kinds` it applies to, optional `requires` regex, `limit`, and when `tellTim` is true the `catch` sentence for Tim and `timSteps` |
| `answers.jsonl` | a prior answer or standing rule from Tim: `kinds`, optional `requires`, `date`, his `words` and the `rule` |

Every limit and answer row carries a `source` and an ISO `date`.

## Deterministic first

Kinds match by regex. Limits and answers match when one of their kinds matched
and, if they have `requires`, one of those regexes matches too. Only an ask
that no kind matches goes to a model: `PREFLIGHT_CLASSIFY_CMD` (prompt on
stdin, kind ids on stdout, run on an existing subscription). Unknown ids are
dropped, a failing classifier exits non-zero, and every such ask is logged as a
`preflight-miss` record on stderr (and to `PREFLIGHT_MISS_LOG` when set) so it
becomes a rule.

## Misses ratchet the list

A miss is a catch Tim found later, or an ask no rule matched. Fix it in one PR:

- add or tighten the row (limit, answer or ask kind) with its source and date;
- add the ask as a case in `evals/preflight/asks.json` with what it must yield;
- raise `minEvalCases` in `canon/preflight/manifest.json` to the new count.

`node lib/preflight.mjs eval` must pass every case, every limit must be
expected by at least one case, and the case count may not fall below
`minEvalCases`. A matcher change ships only when it keeps the whole set
passing; the set only grows.

## Check

`test/preflight.test.mjs` in Company Guards Self: rows validate, the eval is
100%, the captain-model case yields its catch, and the version changes with
the rows.
