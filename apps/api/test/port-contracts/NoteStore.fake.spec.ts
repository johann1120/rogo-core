import { InMemoryNoteStore } from '../../src/product/core/ports/__fakes__/InMemoryNoteStore.js';
import { describeNoteStoreContract } from './NoteStore.contract.js';

describeNoteStoreContract('InMemoryNoteStore', () => new InMemoryNoteStore());
