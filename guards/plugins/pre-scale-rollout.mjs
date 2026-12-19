// Company guard: a PR body that plans a phased rollout or leaves a verified
// win switched off (canon/FLIP-THE-SWITCH.md). Before about 10 paying
// customers, user impact is no reason to go slow: a phased plan must name the
// real paying customers at risk (`Users at risk: <n>`, n >= 10).
// Shadow in canon/guards.json: findings are warnings while it qualifies. It
// reads only the PR body, so it applies to new PRs only (a ratchet by nature).
// Outside a pull request (no PR_BODY) there is nothing to check.
import { rolloutTextGaps } from '../../scripts/flip-the-switch.mjs';

export const name = 'pre-scale-rollout';

export async function run({ body = process.env.PR_BODY } = {}) {
  if (!body) return { fails: [] };
  const stripped = body.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  return { fails: rolloutTextGaps(stripped) };
}
