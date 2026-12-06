# Handoff

Canonical for every agent (Claude threads, Codex, Summer, Ovie). Goal: any
agent can pick up any unfinished piece of work cold, so work keeps moving when
one model's usage runs out. Tim (2026-12-05): "how do we get other agents
working as well as you so when u inevitably run out of usage today or tomorrow
we keep moving"; plan approved: "Set up the backup plan".

## Where it lives

The handoff is a `## Handoff v1` section in the **Linear issue description**,
updated in place (patch, never a new comment per stop). Linear is the one place
every agent can read: Summer dispatches from it, Codex gets the description in
its work order, Claude reads it with the Linear tools. A notes file
(`/mnt/project-files/.task-notes/...`, `HANDOFF.md` from
[AGENT-BUDGET.md](AGENT-BUDGET.md)) may mirror it, but only Claude can read
those, so it is never the only copy. Work with no issue gets one before the
first handoff.

## When

At every stop that leaves work open: waiting on CI, on a person, on another
PR, at a context restart, or when the agent's usage is about to run out. A
stop with nothing open closes the issue instead.

## Shape

```
## Handoff v1
- Goal: <the outcome, in the requester's words where public-safe>
- Owner: <any | codex | claude | summer | tim>
- Next: <the exact next step>
- Trigger: <the event that starts it: now, PR merged, CI green, date>
- Updated: <ISO time> by <agent>
### State
<one line per step: done, in flight, open>
### Open PRs
<repo#number (branch): what it waits on> or "none"
### Rules
<limits the requester set for this work, quoted> or "none"
### Decisions
<what was decided and why; what was ruled out>
```

`Owner: any` (or `codex`) plus the `agent-ready` label puts the issue in
Summer's pool; Summer dispatches it to Codex by event, no polling. Use
`claude` only for work Codex has failed or that needs taste judgment the
critic cannot give yet, and `tim` only for taste, spend or outbound calls.

## Limits

Under `handoffMaxBytes` from [agent-budget.json](agent-budget.json). No
secrets, tokens, sign-in links, private customer data or Tim's private
imagery notes: the issue is shared with every agent. Point at private notes
by path instead.

## Check

    node lib/handoff.mjs check <file|->     # exits 1 with the problems found

`extractHandoff(description)` pulls the section out of an issue description;
`checkHandoff(text)` returns the problems (empty means it is resumable).
