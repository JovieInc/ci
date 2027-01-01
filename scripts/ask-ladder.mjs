#!/usr/bin/env node
// Ask ladder (canon/ASK-LADDER.md). decide(facts) names the next step for a
// stuck agent; filedAskGaps(text) says what a question filed for Tim lacks.
//
//   lint "<ask text>"   print the gaps; exit 1 = not ready for Tim
import { fileURLToPath } from 'node:url';

export const ROUTES = ['fix-the-work', 'more-context', 'stronger-model', 'hand-over', 'yc-agent', 'apply-answer', 'prepare-first', 'ask-tim'];

/**
 * facts: { kind: 'correctness'|'business'|'tim', checkSaysNo,
 *          contextRetried, strongerModelTried, ycAnswered, ready }
 *   checkSaysNo   a required check, security control or access rule refused:
 *                 no step up changes that
 *   kind 'tim'    taste, spend beyond what is bought, outbound, or a step only
 *                 he can do; `ready` = the result is there for him to pick
 */
export function decide(facts) {
  if (facts.checkSaysNo) return 'fix-the-work';
  if (facts.kind === 'tim') return facts.ready ? 'ask-tim' : 'prepare-first';
  if (facts.kind === 'business') return facts.ycAnswered ? 'apply-answer' : 'yc-agent';
  if (!facts.contextRetried) return 'more-context';
  return facts.strongerModelTried ? 'hand-over' : 'stronger-model';
}

const TRIED = /^[ \t>*-]*\**tried\**[ \t]*:\**[ \t]*(.*)$/im;
const WHY_YOU = /^[ \t>*-]*\**why you\**[ \t]*:\**[ \t]*(.*)$/im;
const TIMS_CALL = /\b(taste|spend(ing)?|money|outbound|send(ing)?|public post|sign[- ]?in|login|signature|legal|terms|can'?t be undone|irreversible)\b/i;

/** Gaps in a question filed for Tim. */
export function filedAskGaps(text) {
  const ask = String(text ?? '').replace(/\r\n/g, '\n').replace(/’/g, "'");
  const gaps = [];
  const tried = TRIED.exec(ask)?.[1].trim() ?? '';
  // One or two words ("nothing", "a fix") say neither what nor why it failed.
  if (tried.split(/\s+/).filter(Boolean).length < 4) gaps.push('no "Tried:" line saying what was tried and what came back');
  if (!TIMS_CALL.test(WHY_YOU.exec(ask)?.[1] ?? '')) gaps.push('no "Why you:" line naming a call that is Tim\'s');
  return gaps;
}

/** Doctrine-loop red check. */
export const redGaps = (red) => filedAskGaps(red.text);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'lint' && rest.length) {
    const gaps = filedAskGaps(rest.join(' '));
    process.stdout.write(JSON.stringify({ gaps }) + '\n');
    process.exitCode = gaps.length ? 1 : 0;
  } else {
    process.stderr.write('usage: ask-ladder.mjs lint "<ask text>"\n');
    process.exitCode = 2;
  }
}
