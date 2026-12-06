import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function scanVerdict(report) {
  if (!Array.isArray(report?.findings) || !Array.isArray(report?.skipped) || report.skipped.length > 0) return 'incomplete';
  return report.findings.length > 0 ? 'findings' : 'clean';
}

export function issueBody(report) {
  const findings = Array.isArray(report?.findings) ? report.findings : [];
  const skipped = Array.isArray(report?.skipped) ? report.skipped : ['report omitted source status'];
  const status = scanVerdict(report) === 'incomplete' ? 'incomplete; required inventory coverage is missing' : 'complete';
  return `Proposed actions only; destructive steps need Tim's yes.\n\nScan status: ${status}.\n\nSkipped sources: ${skipped.join('; ') || 'none'}\n\n${findings.map((f) => `- ${f.kind} \`${f.name}\` ${f.type}: ${f.proposedAction}`).join('\n')}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = JSON.parse(readFileSync('report.json', 'utf8'));
  if (process.argv[2] === 'count') console.log(Array.isArray(report.findings) ? report.findings.length : 0);
  else if (process.argv[2] === 'verdict') console.log(scanVerdict(report));
  else console.log(issueBody(report));
}
