# Flip the switch

Applies in full to every JovieInc repo. Decider and checks: `scripts/flip-the-switch.mjs`.
PR check: guard `pre-scale-rollout`. Eval: `evals/doctrine/flip-the-switch.json`.

Tim, 2026-12-19: "once we confirm that it's superior to the thing we have, just
fucking flip the switch." And: "anytime a decision is being made based on the
impact to users, we have to actually look at who are the users."

## The rules

1. **A proven win goes on now.** Once a change is measured better than what we
   run (a build cache, a faster typechecker), turn it on. Don't wait for anyone
   and don't ask Tim; fix forward if it breaks. A verified win left switched off
   is a failure.
2. **Before about 10 paying customers, user impact is not a reason to go slow.**
   No slow rollouts, many-PR phased crossovers or gradual exposure to protect
   users. A plan that cites impact to users first checks who the users are:
   today that is Tim's founder account plus bot and test accounts. Moderate risk
   is fine when the change materially improves the product or moves revenue
   faster: ship it whole and fix forward. Breaking our own CI for a few hours is
   still faster than waiting.

From 10 paying customers, a phased rollout is fine when it protects those
customers, and the plan names them.

A proven win that is a toggle or a small drop-in goes on now. A larger
migration still waits behind revenue work (`canon/BUILD-WHERE-ACCELERATED.md`,
rule 8).

Nothing here loosens outbound to customers, production data, spending or
security; those keep their own rules (`canon/AUTOMATION.md`).

Ratchet: the checks apply to new plans and PRs only.
