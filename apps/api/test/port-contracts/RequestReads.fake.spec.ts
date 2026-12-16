import { FakeRequestReads } from '../../src/work-tracking/core/ports/__fakes__/FakeRequestReads.js';
import { describeRequestReads } from './RequestReads.contract.js';

describeRequestReads('FakeRequestReads', () => {
  const reads = new FakeRequestReads();
  return { reads, store: reads.store };
});
