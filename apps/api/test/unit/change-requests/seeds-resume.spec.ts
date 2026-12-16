// cr:test seeds — choosing where the next run starts. The rule is pure, so
// every case here is a plain table: no server, no filesystem, no fixtures.

import { describe, expect, it } from 'vitest';

import type { SeedClass } from '../../../src/change-requests/core/seeds/classify.js';
import {
  chooseResumePoint,
  type ResumeCandidate,
} from '../../../src/change-requests/core/seeds/resume.js';

function seed(step: string, boundaryStepIndex: number, cls: SeedClass, hard: string[] = []) {
  return {
    step,
    boundaryStepIndex,
    classification: { class: cls, hard },
  } satisfies ResumeCandidate;
}

describe('chooseResumePoint', () => {
  it('runs the whole pipeline when the scenario has no seeds', () => {
    const choice = chooseResumePoint([]);
    expect(choice.from).toBeNull();
    expect(choice.carriesDrift).toBe(false);
    expect(choice.rejected).toEqual([]);
    expect(choice.reason).toMatch(/no seeds/);
  });

  // "Furthest" is how far through the PIPELINE, not where a listing happened
  // to put it — the listing arrives in whatever order the server walked the
  // directory, and resuming from an earlier boundary silently pays for stages
  // already proved.
  it('picks the furthest boundary, whatever order the seeds arrive in', () => {
    const choice = chooseResumePoint([
      seed('request_intake', 1, 'fresh'),
      seed('plan_review', 7, 'fresh'),
      seed('design_review', 4, 'fresh'),
    ]);
    expect(choice.from).toBe('plan_review');
    expect(choice.rejected.map((r) => r.step)).toEqual(['design_review', 'request_intake']);
  });

  // A `hard` seed answers a question the pipeline no longer asks; the server
  // refuses it, so choosing it would turn a clear "start from the beginning"
  // into a failed run.
  it('skips a stale seed and falls back to the furthest valid one, saying why', () => {
    const choice = chooseResumePoint([
      seed('plan_review', 7, 'hard', ['contract for "developer" changed']),
      seed('design_review', 4, 'fresh'),
    ]);
    expect(choice.from).toBe('design_review');
    expect(choice.rejected).toEqual([
      { step: 'plan_review', why: 'stale: contract for "developer" changed' },
    ]);
  });

  it('runs the whole pipeline when every seed is stale, and names each reason', () => {
    const choice = chooseResumePoint([
      seed('plan_review', 7, 'hard', ['pipeline definition (step table) changed']),
      seed('design_review', 4, 'hard', ['scenario file "ledgerly-payments" changed']),
    ]);
    expect(choice.from).toBeNull();
    expect(choice.reason).toMatch(/every seed is unusable/);
    expect(choice.rejected.map((r) => r.why)).toEqual([
      'stale: pipeline definition (step table) changed',
      'stale: scenario file "ledgerly-payments" changed',
    ]);
  });

  // Drift is reported, never hidden: a run that resumed from a soft seed did
  // not exercise today's prompts up to that point, and the report has to say so.
  it('takes a drifting seed by default and flags the drift', () => {
    const choice = chooseResumePoint([seed('design_review', 4, 'soft')]);
    expect(choice.from).toBe('design_review');
    expect(choice.carriesDrift).toBe(true);
    expect(choice.reason).toMatch(/carries drift/);
  });

  it('refuses a drifting seed when the run must prove today’s prompts', () => {
    const choice = chooseResumePoint([seed('design_review', 4, 'soft')], { allowSoft: false });
    expect(choice.from).toBeNull();
    expect(choice.rejected).toEqual([
      { step: 'design_review', why: 'carries drift, and drift is refused' },
    ]);
  });

  it('prefers a fresh boundary over a drifting one further along only when told to', () => {
    const candidates = [seed('plan_review', 7, 'soft'), seed('design_review', 4, 'fresh')];
    // Default: furthest wins, drift and all — it still saves the earlier stages.
    expect(chooseResumePoint(candidates).from).toBe('plan_review');
    // Drift refused: the furthest CLEAN boundary is the answer, not "start over".
    expect(chooseResumePoint(candidates, { allowSoft: false }).from).toBe('design_review');
  });

  // Two seeds at one boundary are the same proof. Choosing between them would
  // make the result depend on listing order, so the first given wins.
  it('keeps the first of two seeds at the same boundary', () => {
    const choice = chooseResumePoint([
      seed('design_review', 4, 'fresh'),
      seed('design_review_again', 4, 'fresh'),
    ]);
    expect(choice.from).toBe('design_review');
  });

  it('does not mutate the caller’s array', () => {
    const candidates = [seed('request_intake', 1, 'fresh'), seed('plan_review', 7, 'fresh')];
    chooseResumePoint(candidates);
    expect(candidates.map((c) => c.step)).toEqual(['request_intake', 'plan_review']);
  });
});
