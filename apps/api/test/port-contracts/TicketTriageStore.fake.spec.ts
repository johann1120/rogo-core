import { FakeTicketTriageStore } from '../../src/product/core/ports/__fakes__/FakeTicketTriageStore.js';
import { describeTicketTriageStoreContract } from './TicketTriageStore.contract.js';

describeTicketTriageStoreContract('fake', () => {
  let tick = 0;
  return {
    port: new FakeTicketTriageStore(() => {
      tick += 1;
      return new Date(Date.UTC(2026, 11, 19, 12, 0, tick));
    }),
  };
});
