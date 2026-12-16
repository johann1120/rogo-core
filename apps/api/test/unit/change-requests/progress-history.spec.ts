// The progress at an earlier version, folded from the outbox's applied changes (one-cr-store 9.5):
// what a delivery's `state.json` export used to carry — the repeatability loop's round state.

import { type CrProgressState, progressOfState } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import type { CrChange } from '../../../src/change-requests/core/domain/cr-store/changes.js';
import { progressAfter } from '../../../src/change-requests/core/domain/cr-store/progress-history.js';
import { progressOps } from '../../../src/change-requests/core/domain/cr-store/progress-ops.js';
import { createCrState } from '../../../src/change-requests/core/state/create.js';

const AT = '2026-11-10T09:00:00.000Z';
const draft: CrProgressState = progressOfState(createCrState({ crId: 'cr', generation: 0 }));
const next = (prior: CrProgressState, seq: number): CrProgressState => ({
  ...structuredClone(prior),
  seq,
  lifecycle: { kind: 'active' },
});
const written = (state: CrProgressState): CrChange => ({
  kind: 'progressWritten',
  mode: 'project',
  state,
  at: AT,
  correlationId: 'corr',
});
const advanced = (prior: CrProgressState, after: CrProgressState): CrChange => ({
  kind: 'progressAdvanced',
  from: { generation: prior.generation, seq: prior.seq },
  ops: progressOps(prior, after) as { path: string[]; value?: unknown }[],
  at: AT,
  correlationId: 'corr',
});

describe('progressAfter', () => {
  it('is the last whole progress written with every checkpoint after it', () => {
    const one = next(draft, 1);
    const two = { ...next(one, 2), counters: { ...one.counters } };
    expect(progressAfter([written(draft), advanced(draft, one), advanced(one, two)])).toEqual(two);
    // Up to an earlier version: the progress then.
    expect(progressAfter([written(draft), advanced(draft, one)])).toEqual(one);
  });

  it('ignores the changes that are not the progress’s', () => {
    expect(
      progressAfter([
        { kind: 'stopSet', after: 'detailed_design' },
        written(draft),
        { kind: 'stopSet', after: null },
      ]),
    ).toEqual(draft);
  });

  it('has no answer without a whole progress to start from, or from a broken history', () => {
    const one = next(draft, 1);
    expect(progressAfter([advanced(draft, one)])).toBeNull();
    expect(progressAfter([written(draft), advanced(one, next(one, 2))])).toBeNull();
  });
});
