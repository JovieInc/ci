# Ask ladder

Applies in full to every JovieInc repo. Decider and check: `scripts/ask-ladder.mjs`.
Eval: `evals/doctrine/ask-ladder.json`.

Tim, 2026-12-27: a stuck agent goes up a ladder, with more context and then a
more capable model, and he sees only what matters. The failure: agents stopped
at the first wall and filed a question for him, or stopped and told nobody.

## The steps

1. **Same agent, more context.** Read what is missing (logs, the code around
   it, earlier attempts, current docs) and try once more.
2. **A stronger or different model.** Hand over the notes, not only the task.
   Use a model our plans already serve; this step never buys anything.
3. **The YC agent**, for business, conversion, pricing-model and honest-wording
   calls. Ask where it fails and why. Send nothing private. Its answer is
   advice an agent acts on, never Tim's approval.
4. **Tim**, only for his calls: taste, spending beyond what is bought, outbound,
   and steps only he can do (his own sign-in, a signature or legal step, a
   deletion that can't be undone).

Go straight to step 4 for his calls, with the result ready to pick. Everything
else stops at step 3. If steps 1 and 2 both fail on a correctness problem, hand
it to the owning captain with the notes; it is never a question for Tim.

## What each step carries

Every step up passes on what was tried, what came back and why that failed. A
step with no new evidence is a retry, not a step.

A question filed for Tim (Linear `tim-action-required`, an Ovie card) has two
lines besides `Options:`:

    Tried: design rules pass, two versions compared, no clear winner
    Why you: taste

Check it before filing:

    node scripts/ask-ladder.mjs lint "the ask text"   # exit 1 = not ready for Tim

## What the ladder never does

- It never goes around a check. When a required check, a security control or an
  access rule says no, fix the work. A stronger model gets no more permission
  than the agent that asked.
- It never approves on Tim's behalf. An agent's answer settles agent calls only.

Ratchet: the two lines apply to asks filed from now on. Asks already open are
gone through once, and each one a lower step can settle is settled there.
