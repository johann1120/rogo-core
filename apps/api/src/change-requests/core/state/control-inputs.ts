import { type CrEvidenceRef, type CrStateInput, crStateInputSchema } from '@rogo/api-schemas';

import { getLogger } from '../../../logger.js';
import { withRunContext } from '../../../run-context.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import { CrNotControllableError } from '../../../shared/core/domain/errors.js';
import {
  getWorkflowEngine,
  WorkflowRunClosedError,
  WorkflowUpdateUnconfirmedError,
} from '../../../shared/core/ports/WorkflowEngine.port.js';
import { workflowIdFor } from '../domain/workflow-id.js';
import {
  type CrControlInputRow,
  type CrInputReceipt,
  getCrControlInputs,
} from '../ports/CrControlInputs.port.js';
import { type CrStateProjection, getCrStateReader } from '../ports/CrStateReader.port.js';
import { canonicalJson } from './projection.js';
import { currentStepKey } from './status.js';
import { applyStoppedWorkflowControl } from './stopped-workflow-controls.js';

export type CrControlAction<T = CrStateInput> = T extends CrStateInput
  ? Omit<T, 'id' | 'source' | 'generation' | 'parkId' | 'position'>
  : never;

export interface DeliverCrInput {
  changeRequestId: string;
  action: CrControlAction;
  source?: CrEvidenceRef;
  data?: Record<string, unknown>;
  // Callers that performed side effects against a particular park bind to that exact snapshot.
  projection?: CrStateProjection;
}

export async function deliverCrInput(request: DeliverCrInput): Promise<CrInputReceipt> {
  if (request.source !== undefined) {
    const existing = await getCrControlInputs().findBySource(
      request.changeRequestId,
      request.source,
    );
    if (existing !== null) {
      const envelopeFields = new Set(['id', 'source', 'generation', 'parkId', 'position']);
      const action = Object.fromEntries(
        Object.entries(existing.input).filter(([key]) => !envelopeFields.has(key)),
      );
      if (
        canonicalJson(action) !== canonicalJson(request.action) ||
        canonicalJson(existing.data) !== canonicalJson(request.data ?? {})
      ) {
        withRunContext({ changeRequestId: request.changeRequestId }, () => {
          getLogger().debug(
            { inputId: existing.input.id, source: request.source },
            'cr.input.source_conflict',
          );
        });
        throw new CrNotControllableError(request.changeRequestId, 'source-conflict');
      }
      return deliverStoredCrInput(existing);
    }
  }
  const projection = request.projection ?? (await getCrStateReader().read(request.changeRequestId));
  if (projection === null)
    throw new CrNotControllableError(request.changeRequestId, 'state-unavailable');
  const { state } = projection;
  const position = { stepKey: currentStepKey(state), cycle: state.position.cycle, seq: state.seq };
  const identity = JSON.stringify([
    state.crId,
    state.generation,
    state.park?.id ?? null,
    position,
    request.action,
    request.source ?? null,
    request.data ?? {},
  ]);
  const id = `input-${sha256(identity)}`;
  const input = crStateInputSchema.parse({
    ...request.action,
    id,
    source: request.source ?? { kind: 'control', id },
    generation: state.generation,
    parkId: state.park?.id ?? null,
    position,
  });
  const row = await getCrControlInputs().create({
    changeRequestId: state.crId,
    input,
    data: request.data ?? {},
  });
  return deliverStoredCrInput(row);
}

// In the change request's frame (run-logging 0.3): the receipt is logged as `cr.input.delivered`.
export function deliverStoredCrInput(row: CrControlInputRow): Promise<CrInputReceipt> {
  return withRunContext({ changeRequestId: row.changeRequestId }, () => deliverStored(row));
}

async function deliverStored(row: CrControlInputRow): Promise<CrInputReceipt> {
  // A restart closed the run it was for (activity-data-model Phase 6): the next run never gets it.
  if (row.disposition === 'superseded_by_restart') {
    return {
      accepted: false,
      inputId: row.input.id,
      generation: row.input.generation,
      seq: row.input.position.seq,
      reason: 'superseded_by_restart',
    };
  }
  if (row.receipt !== null && (row.disposition === 'applied' || row.disposition === 'refused'))
    return row.receipt;
  const started = Date.now();
  const stopped = await applyStoppedWorkflowControl(row);
  if (stopped !== null) return stopped;
  let receipt: CrInputReceipt;
  try {
    receipt = await getWorkflowEngine().update<CrInputReceipt>({
      workflowId: workflowIdFor(row.changeRequestId),
      update: 'crInput',
      updateId: row.input.id,
      args: [row.input],
      deadlineMs: 3000,
    });
  } catch (error) {
    if (
      error instanceof WorkflowRunClosedError ||
      error instanceof WorkflowUpdateUnconfirmedError
    ) {
      const applied = await applyStoppedWorkflowControl(row, true);
      if (applied !== null) return applied;
    }
    if (error instanceof WorkflowRunClosedError)
      throw new CrNotControllableError(row.changeRequestId, 'workflow-not-running', {
        cause: error,
      });
    throw error;
  }
  if (receipt.inputId !== row.input.id)
    throw new Error('CR update returned a different input identity');
  await getCrControlInputs().record(row.changeRequestId, row.input.id, receipt);
  getLogger().info(
    {
      inputId: row.input.id,
      kind: row.input.kind,
      accepted: receipt.accepted,
      ...(receipt.reason !== undefined && { reason: receipt.reason }),
      ...(receipt.applied !== undefined && { applied: receipt.applied }),
      generation: receipt.generation,
      seq: receipt.seq,
      durationMs: Date.now() - started,
    },
    'cr.input.delivered',
  );
  return receipt;
}

export async function requireCrInput(request: DeliverCrInput): Promise<CrInputReceipt> {
  const receipt = await deliverCrInput(request);
  if (!receipt.accepted)
    throw new CrNotControllableError(request.changeRequestId, receipt.reason ?? 'input-refused');
  return receipt;
}

// Pending delivery survives API restarts and a worker being unavailable. Every retry uses the
// stored envelope, so a late answer cannot release a later park or spend a second allowance.
export async function reconcileCrInputs(
  limit = 100,
): Promise<{ applied: number; pending: number }> {
  const rows = await getCrControlInputs().pending(limit);
  let applied = 0;
  let pending = 0;
  for (const row of rows) {
    try {
      await deliverStoredCrInput(row);
      applied += 1;
    } catch (error) {
      pending += 1;
      // Still pending: the next sweep retries it. Every failed try is said, with the input.
      withRunContext({ changeRequestId: row.changeRequestId }, () => {
        getLogger().warn(
          {
            err: error,
            inputId: row.input.id,
            kind: row.input.kind,
            pendingSince: row.createdAt,
          },
          'cr.input.redeliver_failed',
        );
      });
    }
  }
  return { applied, pending };
}
