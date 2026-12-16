import type { CrStateInput } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';
import { makeCrInputFns } from '../../../src/change-requests/infrastructure/temporal/activities/cr-input.js';
import { TestCrControlInputs } from '../../_helpers/store-facts.js';

function fixture() {
  const crInputs = new TestCrControlInputs();
  const source = { kind: 'ticket', id: 'ticket-1' } as const;
  const input: CrStateInput = {
    id: 'input-1',
    kind: 'verdict',
    activityType: 'design_review_l2',
    outcome: 'rejected',
    source,
    generation: 2,
    parkId: 'park-1',
    position: { stepKey: 'cr/review', cycle: 3, seq: 20 },
  };
  const identity = { correlationId: 'corr-1', changeRequestId: 'cr-1', inputId: input.id };
  return { crInputs, source, input, identity, activities: makeCrInputFns({ crInputs }) };
}
describe('durable CR input activity references', () => {
  it('loads the original payload by immutable input/source identity on every retry', async () => {
    const f = fixture();
    const data = {
      comments: 'Original human rejection',
      routing: { kind: 'revise', failedList: [{ id: 'F2' }, { id: 'F1' }] },
    };
    await f.crInputs.create({ changeRequestId: f.identity.changeRequestId, input: f.input, data });
    data.routing.failedList.reverse();
    const loaded = await f.activities.loadCrInputFn({ ...f.identity, source: f.source });
    expect(loaded).toEqual({
      disposition: 'pending',
      receipt: null,
      data: {
        comments: 'Original human rejection',
        routing: { kind: 'revise', failedList: [{ id: 'F2' }, { id: 'F1' }] },
      },
    });
    loaded.data['comments'] = 'mutated consumer';
    expect(await f.activities.loadCrInputFn({ ...f.identity, source: f.source })).toEqual({
      ...loaded,
      data: { ...loaded.data, comments: 'Original human rejection' },
    });
  });
  it('refuses a foreign CR, missing input or source that differs in kind or id', async () => {
    const f = fixture();
    await f.crInputs.create({
      changeRequestId: f.identity.changeRequestId,
      input: f.input,
      data: {},
    });
    for (const identity of [
      { ...f.identity, changeRequestId: 'another-cr', source: f.source },
      { ...f.identity, inputId: 'missing-input', source: f.source },
      { ...f.identity, source: { kind: 'ticket' as const, id: 'another-ticket' } },
      { ...f.identity, source: { kind: 'control' as const, id: f.source.id } },
    ])
      await expect(f.activities.loadCrInputFn(identity)).rejects.toThrow('source does not match');
  });
  it('retries an applied disposition write without changing source data or regressing the receipt', async () => {
    const f = fixture();
    const data = { comments: 'Exact answer' };
    await f.crInputs.create({ changeRequestId: f.identity.changeRequestId, input: f.input, data });
    const record = vi
      .spyOn(f.crInputs, 'record')
      .mockRejectedValueOnce(new Error('database unavailable'));
    const receipt = { accepted: true, inputId: f.input.id, generation: 2, seq: 22 };
    await expect(f.activities.markCrInputAppliedFn({ ...f.identity, receipt })).rejects.toThrow(
      'database unavailable',
    );
    expect((await f.crInputs.read('cr-1', f.input.id))?.disposition).toBe('pending');
    await f.activities.markCrInputAppliedFn({ ...f.identity, receipt });
    await f.activities.markCrInputAppliedFn({ ...f.identity, receipt: { ...receipt, seq: 21 } });
    expect(record).toHaveBeenCalledTimes(3);
    expect(await f.activities.loadCrInputFn({ ...f.identity, source: f.source })).toEqual({
      data,
      disposition: 'applied',
      receipt: { ...receipt, applied: true },
    });
  });
});
