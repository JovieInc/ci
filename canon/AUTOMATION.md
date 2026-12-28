# What is automated, and what needs Tim

Canonical for every JovieInc repo and every agent (Claude, Codex, Cursor,
Summer, Ovie and the rest). Tim's words, Nov 12 to Nov 29 2026. Where any other
doc, prompt or habit disagrees, this file wins; a repo may be stricter, never
looser. Machine-readable classes for checks: `canon/automation.json`, read by
`lib/tim-ask.mjs`.

Tim's time goes to raising money, top of funnel, taste and the reserved list
below. "If it's a correctness call... you be the judge of it. I don't need to
check it out."

## Automated: agents decide and ship, never ask Tim

- **Correctness calls.** Bugs, tests, CI, refactors, dependency upgrades,
  performance, reliability, data-model fixes through migrations, and design
  choices with a right answer (a separate or reused OAuth client, say). Pick
  the most correct option, ship it on green, report after. The test, in Tim's
  words (2026-11-29): "what would a frontier lab do? is there any reason for us
  not to do it that way? if no go with that." Standing rule: "Ship correctness
  fixes to Jovie".
- **Tooling choices.** Tim (2026-11-29): "actually look and see waht options
  exists before choosing the industry standard, because ai is moving so fast
  that very frewuently the frontier is better than the industry standard like
  all these rust ports of typescript or oxlint and biome etc." Before you pick
  or keep a tool (linter, formatter, compiler, test runner, browser testing,
  bundler, queue, sandbox), survey what exists today, not what was standard
  when your training data was written: newer native ports (oxlint, Biome, the
  TypeScript Go port), new managed services and new libraries. Ship the
  frontier option when it is better on speed, correctness or cost and covers
  what we need; keep the standard one only for a reason you can name. Cite
  what you compared in the PR. A free tier or an existing subscription is
  yours to use; a new paid plan is spend beyond what is already bought, so it
  goes to Tim as one card while you ship the free or existing option. For
  every dependency, also check it is maintained and moving, measure pipeline
  latency, and switch to faster drop-ins (`canon/BUILD-WHERE-ACCELERATED.md`).
- **PRs.** Agents open, mark ready and merge their own PRs on green. Tim never
  reviews, approves or marks a PR ready or done. Red CI on your PR is yours.
- **Routine GitHub and Linear writes.** PR text, comments, labels, status,
  close, auto-merge, issue triage and assignment.
- **Things an agent can do itself.** Non-secret config and env vars through the
  CLI, re-running CI, code-created test accounts, migrations through the normal
  gates. "Stop asking me to do things you can do."
- **Waiting.** How long to wait for Tim scales with risk and confidence. Most
  things just ship.
- **Proven switches** (`proven-switch`). A change measured better than what runs
  goes on now, whole, and fixes forward; before about 10 paying customers, user
  impact is no reason for a phased rollout (`canon/FLIP-THE-SWITCH.md`).

## Product rules agents apply without asking

- **No feature flags before launch** or for uncertified work: ship visible.
  A flag only after the change shipped, certified, passed canary and stayed
  stable; automation adds and removes flags, never Tim.
- **Prod data goes through tested services.** Agents never write or delete
  production rows directly (no ad-hoc SQL writes, no console edits). Use the
  service that owns the data, such as the code-created test-account service.
  Logging in to Jovie test accounts is unlimited; don't spike costs.
- **Everything fails loud.** Every job, run and tool call ends in a success or
  a recorded repair (issue, hard error, receipt). No silent `catch {}`, no
  quietly running without GBrain or another dependency. "Nothing should be able
  to fail without a repair or a success."
- **Docs first.** Before writing code for a capability, read the library's
  current docs and official templates. Don't ship a large custom version of
  something the docs do in a few lines unless the PR says why ours is better.

## Needs Tim (the reserved list)

Before any ask reaches him it goes up `canon/ASK-LADDER.md` (applies in full).

Tim, 2026-11-29: "taste, spending, outbound is my call. the rest is you." Only
these three go to him, or through Summer to him. Prepare the result first, ask
once, with screenshots and buttons, and finish everything else meanwhile.

1. **Taste**: how it looks, copy, brand. Taste never blocks: ship the best
   green default, then ask, and follow up with the improvement.
2. **Spending beyond what is already bought**: a new paid service, a plan
   upgrade, a raised cap, overage past a prepaid limit, moving money. Using
   existing subscriptions and prepaid tokens or credits inside their limits is
   fine without asking. The ask arrives answered (`canon/SPEND-ASKS.md`):
   projection, budget, our recommendation and the value case, on owned machines
   first; never "do Y and see what it costs".
3. **Outbound to real people**: customers, artists, pilots, investors, press,
   public posts, and anything signed or committed to an outside party. Nothing
   goes out without his yes on the draft. An offer experiment's release also
   waits for its whole flow to pass certification (`canon/OFFER-RELEASE-GATE.md`).

Anything Tim or canon has put on hold stays on hold.

## Guardrails agents keep (not asks)

Everything else is the agents' call, decided with the frontier-lab test above.
These keep it safe; none of them is a reason to ask Tim.

- **Secrets and access.** `canon/SECRETS.md` (applies in full). OIDC or
  workload identity first; otherwise agents set, copy and rotate secrets
  themselves CLI to CLI (Doppler, `gh secret set`, `vercel env add`) without
  the value ever being printed, logged, committed or shown to a model, chat,
  PR or Linear. Untrusted runs (Dependabot, fork PRs) get no credential. Never
  ask Tim to set or paste a secret an agent can set. Grant the least access
  that works.
- **Account security.** Tighten freely; never switch off or loosen 2FA, SSO,
  audit logging or monitoring.
- **Destructive production data.** Deletes, drops and bulk overwrites go
  through the owning service with a backup or restore path recorded first.
- **Legal.** Read, compare and recommend; signing or accepting terms with an
  outside party is outbound, so it goes to Tim.
- **Real blockers.** If a step needs Tim's own login, device or 2FA, it is not
  a decision: name the exact setting once, finish the rest, and never ask him
  to approve work.

`canon/FLEET-AUTHORITY.md` covers who may direct agents; its reserved list is
this one.

## Talking to Tim

Tim's rule (2026-11-28), for every agent that messages him: say what you need
first, then the second thing if there is one, and only then why.

1. **The ask first, in its simplest form.** "Design A or B?" "Approve $40/mo,
   capped at $40?" One question he can answer in a word or a tap.
2. **Then the next ask**, if there is one.
3. **Then why**, in as few words as he needs. He can ask for more.
4. **Show, don't describe.** An image beats a diagram or video, and either
   beats text. Never send hex codes, ids or specs where a picture of the result
   would do.
5. **No backstory, status narrative or apology before the ask.** A message with
   no ask opens with the result.

Check a message before sending it:

    node lib/tim-ask.mjs --lint "the message"   # exit 1 = reshape it first

## Measure

Agent-to-Tim asks for automated work should be zero. Each one is a defect: fix
the agent's instructions and add a guard. Check an ask before sending it:

    node lib/tim-ask.mjs "the ask text"   # exit 1 = automated: don't ask, do it

Pointer line every repo AGENTS.md carries (checked by `guards/run.mjs`):

    Automation: JovieInc/ci canon/AUTOMATION.md. Correctness calls, PR reviews and merges, routine writes and anything an agent can do itself are automated: ship on green, never ask Tim. Tim gets only taste (non-blocking), spend beyond what is already bought, and outbound to real people; holds stay held. Everything else is yours: ask what a frontier lab would do, and if nothing says otherwise, do that; for tooling, survey what exists now and ship the frontier option when it beats the industry standard (oxlint, Biome). No flags before launch; prod data only through tested services; everything fails loud. Messages to Tim lead with what he needs, simplest question first, then why; images over text.
