# Spend asks

Applies in full to every JovieInc repo. Decider and checks: `scripts/spend-ask.mjs`.
Message check: `node lib/tim-ask.mjs --lint "the ask"`. Eval: `evals/doctrine/spend-ask.json`.

Tim, 2026-12-19: "make that company wide because we're very bad at that." The
failure: an agent projected about $1,000, then asked "should we do Y and see
what it costs" without a budget or its own call on whether it was worth it.

## The rule

1. **Project first, run on what we own.** Project usage and cost before anything
   else. Run on machines we already own (Tim's Linux box and Macs) until a
   metric shows renting or buying is affordable and pays for itself. Only then
   rent, and scale from there.
2. **Every spend ask to Tim arrives answered.** It carries:
   - **projection**: expected usage and cost, with the period (per month, one-time);
   - **budget**: the cap we hold it to, and what happens at the cap;
   - **recommendation**: our call, yes or no;
   - **value case**: what it buys, e.g. critical infra that 10x's shipping or
     reaches PMF faster, so it is probably worth the cost.

   Never "do Y and see what it costs". Spending inside what is already bought
   is not an ask (`canon/AUTOMATION.md`).
3. **Autonomy is earned per class.** Tim: "things that need me should earn their
   autonomy." Each spend ask records its class, our recommendation and his
   answer. When a class meets the bar in `canon/spend-autonomy.json` (enough
   decided asks, our call matching his), send him one thumbs up or down to stop
   asking on that class. Up: the class moves to `autonomous` there, inside its
   budget. Down: he critiques, the critique becomes eval cases, and the loop
   continues. Until he approves a class, spend beyond existing plans needs his
   explicit yes.

Ratchet: the checks apply to new asks only; asks already sent are not reopened.
