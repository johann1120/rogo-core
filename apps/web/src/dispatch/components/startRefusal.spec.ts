// A Start refused because it overlaps started work (_plans/functional-areas/
// functional-area-hierarchy.md, Phase 5, 5.3), read from the api's 409: `OVERLAP_HELD` (switched
// on) or `OVERLAP_WARNING` (off, or the code map is invalid), with every piece of started work it
// waits for. Any other error is not one; its functional areas are named by the caller.

import { describe, expect, it } from 'vitest';

import { BrowserApiError } from '@/shared/lib/browserApi';

import { namedRefusal, startRefusalOf } from './startRefusal';

const DETAILS = {
  reason: 'overlap',
  waitsFor: [
    { changeRequestId: 'cr-5', ref: { displayNumber: 'CR-5' }, functionalAreas: ['payments'] },
    { changeRequestId: 'cr-7', ref: 'CR-7', functionalAreas: ['ledger', 'payments'] },
    { ref: 'no id' },
  ],
};

describe('startRefusalOf', () => {
  it('reads a held refusal and a warning, every piece of work it waits for', () => {
    expect(startRefusalOf(new BrowserApiError('held', 409, 'OVERLAP_HELD', DETAILS))).toEqual({
      held: true,
      reason: 'overlap',
      message: 'held',
      waitsFor: [
        { changeRequestId: 'cr-5', displayNumber: 'CR-5', functionalAreas: ['payments'] },
        { changeRequestId: 'cr-7', displayNumber: 'CR-7', functionalAreas: ['ledger', 'payments'] },
      ],
    });
    const warned = startRefusalOf(
      new BrowserApiError('warned', 409, 'OVERLAP_WARNING', { reason: 'code_map_invalid' }),
    );
    expect(warned).toEqual({
      held: false,
      reason: 'code_map_invalid',
      message: 'warned',
      waitsFor: [],
    });
  });

  it('is null for any other error', () => {
    expect(startRefusalOf(new BrowserApiError('no', 409, 'NOT_READY'))).toBeNull();
    expect(startRefusalOf(new Error('OVERLAP_HELD'))).toBeNull();
    expect(startRefusalOf(null)).toBeNull();
  });

  it('names its functional areas, each once', () => {
    const refusal = startRefusalOf(new BrowserApiError('held', 409, 'OVERLAP_HELD', DETAILS));
    if (refusal === null) throw new Error('a refusal');
    const named = namedRefusal(refusal, (id) => (id === 'ledger' ? 'Ledger' : 'Payments'));
    expect(named.waitsFor.map((wait) => wait.functionalAreas)).toEqual([
      ['Payments'],
      ['Ledger', 'Payments'],
    ]);
  });
});
