// Which areas a CR is about (code-map plan, Phase 5.1). The decision this
// spec pins down: the ANALYST's classification, never the requester's guess,
// and `null` — not `[]`, not a fallback — when there is no classification.

import { describe, expect, it } from 'vitest';

import { areasFromPriorOutputs } from '../../../src/change-requests/core/domain/cr-areas.js';

function intake(areas: unknown): Record<string, Record<string, unknown>> {
  return { request_intake: { submitted: { areas } } };
}

describe('areasFromPriorOutputs', () => {
  it('reads the primary plus every touched area', () => {
    expect(
      areasFromPriorOutputs(
        intake([
          { area: 'request-intake', role: 'primary', reason: 'the change is here' },
          { area: 'api-schemas', role: 'touched', reason: 'a shared type moves' },
          { area: 'styling', role: 'touched', reason: 'a chip gains a colour' },
        ]),
      ),
    ).toEqual({ primary: 'request-intake', touched: ['api-schemas', 'styling'] });
  });

  it('reads the request_intake@1 contract shape under `payload` the same way', () => {
    expect(
      areasFromPriorOutputs({
        request_intake: { payload: { areas: [{ area: 'billing', role: 'primary' }] } },
      }),
    ).toEqual({ primary: 'billing', touched: [] });
  });

  it('reads a primary with no touched areas', () => {
    expect(areasFromPriorOutputs(intake([{ area: 'engine', role: 'primary' }]))).toEqual({
      primary: 'engine',
      touched: [],
    });
  });

  // R5.7 and the "absence is honest" rule: every one of these is a CR with no
  // classification, and each must read as `null` so Phase 7 records
  // "unclassified" instead of inventing a scope.
  const noClassification: [label: string, priorOutputs: Record<string, Record<string, unknown>>][] =
    [
      ['no prior outputs at all', {}],
      ['the activity did not declare prior_output: request_intake', { design_triage: {} }],
      ['intake ran but submitted nothing', { request_intake: {} }],
      ['a submitted payload with no areas', { request_intake: { submitted: {} } }],
      ['areas is not a list', intake('request-intake')],
      ['areas is empty', intake([])],
      ['only touched areas, no primary', intake([{ area: 'engine', role: 'touched' }])],
      [
        'entries with no usable area id',
        intake([{ role: 'primary' }, { area: '', role: 'primary' }]),
      ],
    ];

  for (const [label, priorOutputs] of noClassification) {
    it(`is null when ${label}`, () => {
      expect(areasFromPriorOutputs(priorOutputs)).toBeNull();
    });
  }

  it('never falls back to the requester guess carried alongside it', () => {
    // `ownerSelectedAreas` is the hint the analyst was free to overrule. A CR
    // whose analyst classified nothing has no scope, guess or no guess.
    const withGuess = {
      request_intake: { submitted: { ownerSelectedAreas: ['billing'], areas: [] } },
    };
    expect(areasFromPriorOutputs(withGuess)).toBeNull();
  });

  it('demotes a second primary to touched rather than dropping it', () => {
    // The submit gate forces exactly one primary, so this should not occur —
    // but silently losing a classified area would be worse than reporting it.
    expect(
      areasFromPriorOutputs(
        intake([
          { area: 'engine', role: 'primary' },
          { area: 'web', role: 'primary' },
          { area: 'docs', role: 'touched' },
        ]),
      ),
    ).toEqual({ primary: 'engine', touched: ['web', 'docs'] });
  });
});
