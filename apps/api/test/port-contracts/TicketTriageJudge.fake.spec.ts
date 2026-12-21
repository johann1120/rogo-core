import { FakeTicketTriageJudge } from '../../src/product/core/ports/__fakes__/FakeTicketTriageJudge.js';
import { describeTicketTriageJudgeContract } from './TicketTriageJudge.contract.js';

describeTicketTriageJudgeContract('fake', () => {
  const port = new FakeTicketTriageJudge();
  return {
    port,
    reply: (raw) => port.answer(raw),
    fail: () => port.fail('failed'),
  };
});
