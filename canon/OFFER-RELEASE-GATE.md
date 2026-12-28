# Offer release gate

Applies in full to every JovieInc repo and every offer experiment. Decider and
checks: `scripts/offer-gate.mjs`. Eval: `evals/doctrine/offer-release-gate.json`.

Tim, 2026-12-19, on the first offer experiment: "we should do it. But hold it on
make sure that the, we sort of, a strict release date for certifying that whole
flow first." And: "make this how we do it all the time."

## The rules

1. **Build it now.** Each offer experiment (landing page, offer, outreach
   drafts) is built as soon as it starts. Nothing waits for certification to
   start building.
2. **Release waits for the whole flow.** Public release (the landing page going
   live, ads, outreach going out) holds until the whole flow the offer depends
   on passes certification end to end: every step from first visit to the
   customer getting what they paid for, as one certified walk.
3. **The date is set at the start and enforced.** The experiment record carries
   `certifyBy` from the day it starts. Missing it is a failure: it opens one
   repair job on the flow, never a silent slip. A new date needs a recorded
   reason.
4. **Outreach stays drafts.** Certified or not, outreach to real people goes out
   only on Tim's yes (`canon/AUTOMATION.md`).

Each experiment also carries its exit plan: a length and the end event that
triggers the next call.

Ratchet: applies to experiments started from 2026-12-19; records before it are
not reopened.
