# Models: always the latest of the family

Canonical for every JovieInc repo and agent. Tim (2026-11-29): "pin all models
to latest. i cant think of a scenario where the latest model isnt better and
cheaper or the same price."

## The rule

1. **Name the family, not the version.** Code, config, workflows and prompts
   say which family they want (`anthropic:opus`, `openai:sol`, `zai:glm-flash`)
   and get its latest member. Use the provider's own latest alias where one
   exists: the Claude Code CLI takes `--model opus|sonnet|haiku|fable`.
2. **One model map per repo.** Where no alias exists, the concrete id lives in
   the repo's one model map and nowhere else (Jovie: `ops/registry/capacity.json`
   `modelFamilies`, read with `scripts/lanes/model_families.py resolve
   anthropic:opus@latest`). Other registries are generated from the map or
   checked against it.
3. **A bump job moves the map.** When a provider lists a newer member of a
   family, a daily job opens the PR that moves the family to it. It merges on
   green like any PR. No feature flag, no approval: this is a correctness call.
4. **Nothing regresses silently.** The bump holds instead of moving when the
   newer member's list price is higher than the current one (input or output),
   and says so in the PR and the repair issue. After a move, the tasks that run
   the family re-run their evals and cost check. A loss beyond noise, or a
   higher cost per successful outcome, rolls the family back to the previous
   member with a dated hold (`model_families.py rollback`). A hold clears itself
   when the price falls or the next member ships.
5. **Same-family successors are adopted by default.** A newer member of the
   family a task already runs does not have to prove a gain. It is adopted
   unless the paired eval shows it worse beyond noise or costlier per success.
   Switching to a different family still needs the gain-beyond-noise rule.
6. **A family is one size tier.** Flash, FlashX, Lite, Mini, Nano, Air, Haiku,
   Pro and the full model are separate families, even from the same provider
   (`zai:glm` and `zai:glm-flash`; `moonshotai:kimi` and `moonshotai:kimi-pro`).
   The latest of a Flash line is the newest Flash, never the newest full model,
   and the bump job never moves a model across tiers (Tim, 2026-11-29: "make
   sure you dont confuse flash and glm"). Moving to another tier is a family
   switch and needs the gain-beyond-noise rule.

## How it fits the usage budget

`canon/AGENT-BUDGET.md` prices outcomes and leaves model choice to agents. This
rule only says which version of the chosen family runs: always the newest one
that is not more expensive. The budget's monthly retune and the per-release
check (rule 5 there) read the same before/after cost per outcome that the
rollback check uses.

## Exceptions

A pin is allowed only where the version is the point: tests and fixtures that
assert a mapping, evals that compare two versions, docs, changelogs, and the
model map itself. The certify judge (`certify/judge/model.mjs`) stays pinned
for now because its receipts are keyed to the judging model; it moves once it
records the resolved model, so a new Opus re-certifies instead of passing
silently. A provider that retires the latest member is handled by the
bump job like any other change.

## Check

`guards/plugins/model-pin.mjs` (company guard `model-pin`, ratchet) counts
versioned model ids per file outside the repo's map and exempt paths, using the
patterns in `canon/models.json`. Today's pins are grandfathered in
`.company-guards/model-pin-baseline.json` and may only shrink; a new pin fails.

A provider retires models (Cloudflare retired a wave of Workers AI ids on
2026-11-20, and a call to one now fails). The map lists them under a `retired`
key, as strings or `{ id, retiredOn }`. The same guard fails any scanned file
that names a retired id, with no allowance, so a workflow default or a fallback
cannot keep pointing at a model that is gone. Tests and fixtures that assert
the retirement are exempt like any other pin.

    node guards/plugins/model-pin.mjs            # check (in a consumer checkout)
    node guards/plugins/model-pin.mjs --update   # lower the baseline after a cleanup
