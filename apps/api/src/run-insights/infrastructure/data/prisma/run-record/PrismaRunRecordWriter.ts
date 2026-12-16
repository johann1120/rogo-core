// RunRecordWriter on Postgres (_plans/cr-retro/run-analysis-service.md, 3.4). Inserts only: a
// stored part is skipped, a final capture kept, a second final record of a CR's generation refused
// in favour of the first (_plans/one-redo-always-available.md 1.8) — the database's trigger
// refuses anything else (rule.run-record-immutable).

import { Prisma, type PrismaClient } from '@prisma/client';

import type { PartRef } from '../../../../core/run-record/domain/manifest.js';
import type { NewPart } from '../../../../core/run-record/domain/part.js';
import type {
  AttemptCapture,
  CrIdentity,
  NewRecord,
} from '../../../../core/run-record/domain/records.js';
import type { RunRecordWriter } from '../../../../core/run-record/ports/RunRecordWriter.port.js';

export class PrismaRunRecordWriter implements RunRecordWriter {
  constructor(private readonly prisma: PrismaClient) {}

  async putParts(parts: readonly NewPart[]): Promise<void> {
    if (parts.length === 0) return;
    await this.prisma.runRecordPart.createMany({
      data: parts.map((part) => ({
        digest: part.digest,
        kind: part.kind,
        encoding: part.encoding,
        bytes: part.bytes,
        ...(part.encoding === 'json'
          ? { bodyJson: (part.json ?? null) as Prisma.InputJsonValue }
          : { bodyBlob: new Uint8Array(part.blob ?? new Uint8Array()) }),
      })),
      skipDuplicates: true,
    });
  }

  async putAttemptCapture(capture: AttemptCapture): Promise<'written' | 'kept'> {
    const parts = JSON.stringify(capture.parts);
    const gaps = JSON.stringify(capture.gaps);
    // Inserted, or replacing an incomplete capture; a final one is left alone (the WHERE).
    const rows = await this.prisma.$queryRaw<{ written: boolean }[]>`
      INSERT INTO run_insights.attempt_captures
        (activity_record_id, attempt_number, change_request_id, state, tries, captured_at, parts, gaps)
      VALUES (${capture.activityRecordId}::uuid, ${capture.attemptNumber}, ${capture.changeRequestId}::uuid,
              ${capture.state}, ${capture.tries}, ${capture.capturedAt}, ${parts}::jsonb, ${gaps}::jsonb)
      ON CONFLICT (activity_record_id, attempt_number) DO UPDATE
        SET state = EXCLUDED.state,
            tries = run_insights.attempt_captures.tries + 1,
            captured_at = EXCLUDED.captured_at,
            parts = EXCLUDED.parts,
            gaps = EXCLUDED.gaps
        WHERE run_insights.attempt_captures.state = 'incomplete'
      RETURNING true AS written`;
    return rows.length > 0 ? 'written' : 'kept';
  }

  async putRecord(
    record: NewRecord,
    refs: readonly PartRef[],
  ): Promise<{ recordId: string; created: boolean }> {
    const generation = record.generation ?? 0;
    if (record.kind === 'final') {
      const existing = await this.finalId(record.changeRequestId, generation);
      if (existing !== null) return { recordId: existing, created: false };
    }
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.runRecord.create({
          data: {
            id: record.id,
            changeRequestId: record.changeRequestId,
            crNumber: record.crNumber,
            customerId: record.customerId,
            repositoryId: record.repositoryId,
            kind: record.kind,
            generation,
            asOf: record.asOf,
            crStatus: record.crStatus,
            schemaVersion: record.manifest.schemaVersion,
            manifest: record.manifest as unknown as Prisma.InputJsonObject,
            manifestDigest: record.manifestDigest,
            gaps: record.gaps as unknown as Prisma.InputJsonArray,
          },
        });
        if (refs.length > 0) {
          await tx.runRecordPartRef.createMany({
            data: refs.map((ref) => ({ recordId: record.id, role: ref.role, digest: ref.digest })),
          });
        }
        if (record.kind === 'final') {
          await tx.runRecordSealedOutbox.create({
            data: { recordId: record.id, changeRequestId: record.changeRequestId },
          });
        }
      });
      return { recordId: record.id, created: true };
    } catch (error) {
      // Another seal won the one final record of the CR's generation.
      if (
        record.kind === 'final' &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existing = await this.finalId(record.changeRequestId, generation);
        if (existing !== null) return { recordId: existing, created: false };
      }
      throw error;
    }
  }

  async noteCrIdentity(identity: Omit<CrIdentity, 'deletedAt' | 'row'>): Promise<void> {
    await this.prisma.runRecordCrIdentity.createMany({
      data: [
        {
          changeRequestId: identity.changeRequestId,
          crNumber: identity.crNumber,
          customerId: identity.customerId,
          repositoryId: identity.repositoryId,
          baseSha: identity.baseSha,
          startedAt: identity.startedAt,
        },
      ],
      skipDuplicates: true,
    });
  }

  private async finalId(changeRequestId: string, generation: number): Promise<string | null> {
    const found = await this.prisma.runRecord.findFirst({
      where: { changeRequestId, kind: 'final', generation },
      select: { id: true },
    });
    return found?.id ?? null;
  }
}
