# Resource-allocation audit

Status: applies in full. Owner: the Strategy captain (Linear JOV-17545). Rule
in the doctrine loop (`canon/doctrine.json`, id `allocation-audit`). Router and
call check: `scripts/allocation-audit.mjs`. Eval:
`evals/doctrine/allocation-audit.json`.

Tim, Dec 18 2026: "are we making all the right bets right now, and are we
allocating our resources in the most effective manner possible? ... everything
that we do is simply a resource allocation game ... we have to borrow
intelligence. Because we only have one person ... The intelligence of one
person is capped."

## What it audits

Every place a resource goes: agents and captains (which lanes get seats, which
model), money (subscriptions, credits, vendors, ads), Tim's attention, vendors
versus AI, and go-to-market effort versus building. Inputs are the live
sources, never memory: the run ledger, cost tracking (one price table), metric
gates, the competitor registry, the business-model grader, open PRs and the
Tasks page.

## When it runs (events, never a timer)

| Event | Emitted by |
| --- | --- |
| `model-released` | model-map bump (capacity.json) |
| `spend-changed` | a cost line crosses its budget, a credit nears expiry, a subscription starts or ends |
| `gate-changed` | a metric gate passes or fails (release loop, captain metrics) |
| `competitor-registered` | an entry or observation lands in the competitor registry |
| `standard-released` | a new open standard or a second lab adopting one |
| `retro-batch` | a batch of retros or postmortems |

## Borrowed intelligence

One person's judgment is capped, so each run gets independent reads:

- At least two frontier models in rotation as separate auditors on the same
  inputs (included usage only). Where they disagree, the call says so.
- The YC agent (free; Tim's account; agents never handle its credentials).
- The business-model decision tree and grader, and the competitor registry,
  for bets and pricing. Incumbent choices are evidence, never a verdict.
- The doctrine loop's failure classes, for where ops time leaks.

## Output: at most five ranked calls

Each call is a re-allocation (`shift`, `start`, `stop`, `keep`) of one resource,
with sourced and dated evidence, the metric it should move and by how much, the
monthly cost (0 inside included limits), the cheapest test and an exit plan
(length plus end event). `scripts/allocation-audit.mjs` rejects a call that is
missing any of these and ranks the rest by gain per dollar.

Routing (`decide`):

- `drop`: no evidence. A hunch is not a call.
- `tim-inbox`: spends past included limits, reaches real people, is a taste
  call, or cancels a paid service. It goes to Tim's Ovie inbox as one card.
- `ship`: a correctness call inside what is already paid for. The owning
  captain ships it; nobody asks Tim.

## One owner, no parallel loop

The Strategy captain already owns strategic planning, the competitor registry,
the business-model eval and model rotation, so it owns this audit. The doctrine
loop supplies the events and the eval harness; it does not run a second
controller. Ops and code findings that belong to another captain go out as
`captain=<owner>` issues.
