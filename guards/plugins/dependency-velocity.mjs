// Company guard: build where the industry accelerates us
// (canon/BUILD-WHERE-ACCELERATED.md). A PR body that adds a dependency
// (`Dependency-Add: <name>`) carries `Velocity: <name> <last release>,
// <activity>`, and a PR never keeps a slower tool because we already have it.
// Shadow in canon/guards.json: findings are warnings while it qualifies. It
// reads only the PR body, so it applies to new PRs only (a ratchet by nature).
// Outside a pull request (no PR_BODY) there is nothing to check.
import { dependencyTextGaps } from '../../scripts/dependency-choice.mjs';

export const name = 'dependency-velocity';

export async function run({ body = process.env.PR_BODY } = {}) {
  if (!body) return { fails: [] };
  return { fails: dependencyTextGaps(body) };
}
