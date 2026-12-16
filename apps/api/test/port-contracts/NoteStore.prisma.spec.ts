import { PrismaNoteStore } from '../../src/product/infrastructure/data/prisma/PrismaNoteStore.js';
import { describeNoteStoreContract } from './NoteStore.contract.js';
import { productContentClientStub } from './ProductContent.client-stub.js';

describeNoteStoreContract(
  'PrismaNoteStore (client stub)',
  () => new PrismaNoteStore(productContentClientStub()),
);
