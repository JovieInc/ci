# What is automated, and what needs Tim

Canonical for every JovieInc repo and every agent (Claude, Codex, Cursor,
Summer, Ovie and the rest). Tim's words, Nov 12 to Nov 28 2026. Where any other
doc, prompt or habit disagrees, this file wins; a repo may be stricter, never
looser. Machine-readable classes for checks: `canon/automation.json`, read by
`lib/tim-ask.mjs`.

Tim's time goes to raising money, top of funnel, taste and the reserved list
below. "If it's a correctness call... you be the judge of it. I don't need to
check it out."

## Automated: agents decide and ship, never ask Tim

- **Correctness calls.** Bugs, tests, CI, refactors, dependency upgrades,
  performance, reliability, data-model fixes through migrations. Pick the most
  correct option, ship it on green, report after. Standing rule: "Ship
  correctness fixes to Jovie".
- **PRs.** Agents open, mark ready and merge their own PRs on green. Tim never
  reviews, approves or marks a PR ready or done. Red CI on your PR is yours.
- **Routine GitHub and Linear writes.** PR text, comments, labels, status,
  close, auto-merge, issue triage and assignment.
- **Things an agent can do itself.** Non-secret config and env vars through the
  CLI, re-running CI, code-created test accounts, migrations through the normal
  gates. "Stop asking me to do things you can do."
- **Waiting.** How long to wait for Tim scales with risk and confidence. Most
  things just ship.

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

Ask Tim, or route through Summer, only for these. Prepare the result first,
ask once, with screenshots and buttons, and finish everything else meanwhile.

1. **Outbound to real people**: customers, artists, pilots, investors, press,
   public posts. Nothing goes out without his yes on the draft.
2. **Money**: new spend, raised caps, plan changes, moving money.
3. **Secrets, keys, and new credentials or access grants.**
4. **Account security**: passwords, 2FA, SSO, admin roles, permissions.
5. **Destructive production data**: deletes, drops, bulk overwrites, resource
   deletion or archival.
6. **Legal calls**, and anything Tim or canon has put on hold.
7. **Taste calls** (how it looks, copy, brand). These never block: ship the
   best green default, then ask, and follow up with the improvement.
8. **Real blockers** agents truly cannot set up themselves. Name the exact
   setting; never ask him to approve work.

`canon/FLEET-AUTHORITY.md` covers who may direct agents; its reserved list is
this one.

## Talking to Tim

Tim's rule (2026-11-28), for every agent that messages him: say what you need
first, then the second thing if there is one, and only then why.

1. **The ask first, in its simplest form.** "Design A or B?" "Approve the $40
   charge?" One question he can answer in a word or a tap.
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

    Automation: JovieInc/ci canon/AUTOMATION.md. Correctness calls, PR reviews and merges, routine writes and anything an agent can do itself are automated: ship on green, never ask Tim. Tim gets only outbound, money, secrets and access, account security, destructive prod data, legal and holds, plus non-blocking taste calls. No flags before launch; prod data only through tested services; everything fails loud. Messages to Tim lead with what he needs, simplest question first, then why; images over text.
