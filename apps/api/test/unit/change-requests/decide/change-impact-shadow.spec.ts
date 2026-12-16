// The change impact judgement asked of the decision model in shadow
// (_plans/dispatcher-keeps-work-moving.md 2.4): one Decide call per landed head, its purpose in
// shadow so nothing reads it back, and a failure never the caller's.

import { afterEach, describe, expect, it, vi } from 'vitest';

const startDecide = vi.fn();
vi.mock('../../../../src/change-requests/core/decide/decide.js', () => ({ startDecide }));

const { askChangeImpactShadow, changeImpactQuestions } = await import(
  '../../../../src/change-requests/core/decide/change-impact/shadow.js'
);
const { decidePurpose } = await import('../../../../src/change-requests/core/decide/purposes.js');

const input = {
  clientId: null,
  customerId: 'k1',
  repositoryId: 'r1',
  changeRequestId: 'cr1',
  sinceKey: 'base',
  headSha: 'head',
  brief: 'Let a person refund part of a charge.',
  documents: [{ path: 'design.md', content: 'Read the amount.' }],
  landed: ['c0ffee Merge CR-9'],
};

afterEach(() => {
  startDecide.mockReset();
});

describe('askChangeImpactShadow', () => {
  it('is a shadow purpose: recorded, never acted on', () => {
    expect(decidePurpose('change_impact')).toMatchObject({ mode: 'shadow', actThreshold: {} });
    expect(changeImpactQuestions().map((q) => q.id)).toEqual(['affects', 'redo']);
  });

  it('asks once per change request, basis and landed head, with the texts as state', () => {
    startDecide.mockReturnValue({ claimed: Promise.resolve(), result: Promise.resolve({}) });
    askChangeImpactShadow(input);
    expect(startDecide).toHaveBeenCalledWith(
      'change_impact',
      expect.objectContaining({
        subject: { kind: 'change_impact', key: 'cr1:base:head' },
        scope: expect.objectContaining({ changeRequestId: 'cr1', customerId: 'k1' }),
        state: expect.objectContaining({ landed: 'c0ffee Merge CR-9' }),
      }),
    );
  });

  it('never throws, whether the call throws or its result rejects', async () => {
    startDecide.mockImplementationOnce(() => {
      throw new Error('not wired');
    });
    expect(() => {
      askChangeImpactShadow(input);
    }).not.toThrow();
    startDecide.mockReturnValueOnce({
      claimed: Promise.resolve(),
      result: Promise.reject(new Error('route down')),
    });
    expect(() => {
      askChangeImpactShadow(input);
    }).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});
