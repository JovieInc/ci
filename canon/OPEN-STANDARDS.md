# Open standards first

Status: applies in full. Registry: `canon/open-standards.json`. Pre-flight:
`node scripts/open-standards.mjs check --area <area>`. Eval:
`evals/doctrine/open-standards.json`, run by the doctrine loop
(`canon/DOCTRINE-LOOP.md`).

Tim, Dec 18 2026: "we want to look at the ones where like you know there's a
consensus among at least a couple of the major frontier players. And make sure
that we're not building something that would contradict it. Or go against it,
or supersede it ... When we don't need to."

## The rule

Wherever an open standard covers agent-facing work (tools, agent UI, skills,
repo instructions, agent-to-agent, commerce, payments, and whatever comes
next), and at least two frontier labs author or ship it, we build on it. We
never ship our own protocol, format or API that contradicts, competes with or
supersedes it, unless the standard cannot do what we need and the exception is
recorded.

| Registry status | Meaning | What we do |
| --- | --- | --- |
| `adopted` | 2+ frontier labs author or ship it | Build on it. Our own protocol here is a violation. |
| `contested` | Rival standards, one lab each | Thin adapter over the rivals, picked per surface. Our own protocol here is a violation. |
| `watch` | One lab or none | Context, not a bar. Don't build something that would fight it. |
| (no entry) | Nothing covers the area | Free to design; if something is emerging, add it first. |

Frontier labs for this count are the ones listed in `frontierLabs` in the
registry. Each lab's role needs a public evidence link; the registry check fails
an `adopted` entry with fewer than two.

## Pre-flight (before any agent-facing interface is designed)

1. Name the area (`agent-tools`, `agent-ui`, `agent-skills`,
   `agent-instructions`, `agent-to-agent`, `agent-commerce`, `agent-payments`).
2. Run `node scripts/open-standards.mjs check --area <area>`; add `--own` when
   the design defines its own protocol or format. A `violation` exits 1.
3. Build on what it prints. The placement contract (`canon/PLACEMENT.md`)
   points here for every agent-facing unit.

## Exceptions ("unless we truly need to")

An exception is allowed when the standard cannot do the job (for example a
2 GB binary transfer the protocol has no primitive for). It needs, in the PR
body: what the standard cannot do, the owner, the smallest extension that fills
the gap, and an upstream issue or proposal filed with the standard. Prefer an
extension point the standard already offers over a parallel protocol.

## Keeping the registry current (events, never a timer)

- `standard-released`: a repository_dispatch (or a PR) when a standard appears
  or a second lab adopts one. The doctrine loop opens the work item: update the
  entry with evidence, list the areas it touches, and file a `captain=<owner>`
  issue for each interface that now contradicts an adopted standard.
- `model-released`: the loop re-runs the eval with and without this doc.
- A pre-flight that meets a standard not in the registry adds it in the same PR.

## First registry (Dec 18 2026)

- Adopted: MCP (agent tools), MCP Apps (agent UI), Agent Skills (skills),
  AGENTS.md (repo instructions), A2A (agent to agent).
- Contested: ACP (OpenAI and Stripe) and UCP (Google and Shopify) for agent
  commerce. We use an adapter, never our own checkout protocol.
- Watch: AP2 for agent payments (one lab).
