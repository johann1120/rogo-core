// The CR store's transcripts in Postgres (_plans/one-cr-store.md 7.3): `change_requests.cr_transcripts`,
// a row per harness transcript file of an attempt's session, a child of the change request's `cr`
// row (deleting the change request deletes them); the bytes a blob of `shared.blobs` (scope
// `change-requests`, kind `transcript`), referenced by the change request under the role
// `transcript`, so a purge of the change request frees them. The only writer of the table.
//
// A session's copy is one transaction: the blobs, their references and the rows, or nothing. A file
// the session has copied already is kept as it is (`skipDuplicates` on the session, path and file),
// so the run's end and the sweep copying at once write it once.

import type { Prisma, PrismaClient } from '@prisma/client';
import { sha256 } from '../../../../shared/core/domain/content-digest.js';
import {
  PrismaBlobStore,
  readBlobsIn,
} from '../../../../shared/infrastructure/data/prisma/PrismaBlobStore.js';
import { CrStoreMissingError } from '../../../core/domain/cr-store/errors.js';
import type {
  CrTranscriptCopy,
  CrTranscriptFile,
  CrTranscriptKind,
  CrTranscriptState,
  CrUntranscribed,
  ICrTranscripts,
} from '../../../core/ports/CrStore.port.js';

const SCOPE = 'change-requests';
const OWNER_KIND = 'change_request';
const ROLE = 'transcript';
const TX_TIMEOUT_MS = 120_000;

type Row = Prisma.CrTranscriptGetPayload<Record<string, never>>;

function kindOf(value: string): CrTranscriptKind {
  if (value === 'transcript' || value === 'usage') return value;
  throw new Error(`cr_transcripts.kind holds an unknown value: ${value}`);
}

function stateOf(value: string): CrTranscriptState {
  if (value === 'copied' || value === 'missing' || value === 'too_large') return value;
  throw new Error(`cr_transcripts.state holds an unknown value: ${value}`);
}

function fileOf(row: Row): CrTranscriptFile {
  return {
    id: row.id,
    crId: row.crId,
    activityRecordId: row.activityRecordId,
    agentSessionId: row.agentSessionId,
    harness: row.harness,
    kind: kindOf(row.kind),
    state: stateOf(row.state),
    sourcePath: row.sourcePath,
    relativePath: row.relativePath,
    pathIndex: row.pathIndex,
    bytes: row.bytes,
    digest: row.digest,
    copiedAt: row.copiedAt,
  };
}

export class PrismaCrTranscripts implements ICrTranscripts {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly blobs = new PrismaBlobStore(prisma),
  ) {}

  async list(
    crId: string,
    filter: { readonly activityRecordId?: string; readonly agentSessionId?: string } = {},
  ): Promise<CrTranscriptFile[]> {
    const rows = await this.prisma.crTranscript.findMany({
      where: {
        crId,
        ...(filter.activityRecordId !== undefined && { activityRecordId: filter.activityRecordId }),
        ...(filter.agentSessionId !== undefined && { agentSessionId: filter.agentSessionId }),
      },
      orderBy: [{ agentSessionId: 'asc' }, { pathIndex: 'asc' }, { relativePath: 'asc' }],
    });
    return rows.map((row) => fileOf(row));
  }

  async save(crId: string, files: readonly CrTranscriptCopy[]): Promise<void> {
    if (files.length === 0) return;
    await this.prisma.$transaction(
      async (tx) => {
        // The change request's store row first: a copy of a change request with none is refused,
        // as the fake refuses it (the contract's "a missing row" case).
        const owner = await tx.crDocument.findUnique({ where: { crId }, select: { crId: true } });
        if (owner === null) throw new CrStoreMissingError(crId);
        const rows: Prisma.CrTranscriptCreateManyInput[] = [];
        for (const file of files) {
          const digest = file.content === null ? null : sha256(file.content);
          if (digest !== null && file.content !== null) {
            await this.blobs.putIn(tx, SCOPE, digest, file.content, ROLE);
            await this.blobs.refIn(tx, SCOPE, { kind: OWNER_KIND, id: crId }, ROLE, digest);
          }
          rows.push({
            crId,
            activityRecordId: file.activityRecordId,
            agentSessionId: file.agentSessionId,
            harness: file.harness,
            kind: file.kind,
            state: file.state,
            sourcePath: file.sourcePath,
            relativePath: file.relativePath,
            pathIndex: file.pathIndex,
            bytes: file.content === null ? file.bytes : file.content.byteLength,
            digest,
          });
        }
        await tx.crTranscript.createMany({ data: rows, skipDuplicates: true });
      },
      { timeout: TX_TIMEOUT_MS, maxWait: TX_TIMEOUT_MS },
    );
  }

  async content(crId: string, digest: string): Promise<Uint8Array | null> {
    const held = await this.prisma.crTranscript.findFirst({
      where: { crId, digest },
      select: { id: true },
    });
    if (held === null) return null;
    const blobs = await readBlobsIn(this.prisma, SCOPE, [digest]);
    const blob = blobs.get(digest);
    return blob?.value instanceof Uint8Array ? blob.value : null;
  }
}

// Ended attempts whose sessions reported transcript files and have no copied row, newest first: what
// the transcript sweep copies (`index.untranscribed`). Reads the harness's session rows
// (`agent_execution.agent_sessions`), never writes them.
export async function listUntranscribed(
  prisma: PrismaClient,
  since: Date,
  limit: number,
): Promise<CrUntranscribed[]> {
  return await prisma.$queryRaw<CrUntranscribed[]>`
    SELECT a.change_request_id AS "crId", a.id AS "activityRecordId"
      FROM agent_execution.agent_sessions s
      JOIN change_requests.activity_records a ON a.id = s.activity_record_id
      JOIN change_requests.cr d ON d.cr_id = a.change_request_id
     WHERE s.ended_at IS NOT NULL
       AND s.ended_at >= ${since}
       AND jsonb_typeof(s.transcript_files) = 'array'
       AND jsonb_array_length(s.transcript_files) > 0
       AND a.status <> 'in_progress'
       AND NOT EXISTS (
             SELECT 1 FROM change_requests.cr_transcripts t WHERE t.agent_session_id = s.id)
     GROUP BY a.change_request_id, a.id
     ORDER BY max(s.ended_at) DESC
     LIMIT ${limit}`;
}
