import { SelectedEvidenceDocuments } from '../../pipeline/in-flight/SelectedEvidenceDocuments.js';
import type { ProducedDocumentRevision } from '../ProducedDocumentRepository.port.js';

// In-memory source adapters reuse the canonical validation/selection owner.
export class FakeSelectedEvidenceDocuments extends SelectedEvidenceDocuments {
  readonly revisions: Map<string, ProducedDocumentRevision>;
  readonly briefs: Map<string, string>;
  readonly deliveries: Map<string, Record<string, unknown>>;
  constructor() {
    const revisions = new Map<string, ProducedDocumentRevision>();
    const briefs = new Map<string, string>();
    const deliveries = new Map<string, Record<string, unknown>>();
    super(
      {
        revision: (crId, id) => {
          const row = revisions.get(id);
          return Promise.resolve(row?.changeRequestId === crId ? structuredClone(row) : null);
        },
      },
      {
        brief: (crId) => Promise.resolve(briefs.get(crId) ?? null),
        delivery: (crId, id) =>
          Promise.resolve(structuredClone(deliveries.get(`${crId}:${id}`) ?? null)),
      },
    );
    this.revisions = revisions;
    this.briefs = briefs;
    this.deliveries = deliveries;
  }
}
