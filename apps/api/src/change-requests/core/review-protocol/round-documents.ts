import {
  type DocumentProfile,
  documentProfileSchema,
} from '../../../governance/core/document-driven-governance/profile.js';
import type {
  DocumentRound,
  IDocumentRounds,
} from '../../../governance/core/ports/DocumentRounds.port.js';
import type { ICrAttempts } from '../ports/CrStore.port.js';

/** Snapshot per round, activity and seat; retries and person-answer attempts keep that snapshot. */
export class RoundDocuments implements IDocumentRounds {
  private readonly pending = new Map<string, Promise<DocumentProfile | null>>();
  constructor(
    private readonly store: () => {
      attempts: Pick<ICrAttempts, 'get' | 'placementOf' | 'find' | 'update'>;
    },
  ) {}

  async resolve(
    round: DocumentRound,
    fresh: () => Promise<DocumentProfile | null>,
  ): Promise<DocumentProfile | null> {
    const attempts = this.store().attempts;
    const record = await attempts.get(round.activityRecordId);
    if (record === null) return fresh();
    const placement = await attempts.placementOf(round.changeRequestId, record.id);
    const key =
      placement === null
        ? record.id
        : `${round.changeRequestId}:${placement.roundId}:${record.activityType}:${placement.seatKind}:${placement.seatKey}`;
    const underway = this.pending.get(key);
    if (underway !== undefined) return structuredClone(await underway);
    const result = (async () => {
      const earlier =
        placement === null
          ? [record]
          : await attempts.find({
              crId: round.changeRequestId,
              roundId: placement.roundId,
              activityType: record.activityType,
              seat: { kind: placement.seatKind, key: placement.seatKey },
              orderBy: [{ by: 'createdAt' }, { by: 'id' }],
            });
      for (const prior of earlier) {
        const saved = prior.documentsDelivered?.['roundProfile'];
        if (saved === null) return null;
        if (saved !== undefined) return documentProfileSchema.parse(saved);
      }
      const profile = await fresh();
      await attempts.update(record.id, {
        documentsDelivered: { ...record.documentsDelivered, roundProfile: profile },
      });
      return profile;
    })();
    this.pending.set(key, result);
    try {
      return structuredClone(await result);
    } finally {
      if (this.pending.get(key) === result) this.pending.delete(key);
    }
  }
}
