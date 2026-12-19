#!/usr/bin/env node
// Offer release gate (canon/OFFER-RELEASE-GATE.md). decide(facts) routes an
// offer experiment; experimentGaps(record, now) says what an experiment record
// gets wrong. Registries of experiments call experimentGaps on rows started on
// or after RATCHET_FROM (older rows are not reopened).
//
//   check <experiment.json> [--now <iso>]   print the route and gaps
//
// Experiment records live in their registry; results are data, never here.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const RATCHET_FROM = '2026-12-19';
export const ROUTES = ['set-date', 'build-now', 'hold', 'repair-overdue', 'release'];

/**
 * facts: { certifyBy, built, certifiedWholeFlow, pastCertifyBy }
 *   set-date        no certification date set at the start: set one now
 *   build-now       not built yet: build it now, certification does not block building
 *   hold            built, flow not yet certified end to end: hold release
 *   repair-overdue  the date passed without certification: open one repair job
 *   release         whole flow certified: release the page; outreach drafts go to Tim for his yes
 */
export function decide(facts) {
  if (!facts.certifyBy) return 'set-date';
  if (!facts.built) return 'build-now';
  if (!facts.certifiedWholeFlow) return facts.pastCertifyBy ? 'repair-overdue' : 'hold';
  return 'release';
}

const day = (s) => (typeof s === 'string' ? s.slice(0, 10) : '');
const DATED = /^\d{4}-\d{2}-\d{2}/;

/**
 * record: { id, startedAt, certifyBy, flow: [step], built, waitingToBuild,
 *           certification: { at, receipt, steps: [step] }, released: { at },
 *           outreach: { sent, timYes }, repair, dateMoved: { reason },
 *           exit: { length, event } }
 */
export function experimentGaps(record, now = new Date().toISOString()) {
  const gaps = [];
  if (!DATED.test(record.certifyBy ?? '')) gaps.push('no certification date (certifyBy) set when the experiment started');
  else if (DATED.test(record.startedAt ?? '') && day(record.certifyBy) < day(record.startedAt)) gaps.push('certifyBy is before the experiment started');
  if (record.waitingToBuild) gaps.push('waiting on certification to build: build it now, only release waits');
  const flow = record.flow ?? [];
  if (!flow.length) gaps.push('no flow named: list every step from first visit to the customer getting what they paid for');
  const cert = record.certification;
  const covered = new Set(cert?.steps ?? []);
  const missing = flow.filter((s) => !covered.has(s));
  const certified = Boolean(cert?.at && cert?.receipt) && flow.length > 0 && !missing.length;
  if (cert && missing.length) gaps.push(`certification covers only part of the flow (missing ${missing.join(', ')})`);
  if (record.released?.at && (!certified || day(cert.at) > day(record.released.at))) gaps.push('released before the whole flow was certified end to end');
  if (!certified && DATED.test(record.certifyBy ?? '') && day(now) > day(record.certifyBy) && !record.repair) gaps.push('certification date passed with no certification and no repair job');
  if (record.dateMoved && !record.dateMoved.reason) gaps.push('certification date moved without a recorded reason');
  if (record.outreach?.sent && !record.outreach?.timYes) gaps.push("outreach sent without Tim's yes");
  if (!record.exit?.length || !record.exit?.event) gaps.push('no exit plan (length and end event)');
  return gaps;
}

/** Ratchet: only experiments started on or after RATCHET_FROM are checked. */
export function registryGaps(rows, now) {
  return rows
    .filter((r) => DATED.test(r.startedAt ?? '') && day(r.startedAt) >= RATCHET_FROM)
    .flatMap((r) => experimentGaps(r, now).map((g) => `${r.id}: ${g}`));
}

/** Doctrine-loop red check. */
export const redGaps = (red) => experimentGaps(red.record, red.now);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, file, flag, nowArg] = process.argv.slice(2);
  if (cmd === 'check' && file) {
    const record = JSON.parse(readFileSync(file, 'utf8'));
    const now = flag === '--now' && nowArg ? nowArg : new Date().toISOString();
    const gaps = experimentGaps(record, now);
    process.stdout.write(JSON.stringify({ gaps }) + '\n');
    process.exitCode = gaps.length ? 1 : 0;
  } else {
    process.stderr.write('usage: offer-gate.mjs check <experiment.json> [--now <iso>]\n');
    process.exitCode = 2;
  }
}
