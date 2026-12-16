// The IModelUses contract against its fake — part of `pnpm check`. Its Prisma twin is
// test/e2e/models/model-uses.contract.e2e.spec.ts.

import { FakeModelUses } from '../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { fakeEntry } from '../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';

import { describeModelUsesContract } from './ModelUses.contract.js';

const entry = (id: string, disabled = false) =>
  fakeEntry({
    id,
    providerId: 'typesafe',
    servedName: id,
    label: id,
    family: 'jev',
    contextWindow: 64_000,
    disabled,
  });

describeModelUsesContract('FakeModelUses', () => {
  const uses = new FakeModelUses([entry('a'), entry('b'), entry('c'), entry('off', true)]);
  return Promise.resolve({
    uses,
    useIds: ['decide.park_triage', 'decide.tool_call_guard'],
    entries: { a: 'a', b: 'b', c: 'c', off: 'off' },
    markInactive: (useId, reason) => {
      const previous = uses.choices.get(useId);
      if (previous === undefined) throw new Error('Missing retained choice');
      uses.choices.set(useId, { ...previous, inactiveReason: reason });
      return Promise.resolve();
    },
  });
});
