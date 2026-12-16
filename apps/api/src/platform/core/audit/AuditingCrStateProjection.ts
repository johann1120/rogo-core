// A witness to the one committed projection writer. Retries may re-publish its outbox
// event, but only a newly applied status transition emits this audit fact.
import type { CrProgressState } from '@rogo/api-schemas';
import type { CrChange } from '../../../change-requests/core/domain/cr-store/changes.js';
import type { WorkflowEvent } from '../../../change-requests/core/domain/workflow.js';
import type {
  CrChangesWrite,
  CrProjectionWrite,
  ICrStateProjection,
} from '../../../change-requests/core/ports/CrStateProjection.port.js';
import type { CrFence } from '../../../change-requests/core/ports/CrStore.port.js';
import type { IScopeContextResolver } from '../../../change-requests/core/ports/ScopeContextResolver.port.js';
import { crLogger } from '../../../logger.js';
import { shortDigest } from '../../../shared/core/domain/content-digest.js';
import { emitAudit } from '../ports/AuditEmitter.port.js';
import { systemText } from './text.js';

export class AuditingCrStateProjection implements ICrStateProjection {
  constructor(
    private readonly inner: ICrStateProjection,
    private readonly scope: () => IScopeContextResolver,
  ) {}

  async project(
    state: CrProgressState,
    correlationId: string,
    reason?: string,
  ): Promise<CrProjectionWrite> {
    const write = await this.inner.project(state, correlationId, reason);
    await this.emit(write);
    return write;
  }

  async cancelDraft(
    state: CrProgressState,
    correlationId: string,
    reason?: string,
  ): Promise<CrProjectionWrite> {
    const write = await this.inner.cancelDraft(state, correlationId, reason);
    await this.emit(write);
    return write;
  }

  async reserveRestart(
    expectedGeneration: number,
    state: CrProgressState,
    correlationId: string,
  ): Promise<CrProjectionWrite> {
    const write = await this.inner.reserveRestart(expectedGeneration, state, correlationId);
    await this.emit(write);
    return write;
  }

  // The workflow's checkpoint (one-cr-store 8.3): each status change its write made.
  async applyChanges(
    crId: string,
    fence: CrFence,
    changes: readonly CrChange[],
  ): Promise<CrChangesWrite> {
    const write = await this.inner.applyChanges(crId, fence, changes);
    if (write.outcome === 'applied')
      for (const event of write.events)
        if (event.type === 'cr.state.changed') await this.emitEvent(crId, event, write.title);
    return write;
  }

  private async emit(write: CrProjectionWrite): Promise<void> {
    const event = write.event;
    if (write.outcome !== 'applied' || event === undefined) return;
    await this.emitEvent(write.projection.state.crId, event, write.title);
  }

  private async emitEvent(crId: string, event: WorkflowEvent, title: string): Promise<void> {
    const { fromStatus, toStatus, reason } = event.data;
    if (typeof fromStatus !== 'string' || typeof toStatus !== 'string' || fromStatus === toStatus)
      return;
    // An unavailable scope lookup cannot change the already-committed result.
    let org = null;
    try {
      org = await this.scope().resolve(crId);
    } catch (error: unknown) {
      // Emit without org (run-logging 14.3: logged, the same fallback).
      crLogger(crId).warn({ err: error }, 'audit.scope_resolve.failed');
    }
    emitAudit({
      type: 'cr.status_changed',
      subject: { changeRequestId: crId },
      payload: {
        fromStatus,
        toStatus,
        projectionEventId: event.eventId,
        ...(typeof reason === 'string' ? { reason: systemText(reason) } : {}),
        ...(org === null
          ? {}
          : {
              org: {
                clientId: org.clientId,
                customerId: org.customerId,
                customerName: org.customerName,
                productId: org.productId,
                projectId: org.projectId,
                repositoryId: org.repositoryId,
              },
            }),
        titleDigest: shortDigest(title, 16),
      },
    });
  }
}
