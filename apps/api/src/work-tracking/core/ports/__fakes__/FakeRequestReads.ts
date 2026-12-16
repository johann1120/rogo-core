import { RecordedAuthorResolver } from '../../work-items/authors.js';
import { FakeWorkItemNoteStore } from '../../work-items/ports/__fakes__/FakeWorkItemNoteStore.js';
import { FakeWorkItemStore } from '../../work-items/ports/__fakes__/FakeWorkItemStore.js';
import { WorkItemRequestReads } from '../../work-items/request-reads.js';

export class FakeRequestReads extends WorkItemRequestReads {
  constructor(readonly store = new FakeWorkItemStore()) {
    const notes = new FakeWorkItemNoteStore((id) => store.items.get(id)?.customerId ?? null);
    const authors = new RecordedAuthorResolver(() => ({ find: async () => new Map() }));
    super({
      store: () => store,
      notes: () => notes,
      authors: () => authors,
      attachments: () => ({ ofOwner: async () => [] }),
    });
  }
}
