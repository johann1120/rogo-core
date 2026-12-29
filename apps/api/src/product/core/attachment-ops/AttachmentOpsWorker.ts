import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { startSweep } from '../../../run-context.js';
import type { ISweepLeases } from '../../../shared/core/ports/SweepLeases.port.js';
import type { AttachmentOwner } from '../../../work-tracking/core/ports/Attachments.port.js';
import type { AttachmentOperation } from '../domain/types.js';
import type {
  AttachmentOpCursor,
  AttachmentOpResult,
  IAttachmentOps,
} from '../ports/AttachmentOps.port.js';
import type { OwnerFiles } from '../subject-files/file-subjects.js';

export class AttachmentOpsWorker {
  private readonly holder = randomUUID();
  constructor(
    private readonly deps: {
      ops: IAttachmentOps;
      files: OwnerFiles;
      leases: ISweepLeases;
      logger: Pick<Logger, 'warn'>;
      maxAttempts?: number;
    },
  ) {}
  private async process(row: AttachmentOperation): Promise<AttachmentOpResult | null> {
    const result = await this.deps.ops.process(row.id, this.deps.maxAttempts ?? 5, (operation) =>
      applyAttachmentOperation(this.deps.files, operation),
    );
    if (result !== null && (result.status === 'failed' || result.status === 'gave_up'))
      this.deps.logger.warn(
        {
          err: result.error,
          operationId: row.id,
          customerId: row.customerId,
          attempts: result.operation.attempts,
        },
        result.status === 'gave_up'
          ? 'product.attachment_op.gave_up'
          : 'product.attachment_op.failed',
      );
    return result;
  }
  async pass(): Promise<number> {
    const { ops, leases } = this.deps;
    if (!(await leases.acquire('product:attachment-ops', this.holder, 60_000))) return 0;
    let completed = 0,
      processed = 0;
    let after: AttachmentOpCursor | undefined;
    try {
      while (processed < 50) {
        const rows = await ops.pending(50, undefined, after);
        if (rows.length === 0) break;
        for (const row of rows) {
          after = { id: row.id };
          const result = await this.process(row);
          if (result === null) continue;
          processed++;
          if (result.status === 'done' || result.status === 'skipped') completed++;
          if (processed === 50) break;
        }
      }
      return completed;
    } finally {
      await leases.release('product:attachment-ops', this.holder);
    }
  }
}
function ownerOf(row: AttachmentOperation, side: 'from' | 'to'): AttachmentOwner | null {
  const kind = side === 'from' ? row.fromKind : row.toKind;
  const id = side === 'from' ? row.fromId : row.toId;
  return kind === null || id === null ? null : ({ kind, id } as AttachmentOwner);
}
export function startAttachmentOps(
  worker: AttachmentOpsWorker,
  _logger: Pick<Logger, 'warn'>,
  intervalMs = 10_000,
): () => void {
  // The execution facade records and logs rejection before swallowing it for the timer.
  const sweep = startSweep({
    name: 'product-attachment-ops',
    intervalMs,
    initial: true,
    overlap: 'skip',
    shutdown: 'drain',
    work: () => worker.pass(),
  });
  return () => {
    sweep.stop();
  };
}

export async function applyAttachmentOperation(
  files: OwnerFiles,
  operation: AttachmentOperation,
): Promise<void> {
  const source = ownerOf(operation, 'from');
  const destination = ownerOf(operation, 'to');
  let ids = operation.fileIds;
  if (ids.length === 0 && source !== null) {
    const held = await files.ofOwner(source);
    ids = held.map((file) => file.id);
  }
  if (destination !== null) await files.link(operation.customerId, destination, ids);
  if (
    source !== null &&
    operation.op !== 'link' &&
    (destination?.kind !== source.kind || destination.id !== source.id)
  )
    await files.unlink(
      operation.customerId,
      source,
      operation.fileIds.length > 0 ? ids : undefined,
    );
}
