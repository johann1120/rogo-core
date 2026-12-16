import { Prisma, type PrismaClient } from '@prisma/client';
import type {
  IOverlapSourceContentReader,
  IOverlapSourceReader,
} from '../../../../dispatch/core/ports/OverlapSources.port.js';
import { canonicalJson } from '../../../../shared/core/domain/content-digest.js';
import type {
  IPriorOutputReader,
  PhaseOutput,
} from '../../../core/ports/PriorOutputReader.port.js';
import { findAttemptsIn } from './PrismaCrStoreAttempts.js';
import { overlapSourceCaptureIn } from './PrismaCrStoreOverlapSources.js';
import { currentRunOf } from './PrismaCrStoreRunScope.js';
import { runPhaseViewOf } from './PrismaCrStoreRuns.js';
import { PrismaProducedDocumentRepository } from './PrismaProducedDocumentRepository.js';
import { readProjectedProducerDeliveries } from './projected-design-outputs.js';

// Latest SUCCESSFUL record wins (design-stage machinery §3.1): a gate cycle
// can produce several records for the same activity type, and the consumer
// wants the one that actually stood. `completedAt` desc, with `createdAt` as
// the tie-break for rows a legacy path never stamped. A panel member's record
// never stands for its type (the store's `notPanelMember`, NULL-safe: proven on Postgres over every
// shape of `input_data` by test/e2e/change-requests/prior-output-reader.contract.e2e.spec.ts). Only the change request's current run answers
// (_plans/activity-data-model.md 5.1): a prompt never reads an earlier run's design; the ordering
// still picks among the run's records, so a newer unaccepted output never displaces the accepted.
const LATEST_FIRST = [
  { by: 'completedAt', desc: true },
  { by: 'createdAt', desc: true },
] as const;

export class PrismaPriorOutputReader
  implements IPriorOutputReader, IOverlapSourceReader, IOverlapSourceContentReader
{
  constructor(private readonly prisma: PrismaClient) {}

  prepare(crId: string): Promise<void> {
    return new PrismaProducedDocumentRepository(this.prisma).prepareSourceHashes(crId);
  }

  capture(crId: string) {
    return this.prisma.$transaction((tx) => overlapSourceCaptureIn(tx, crId), {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });
  }

  async brief(crId: string): Promise<string | null> {
    const cr = await this.prisma.changeRequest.findUnique({
      where: { id: crId },
      select: { requirements: true },
    });
    return cr?.requirements ?? null;
  }

  async delivery(crId: string, recordId: string): Promise<Record<string, unknown> | null> {
    const current = await readProjectedProducerDeliveries(
      this.prisma,
      [crId],
      undefined,
      undefined,
      undefined,
      'known',
    );
    return current.get(crId)?.find((one) => one.recordId === recordId)?.output ?? null;
  }

  publishIfCurrent(
    _crId: string,
    identity: import('../../../../dispatch/core/ports/OverlapSources.port.js').OverlapSourceCapture['identity'],
    publish: (transaction: unknown) => Promise<void>,
  ): Promise<boolean> {
    if (_crId !== identity.changeRequestId) return Promise.resolve(false);
    return this.publishPairIfCurrent([identity], publish);
  }

  publishPairIfCurrent(
    identities: readonly import('../../../../dispatch/core/ports/OverlapSources.port.js').OverlapSourceCapture['identity'][],
    publish: (transaction: unknown) => Promise<void>,
  ): Promise<boolean> {
    const ordered = [...identities].toSorted((a, b) =>
      a.changeRequestId.localeCompare(b.changeRequestId),
    );
    return this.prisma.$transaction(async (tx) => {
      for (const identity of ordered) {
        const crId = identity.changeRequestId;
        await tx.$queryRaw`SELECT id FROM change_requests.change_requests WHERE id = ${crId}::uuid FOR SHARE`;
        const current = await overlapSourceCaptureIn(tx, crId, true);
        if (current === null || canonicalJson(current.identity) !== canonicalJson(identity))
          return false;
      }
      await publish(tx);
      return true;
    });
  }

  async latestOutput(
    changeRequestId: string,
    activityType: string,
  ): Promise<Record<string, unknown> | null> {
    const run = await currentRunOf(this.prisma, changeRequestId);
    const [row] = await findAttemptsIn(this.prisma, {
      crId: changeRequestId,
      activityType,
      status: 'success',
      notPanelMember: true,
      runScope: run,
      orderBy: LATEST_FIRST,
      limit: 1,
    });
    return objectOutput(row?.outputData);
  }

  async latestCrLevelOutput(
    changeRequestId: string,
    activityType: string,
  ): Promise<Record<string, unknown> | null> {
    const run = await currentRunOf(this.prisma, changeRequestId);
    const [row] = await findAttemptsIn(this.prisma, {
      crId: changeRequestId,
      activityType,
      status: 'success',
      phaseId: null,
      notPanelMember: true,
      runScope: run,
      orderBy: LATEST_FIRST,
      limit: 1,
    });
    return objectOutput(row?.outputData);
  }

  // Each current phase's latest successful record — the same ordering, read once and kept per
  // phase: the first row met for a phase is its latest.
  async latestOutputsPerPhase(
    changeRequestId: string,
    activityType: string,
  ): Promise<PhaseOutput[]> {
    const [run, view] = await Promise.all([
      currentRunOf(this.prisma, changeRequestId),
      runPhaseViewOf(this.prisma, changeRequestId),
    ]);
    // The live phases, by id, from the CR store document (one-cr-store 6.2).
    const live = new Map(
      (view.phases ?? [])
        .filter((phase) => phase.supersededAt === null)
        .map((phase) => [phase.id, phase.phaseNumber]),
    );
    const rows = await findAttemptsIn(this.prisma, {
      crId: changeRequestId,
      activityType,
      status: 'success',
      phaseIds: [...live.keys()],
      notPanelMember: true,
      runScope: run,
      orderBy: LATEST_FIRST,
    });
    const byPhase = new Map<string, PhaseOutput | null>();
    for (const row of rows) {
      const phaseNumber = row.phaseId === null ? undefined : live.get(row.phaseId);
      if (row.phaseId === null || phaseNumber === undefined || byPhase.has(row.phaseId)) continue;
      const output = objectOutput(row.outputData);
      byPhase.set(
        row.phaseId,
        output === null ? null : { phaseId: row.phaseId, phaseNumber, recordId: row.id, output },
      );
    }
    return [...byPhase.values()]
      .filter((entry): entry is PhaseOutput => entry !== null)
      .toSorted((a, b) => a.phaseNumber - b.phaseNumber);
  }
}

// A record's outputData when it is an object; null for none, a list or a scalar.
function objectOutput(
  output: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  return output ?? null;
}
