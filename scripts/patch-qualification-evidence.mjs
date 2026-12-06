const fullSha = /^[0-9a-f]{40}$/;
const number = /^[1-9]\d*$/;
const repoName = /^[a-z0-9][a-z0-9-]*\/(?!\.{1,2}$)[\w.-]+$/i;
export const qualificationSchema = 'patched-qualification/v2';
const repository = 'JovieInc/ci';
const workflowPath = '.github/workflows/patched-dependency-updates.yml';

export function qualifierProvenance(sha) {
  if (typeof sha !== 'string' || !fullSha.test(sha)) throw new Error('Invalid qualification workflow revision');
  return { repository, workflowPath, sha };
}

export async function verifyQualificationRun(receipt, { repo, base, runId, attempt, approvedSha, token, fetchImpl = fetch }) {
  const qualifier = qualifierProvenance(approvedSha);
  if (!repoName.test(repo) || !fullSha.test(base) || !number.test(runId) || !number.test(attempt)) {
    throw new Error('Trusted qualification run coordinates are required');
  }
  if (receipt?.schema !== qualificationSchema || receipt.stage !== 'qualified' ||
      receipt.repo !== repo || receipt.base !== base || receipt.runId !== runId || receipt.attempt !== attempt ||
      receipt.qualifier?.repository !== qualifier.repository || receipt.qualifier.workflowPath !== qualifier.workflowPath ||
      receipt.qualifier.sha !== qualifier.sha) throw new Error('Qualification receipt does not match its trusted context');

  const response = await fetchImpl(`https://api.github.com/repos/${repo}/actions/runs/${runId}/attempts/${attempt}`, {
    redirect: 'error', signal: AbortSignal.timeout(15_000), headers: {
      accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
  if (!response.ok) throw new Error(`GitHub qualification run lookup failed (${response.status})`);
  const run = await response.json();
  const calledPath = `${repository}/${workflowPath}`;
  const calls = run.referenced_workflows?.filter(workflow => workflow.path?.split('@')[0] === calledPath) ?? [];
  if (String(run.id) !== runId || String(run.run_attempt) !== attempt ||
      run.repository?.full_name !== repo || run.head_sha !== base || calls.length !== 1 || calls[0].sha !== approvedSha) {
    throw new Error('GitHub run does not authenticate the approved qualification workflow revision');
  }
}
