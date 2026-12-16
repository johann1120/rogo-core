// The CR store's evidence in Postgres (_plans/one-cr-store.md 6.6): each entry in its change
// request's document (`cr.doc.evidence`: kind, key, generation, digest), its content a blob
// (`shared.blobs`, scope `change-requests`, kind `evidence`) referenced by the change request — as
// large evidence always was, so deleting the change request frees it. A save is one Serializable
// transaction: the document's write (`evidenceSaved`, under the store's fence — the change request
// locked first, as every store write takes it), then the blob and its reference; a refused change
// writes neither.
//
// `readCrEvidenceIn` reads entries and contents on a caller's client or transaction: the
// dispatcher's admission hydrates accepted design evidence on its own captured transaction, never
// through a new connection or a global port.

import type { Prisma, PrismaClient } from '@prisma/client';
import type { CrViewEvidence } from '@rogo/api-schemas';

import type { BlobJson } from '../../../../shared/core/ports/BlobStore.port.js';
import {
  PrismaBlobStore,
  readBlobsIn,
} from '../../../../shared/infrastructure/data/prisma/PrismaBlobStore.js';
import { retryEventLogTransaction } from '../../../../shared/infrastructure/data/prisma/PrismaEventLog.js';
import type { CrChange } from '../../../core/domain/cr-store/changes.js';
import { parseCrView } from '../../../core/domain/cr-store/view.js';
import type { CrApplied, CrFence, ICrEvidenceStore } from '../../../core/ports/CrStore.port.js';
import { evidencePayloadOf } from '../../../core/state/cr-store-evidence.js';

const SCOPE = 'change-requests';
const OWNER_KIND = 'change_request';
const ROLE = 'evidence';

type Tx = Prisma.TransactionClient;
type ApplyIn = (tx: Tx, crId: string, fence: CrFence, change: CrChange) => Promise<CrApplied>;

export interface CrEvidenceRow {
  id: string;
  changeRequestId: string;
  payload: Record<string, unknown>;
  contentHash: string;
}

// The entries of `ids` the change requests' documents hold, with their contents, on `db`. An id no
// document of `crIds` holds is absent.
export async function readCrEvidenceIn(
  db: Pick<Tx, 'crDocument' | 'blob'>,
  crIds: readonly string[],
  ids: readonly string[],
): Promise<CrEvidenceRow[]> {
  const wanted = new Set(ids);
  if (wanted.size === 0 || crIds.length === 0) return [];
  const docs = await db.crDocument.findMany({
    where: { crId: { in: [...new Set(crIds)] } },
    select: { crId: true, doc: true },
  });
  const entries = docs.flatMap((row) =>
    (parseCrView(row.doc).evidence ?? [])
      .filter((entry) => wanted.has(entry.id))
      .map((entry) => ({ crId: row.crId, entry })),
  );
  const blobs = await readBlobsIn(
    db,
    SCOPE,
    entries.map(({ entry }) => entry.digest),
  );
  return entries.map(({ crId, entry }) => ({
    id: entry.id,
    changeRequestId: crId,
    payload: evidencePayloadOf(entry, blobs.get(entry.digest)?.value),
    contentHash: entry.digest,
  }));
}

export class PrismaCrEvidenceStore implements ICrEvidenceStore {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly applyIn: ApplyIn,
    private readonly blobs = new PrismaBlobStore(prisma),
  ) {}

  save(
    crId: string,
    fence: CrFence,
    entry: CrViewEvidence,
    content: Record<string, unknown>,
  ): Promise<CrApplied> {
    // A different change request can insert the same digest after this Serializable snapshot was
    // taken: the whole transaction is retried, so the fence, the blob and its reference agree.
    return retryEventLogTransaction(() =>
      this.prisma.$transaction(
        async (tx) => {
          const applied = await this.applyIn(tx, crId, fence, {
            kind: 'evidenceSaved',
            evidence: { ...entry, checked: true },
          });
          await this.blobs.putIn(tx, SCOPE, entry.digest, content as BlobJson, ROLE);
          await this.blobs.refIn(tx, SCOPE, { kind: OWNER_KIND, id: crId }, ROLE, entry.digest);
          return applied;
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  }

  async contents(_crId: string, digests: readonly string[]): Promise<Map<string, unknown>> {
    const blobs = await readBlobsIn(this.prisma, SCOPE, digests);
    return new Map([...blobs].map(([digest, blob]) => [digest, blob.value]));
  }
}
