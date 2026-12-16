import type { IDispatchStore } from '../../src/dispatch/core/ports/DispatchStore.port.js';

type Store = Pick<IDispatchStore, 'saveJudgement' | 'judgementsOf' | 'judgedSince'>;
// Instrument public ports, not adapter internals, to cross a lease/day during an awaited write.
export function impactClockProbe(port: Store, advance: (at: Date) => void) {
  let afterWrite: Date | undefined;
  let afterRead: Date | undefined;
  const store: Store = {
    saveJudgement: async (write, options) => {
      const result = await port.saveJudgement(write, options);
      if (afterWrite !== undefined) {
        advance(afterWrite);
        afterWrite = undefined;
      }
      return result;
    },
    judgementsOf: (ids) => port.judgementsOf(ids),
    judgedSince: async (customer, since, options) => {
      const result = await port.judgedSince(customer, since, options);
      if (options?.legacyOnly === true && afterRead !== undefined) {
        advance(afterRead);
        afterRead = undefined;
      }
      return result;
    },
  };
  return {
    store,
    advanceOnSave: (at: Date) => {
      afterWrite = at;
    },
    advanceOnLegacyRead: (at: Date) => {
      afterRead = at;
    },
  };
}
