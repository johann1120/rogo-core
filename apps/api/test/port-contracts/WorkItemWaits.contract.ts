import { describe, expect, it } from 'vitest';
import type {
  WorkItemWait,
  WorkItemWaits,
} from '../../src/work-tracking/core/ports/WorkItemWaits.port.js';
import { EVERYONE } from '../_helpers/tool-call.js';
export function describeWorkItemWaits(
  name: string,
  make: (
    state: WorkItemWait['state'],
    recorded: boolean,
  ) => Promise<{ port: WorkItemWaits; customerId: string; earlier: string; later: string }>,
) {
  describe(name, () => {
    it.each([
      'waiting',
      'merged',
      'ended',
    ] as const)('reads the %s predecessor only for the later item and its customer', async (state) => {
      const { port, customerId, earlier, later } = await make(state, false);
      const expected = new Map([[later, [{ workItemId: earlier, state }]]]);
      expect(await port.of(customerId, [earlier, later], EVERYONE)).toEqual(expected);
      expect(await port.of(customerId, [earlier], EVERYONE)).toEqual(new Map());
      expect(await port.of(customerId, [], EVERYONE)).toEqual(new Map());
      expect(await port.of('outside', [later], EVERYONE)).toEqual(new Map());
    });
    it('takes the recorded merge even without a closer SHA', async () => {
      const { port, customerId, earlier, later } = await make('merged', true);
      expect((await port.of(customerId, [later], EVERYONE)).get(later)).toEqual([
        { workItemId: earlier, state: 'merged' },
      ]);
    });
  });
}
