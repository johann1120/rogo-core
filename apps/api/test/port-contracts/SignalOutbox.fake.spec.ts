import { InMemorySignalOutbox } from '../../src/platform/core/agent-signals/__fakes__/InMemorySignalOutbox.js';
import { describeSignalOutboxContract } from './SignalOutbox.contract.js';

describeSignalOutboxContract('InMemorySignalOutbox', () => {
  const outbox = new InMemorySignalOutbox();
  return Promise.resolve({
    outbox,
    queueDelivery: async (event) => {
      await outbox.writeEventIn(undefined, event);
      const row = (await outbox.pendingEvents(100_000)).find(
        (item) => item.envelope === event.envelope,
      );
      if (row === undefined) throw new Error('Delivery not queued');
      return row.id;
    },
  });
});
