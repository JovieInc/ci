import { rmSync } from 'node:fs';
import { ingestWalk } from '../buyer/ingest.mjs';
import { contaminated } from '../buyer/judge.mjs';
import { requiredStages } from './artifacts.mjs';
import { digestOf } from './receipt.mjs';
import { buildClaudeArgs, parseEnvelope, runClaude, STRONG_MODEL } from './model.mjs';
import { buildJudgePrompt, buildJudgeSchema, CONTROL_VERSION, deterministicStageVerdict,
  parseJudgeOutput, RUBRIC_VERSION, runVerdict } from './rubric.mjs';

export async function judgeWalk({ runDir, config, run = runClaude, model = STRONG_MODEL,
  failureDetector, ingest = ingestWalk, now = Date.now, timeoutMs = 900_000 }) {
  // The runtime implementation is supplied by the shared verifier, never a private regex list.
  const detect = failureDetector ?? (await import('../lib/outcome-verifier.mjs')).detectFailureSurface;
  const walk = ingest(runDir);
  try {
    const surface = walk.surface ?? 'web';
    const stages = requiredStages(config, surface);
    const checks = [];
    let costUsd = 0;
    for (const step of walk.steps) {
      const stage = stages.find(row => row.id === step.stageId);
      if (!stage) {
        checks.push({ stepId: step.stepId, stageId: step.stageId, controlVersion: CONTROL_VERSION,
          verdict: 'fail', reasons: ['unknown stage'], advisory: { verdict: 'abstain', reasons: ['unknown stage'] } });
        continue;
      }
      let control, advisory;
      try {
        const failure = detect(step.text, { extraFailurePatterns: config.verifier?.extraFailurePatterns ?? [] });
        if (failure) {
          control = { verdict: 'fail', reasons: [`DOM failure surface: ${failure.kind}`] };
          advisory = { verdict: 'abstain', reasons: ['deterministic failure surface'] };
        }
        else {
          control = deterministicStageVerdict(stage, step.text);
          const frames = [];
          for (const image of step.images) {
            const prompt = buildJudgePrompt({ stage, step, image });
            const envelope = parseEnvelope(await run(buildClaudeArgs({ model, prompt, schema: buildJudgeSchema(), imageDir: walk.frameDir }), walk.frameDir, timeoutMs));
            costUsd += envelope.costUsd;
            if (contaminated(envelope.output, prompt, config).length) throw new Error('context contamination');
            frames.push(parseJudgeOutput(envelope.output));
          }
          advisory = { verdict: runVerdict(frames), reasons: frames.flatMap(frame => frame.reasons) };
          if (!frames.length) advisory.reasons = ['missing frames'];
        }
      } catch { advisory = { verdict: 'abstain', reasons: ['advisory model check failed'] }; }
      control ??= { verdict: 'fail', reasons: ['deterministic check failed'] };
      checks.push({ stepId: step.stepId, stageId: stage.id, controlVersion: CONTROL_VERSION,
        ...control, advisory });
    }
    const perStage = stages.map(stage => {
      const rows = checks.filter(check => check.stageId === stage.id);
      return { stageId: stage.id, controlVersion: CONTROL_VERSION,
        verdict: rows.length ? runVerdict(rows) : 'fail',
        reasons: rows.length ? rows.flatMap(row => row.reasons) : ['required stage was not recorded'],
        advisory: { verdict: rows.length ? runVerdict(rows.map(row => row.advisory)) : 'abstain',
          reasons: rows.length ? rows.flatMap(row => row.advisory?.reasons ?? []) : ['required stage was not recorded'] } };
    });
    if (walk.status !== 'passed' || walk.app !== config.app) checks.push({ controlVersion: CONTROL_VERSION,
      verdict: 'fail', reasons: ['walk failed or app identity mismatched'],
      advisory: { verdict: 'abstain', reasons: ['walk provenance failed'] } });
    return { schema: 'company.walk-judgement/v1', app: config.app, surface, walkId: walk.walkId,
      sourceSha: walk.sourceSha, judgedAt: new Date(now()).toISOString(), rubricVersion: RUBRIC_VERSION,
      controlVersion: CONTROL_VERSION, modelAdvisory: true, configDigest: digestOf(config), model,
      verdict: runVerdict([...perStage, ...checks]), stages: perStage, steps: checks, costUsd };
  } finally { rmSync(walk.frameDir, { recursive: true, force: true }); }
}
