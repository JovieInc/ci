# Build where the industry accelerates us

Applies in full to every JovieInc repo. It extends the tooling rule in
`canon/AUTOMATION.md` ("Tooling choices") to every dependency. Decider and
checks: `scripts/dependency-choice.mjs`. PR check: guard `dependency-velocity`.
Eval: `evals/doctrine/build-where-accelerated.json`.

Tim, 2026-12-19: "we should be under the ethos of like trying to build where
the industry accelerates us." And: "if a human doesn't show up to work that
day, we still benefit from the learnings of the tech world." Our work runs in packets: code in PRs, marketing
and creative as generated assets, now sales runs. A library's latency is paid
on every packet. A 5 s warm-up cut to 5 ms on each outreach run means more
customers reached every day.

## The rules

1. **Pick dependencies that are moving.** Before adding one, check it is
   maintained and moving fast: last release date and recent release or commit
   activity, written in the PR (`Velocity: <name> <last release>, <activity>`).
   An unmaintained or slow-moving pick needs a named reason.
2. **Measure each step.** Each step in an agent pipeline records its per-run
   latency, so a slow library shows up as a number.
3. **Trial new developer tools; switch on evidence.** New is a reason to try
   it, not to wait. For a candidate drop-in (including a Rust or Go port), run
   a time-boxed trial on real work alongside today's tool, even if the
   candidate is pre-alpha. If it wins and covers what we use, switch under
   rule 8 and `canon/FLIP-THE-SWITCH.md`. Keep today's tool in required checks
   until the candidate matches it, including on planted faults; never weaken
   a check.
4. **No incumbency bias.** "We already have it" or "we know it" is never the
   reason to keep a slower or worse tool. Keep one only for a reason you can
   name, such as a missing feature or a correctness gap.
5. **Compound quality, not only speed.** Tim: "the more and more of our company
   that is closed loop and human out of the friction... the faster we're going
   to grow." Improving our verification system surfaced 460+ signup issues
   nobody set out to fix. Every function run by agents (engineering, sales,
   marketing, creative, ops) runs as a loop: evals, RSI (failures become eval
   cases; promote only what beats the baseline), memory, and the freshest data
   and techniques. Humans stay only on taste and the reserved list.
6. **Frontier watch, on events.** When a new technique, tool or library lands
   that could beat ours (the native TypeScript checker for verification, say),
   it enters the registry for its area as an event. For developer tools, new
   is a reason to try it, not to wait: tie it to a step we already run and have
   timed, then trial it under rule 3. No timed step means record the candidate
   and stop. On Jovie, follow [the tool-trial rules](https://linear.app/jovie/issue/JOV-10090),
   including yielding to signup, checkout and launch work on Gem. No timers.
7. **Dependencies upgrade themselves.** Every repo runs the company auto-update
   policy (`canon/update-policy.json`, guard `auto-update`): latest stable after
   its compatibility checks, security patches in their fast lane. If nobody
   shows up to work, we still get the industry's improvements.

8. **Balance switches against revenue work by payback.** Tim, 2026-12-19:
   don't let tooling "hijack the roadmap... instead of shipping a fucking,
   product that actually makes money", and don't "shove every single tooling
   change into the backlog so we spend a year working with an inferior tech
   stack". Both are failures. Every candidate switch gets a payback score:
   weeks = (migration cost + risk buffer) / (projected speedup x hours of
   planned work per week through that step), using the per-step timing from
   rule 2.
   - Cheap and bounded (a day or less), or it unblocks revenue work: switch now.
   - Pays back within 4 weeks, and within the planned horizon: schedule it now,
     even when large, on its own lane beside revenue work.
   - Slower payback: it waits behind revenue priorities.
   - No candidate sits unscored. Each benchmark or frontier-watch event
     (rule 6) rescores the backlog.

9. **Tech credit: park for the next model, inside limits.** Boris Cherny
   (Anthropic, Claude Code, X, 2026-12-17) calls it tech credit, the opposite of
   tech debt: some work gets much cheaper with the next model, so waiting can
   beat building now. His test for when: "Just test it with today's model and
   see how it works."
   - First probe it with today's best model, time-boxed. If it lands, ship it.
   - Park only when the probe failed or cost far more than planned, the work is
     off the revenue path and blocks no revenue work, it is not a verified win
     (`canon/FLIP-THE-SWITCH.md`), and its value does not decay while it waits.
   - A parked item waits on the `model-released` event, never a timer: re-probe
     on each release. After two releases without a fit, re-decide it with rule 8.
   - Offer experiments, golden-path fixes and anything on the revenue path are
     never parked.

10. **Move fast: the fastest implementation by default.** Tim, 2026-12-21:
   "company-wide, like, mandate move fucking fast"; "rather than shipping
   something, on TypeScript for 180 seconds, it's worth it to spend the extra
   20% of time to find the fucking Go or Rust port, that does it in 6 seconds."
   - Anything that runs repeatedly (a CI step, an agent pipeline step, a script
     run per PR or per packet) uses the fastest implementation that covers what
     we need, benchmarked on our work (`Implementation: <name> <ms per run>`).
   - Before shipping a slow one, spend up to 20% of its build time looking for a
     native port (Go, Rust, a compiled tool). Past that budget, ship the fastest
     found and put the step on frontier watch (rule 6).
   - A one-off run needs no search.
   - Moving fast never means skipping required checks, and never pausing work:
     reprioritize instead, and run independent lanes in parallel.

A new paid plan is still spend (`canon/SPEND-ASKS.md`).

Ratchet: the checks apply to new choices and PRs only.
