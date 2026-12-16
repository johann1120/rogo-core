import { SelectedEvidenceDocuments } from '../../src/change-requests/core/pipeline/in-flight/SelectedEvidenceDocuments.js';
import { FakeSelectedEvidenceDocuments } from '../../src/change-requests/core/ports/__fakes__/FakeSelectedEvidenceDocuments.js';
import { selectedEvidenceDocumentsContract } from './SelectedEvidenceDocuments.contract.js';

selectedEvidenceDocumentsContract('canonical reader', () => {
  const memory = new FakeSelectedEvidenceDocuments();
  const reader = new SelectedEvidenceDocuments(
    {
      revision: (cr, id) =>
        Promise.resolve(
          memory.revisions.get(id)?.changeRequestId === cr
            ? (memory.revisions.get(id) ?? null)
            : null,
        ),
    },
    {
      brief: (cr) => Promise.resolve(memory.briefs.get(cr) ?? null),
      delivery: (cr, id) => Promise.resolve(memory.deliveries.get(`${cr}:${id}`) ?? null),
    },
  );
  return {
    reader,
    revisions: memory.revisions,
    briefs: memory.briefs,
    deliveries: memory.deliveries,
  };
});
selectedEvidenceDocumentsContract('in-memory adapter', () => {
  const reader = new FakeSelectedEvidenceDocuments();
  return {
    reader,
    revisions: reader.revisions,
    briefs: reader.briefs,
    deliveries: reader.deliveries,
  };
});
