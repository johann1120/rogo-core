// The purposes table and its one mode-resolution table (_plans/jev/jev-pilots-implementation.md
// 1.4, 1.7): nothing acts until ROGO_DECIDE_ACT lists the purpose AND a threshold is set for the
// model that answered — a fallback's answer never acts on the primary's threshold.

import { describe, expect, it } from 'vitest';

import {
  bandOf,
  DECIDE_PURPOSE_NAMES,
  type DecidePurpose,
  decidePurpose,
  decideUseId,
  isDecidePurposeName,
  resolveMode,
} from '../../../../src/change-requests/core/decide/purposes.js';

const NONE = new Set<string>();

function purpose(overrides: Partial<DecidePurpose> = {}): DecidePurpose {
  return {
    ...decidePurpose('park_triage'),
    actThreshold: { 'typesafe/jev-1.13.0': 0.9 },
    ...overrides,
  };
}

describe('the purposes', () => {
  it('holds the four pilots and the change impact shadow, their modes, and no threshold yet', () => {
    expect(
      DECIDE_PURPOSE_NAMES.map((name) => {
        const p = decidePurpose(name);
        return [p.name, p.mode, p.questionVersion, p.actThreshold, p.maxQuestions];
      }),
    ).toEqual([
      ['park_triage', 'advise', 1, {}, 4],
      ['gate_comment_addressed', 'shadow', 1, {}, 40],
      ['tool_call_guard', 'shadow', 1, {}, 6],
      ['provider_error_text', 'shadow', 1, {}, 1],
      ['change_impact', 'shadow', 1, {}, 2],
    ]);
  });

  it('names each purpose its model use', () => {
    expect(DECIDE_PURPOSE_NAMES.map((name) => decideUseId(name))).toEqual([
      'decide.park_triage',
      'decide.gate_comment_addressed',
      'decide.tool_call_guard',
      'decide.provider_error_text',
      'decide.change_impact',
    ]);
    expect(isDecidePurposeName('park_triage')).toBe(true);
    expect(isDecidePurposeName('similar_work')).toBe(false);
  });

  it('bands a statistic: below low, the review band, at or above high', () => {
    const bands = { low: 0.2, high: 0.8 };
    expect([0, 0.19, 0.2, 0.5, 0.79, 0.8, 1].map((v) => bandOf(bands, v))).toEqual([
      'low',
      'low',
      'review',
      'review',
      'review',
      'high',
      'high',
    ]);
  });
});

describe('resolveMode', () => {
  const act = new Set(['park_triage']);

  it('off is off, whatever else holds', () => {
    expect(resolveMode(purpose({ mode: 'off' }), 'typesafe/jev-1.13.0', act)).toBe('off');
  });

  it('not listed in ROGO_DECIDE_ACT: as declared, threshold or not', () => {
    expect(resolveMode(purpose(), 'typesafe/jev-1.13.0', NONE)).toBe('advise');
    expect(resolveMode(purpose({ mode: 'shadow' }), 'typesafe/jev-1.13.0', NONE)).toBe('shadow');
  });

  it('listed, with no threshold for the answering model: as declared', () => {
    expect(resolveMode(purpose({ actThreshold: {} }), 'typesafe/jev-1.13.0', act)).toBe('advise');
    // A fallback answered: the primary's threshold does not carry to it.
    expect(resolveMode(purpose(), 'openrouter/typesafe/jev-1.13.0', act)).toBe('advise');
  });

  it('listed, with a threshold for the answering model: act', () => {
    expect(resolveMode(purpose(), 'typesafe/jev-1.13.0', act)).toBe('act');
    expect(resolveMode(purpose({ mode: 'shadow' }), 'typesafe/jev-1.13.0', act)).toBe('act');
  });

  it('nothing answered never acts', () => {
    expect(resolveMode(purpose(), null, act)).toBe('advise');
  });

  it('a model id that is not a threshold key never acts', () => {
    expect(resolveMode(purpose(), 'constructor', act)).toBe('advise');
  });
});
