import { FakeEventLogRepository } from '../../src/shared/core/ports/__fakes__/FakeEventLogRepository.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { describeEventLogReaderContract } from './EventLogRepository.contract.js';

describeEventLogReaderContract('FakeEventLogRepository', () =>
  Promise.resolve({
    reader: new FakeEventLogRepository(createInMemoryStore()),
    crs: ['cr-reader-1', 'cr-reader-2'],
  }),
);
