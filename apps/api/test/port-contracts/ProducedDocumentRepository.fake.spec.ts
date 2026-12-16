import { randomUUID } from 'node:crypto';
import { FakeProducedDocumentRepository } from '../../src/shared/core/ports/__fakes__/FakeProducedDocumentRepository.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { producedDocumentContract } from './ProducedDocumentRepository.contract.js';

producedDocumentContract('fake', () =>
  Promise.resolve({
    documents: new FakeProducedDocumentRepository(createInMemoryStore()),
    crId: randomUUID(),
    otherCrId: randomUUID(),
    recordIds: [randomUUID(), randomUUID()],
  }),
);
