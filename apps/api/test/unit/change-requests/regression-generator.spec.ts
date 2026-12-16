import { createCrState } from '../../../src/change-requests/core/state/index.js';

// Generated guards fold history against an explicit authoritative checkpoint.

import { describe, expect, it } from 'vitest';

import {
  regressionSpecFileName,
  renderTraceRegressionSpec,
} from '../../../src/change-requests/features/regression-pipeline/generateRegressionTest.js';
import type { CrTrace } from '../../../src/change-requests/features/regression-pipeline/reconstructTrace.js';
import { snapshotOf } from '../../_helpers/snapshot-of.js';

function trace(over: Partial<CrTrace> = {}): CrTrace {
  const events: CrTrace['events'] = [
    {
      type: 'cr.state.changed',
      data: { fromStatus: 'draft', toStatus: 'requirements' },
      occurredAt: '2026-06-01T00:00:01.000Z',
    },
    {
      type: 'cr.state.changed',
      data: { fromStatus: 'requirements', toStatus: 'design' },
      occurredAt: '2026-06-01T00:00:02.000Z',
    },
  ];
  return {
    crId: 'cr-gen-1',
    crNumber: 7,
    slug: 'stuck-design',
    title: 'A stuck design CR',
    finalStatus: 'design',
    checkpoint: checkpoint(),
    initialStatus: 'draft',
    eventCount: events.length,
    events,
    transitions: [
      { from: 'draft', to: 'requirements' },
      { from: 'requirements', to: 'design' },
    ],
    ...over,
  };
}

function checkpoint(): CrTrace['checkpoint'] {
  const state = createCrState({ crId: 'cr-gen-1', correlationId: 'c' });
  state.seq = 2;
  state.steps = {
    'cr/design': {
      stepIndex: 0,
      kind: 'activity',
      statusOnEntry: 'design',
      activityType: 'designer',
      status: 'running',
      cycle: 1,
    },
  };
  state.position = {
    ...state.position,
    crStepKey: 'cr/design',
    crStepIndex: 0,
    activityType: 'designer',
    cycle: 1,
  };
  return {
    state: snapshotOf(state),
    generation: state.generation,
    seq: state.seq,
    updatedAt: '2026-06-01T00:00:02.000Z',
  };
}

const MINTED = { mintedAt: '2026-07-01T12:00:00.000Z' };

describe('renderTraceRegressionSpec', () => {
  it('emits a checkpoint consistency guard against the production web reducer', () => {
    const src = renderTraceRegressionSpec(trace(), MINTED);
    expect(src).toContain(
      "import { foldCrEvent, type ReplayCrEvent, seedCrSnapshot } from '../../src/change-requests/lib/crReducer';",
    );
    expect(src).toContain("const CHECKPOINT: CrSnapshot['projection'] = ");
    expect(src).toContain(JSON.stringify(trace().checkpoint, null, 2));
    expect(src).toContain('const FINAL_STATUS: CrStatus = "design";');
    expect(src).toContain('current = foldCrEvent(current,');
    expect(src).toContain('expect(current.projection).toEqual(CHECKPOINT);');
    expect(src).toContain('expect(CHECKPOINT.seq).toBe(CHECKPOINT.state.seq);');
    // The recorded log is embedded verbatim (incl. occurredAt for the reducer).
    expect(src).toContain('"fromStatus": "draft"');
    expect(src).toContain('"occurredAt": "2026-06-01T00:00:01.000Z"');
    // Header documents the transition path + CR label.
    expect(src).toContain('draft → requirements');
    expect(src).toContain('#7 A stuck design CR');
  });

  it('embeds exactly the recorded events the reducer will fold', () => {
    const t = trace();
    const facts = t.events.map((e) => ({ type: e.type, data: e.data, occurredAt: e.occurredAt }));
    expect(renderTraceRegressionSpec(t, MINTED)).toContain(JSON.stringify(facts, null, 2));
  });

  it('derives a safe, stable filename', () => {
    expect(regressionSpecFileName(trace())).toBe('cr-7-stuck-design.spec.ts');
    expect(regressionSpecFileName(trace({ crNumber: null, slug: null }))).toBe(
      'cr-cr-gen-1-trace.spec.ts',
    );
    expect(regressionSpecFileName(trace({ slug: 'Weird Slug!!' }))).toBe('cr-7-weird-slug.spec.ts');
  });
});
