// Pause/Cancel do not depend on a broken workflow accepting an Update. Stop its exact
// execution first, then apply the durable input at the CR store's generation/version fence.
import type { CrProgressState } from '@rogo/api-schemas';

import { getLogger } from '../../../logger.js';
import { CrNotControllableError } from '../../../shared/core/domain/errors.js';
import { getEventPublisher } from '../../../shared/core/ports/EventPublisher.port.js';
import {
  getWorkflowEngine,
  type WorkflowRun,
  WorkflowRunClosedError,
} from '../../../shared/core/ports/WorkflowEngine.port.js';
import type { CrChange } from '../domain/cr-store/changes.js';
import { progressOps } from '../domain/cr-store/progress-ops.js';
import { workflowIdFor } from '../domain/workflow-id.js';
import { cancelledCrState, finishCrCancellation } from '../pipeline/cancel-stopped-cr.js';
import type { CrControlInputRow, CrInputReceipt } from '../ports/CrControlInputs.port.js';
import { type CrRead, CrStaleVersionError, getCrStore } from '../ports/CrStore.port.js';
import { clearFor } from './clear.js';
import { controlInputRowOf } from './cr-store-control-inputs.js';
import { acceptInput } from './input.js';
import { canonicalJson } from './projection.js';

export async function applyStoppedWorkflowControl(
  row: CrControlInputRow,
  force = false,
  remaining = 3,
): Promise<CrInputReceipt | null> {
  if (row.input.kind !== 'pause' && row.input.kind !== 'cancel') return null;
  const engine = getWorkflowEngine();
  const workflowId = workflowIdFor(row.changeRequestId);
  const run = await engine.describeRun(workflowId);
  if (await usesWorkflow(run, workflowId, force)) return null;
  await assertControlIdentity(row, run);
  if (run !== null && ['running', 'unknown', 'continued_as_new'].includes(run.status)) {
    try {
      await engine.terminate(
        workflowId,
        `${row.input.kind} requested through CR controls`,
        run.runId,
      );
    } catch (error) {
      if (!(error instanceof WorkflowRunClosedError)) throw error;
      getLogger().debug(
        { err: error, workflowId, inputId: row.input.id },
        'cr.control.execution_already_closed',
      );
      // A successor must be checked again before writing progress.
      if (remaining === 0)
        throw new CrNotControllableError(row.changeRequestId, 'state-changed', { cause: error });
      return applyStoppedWorkflowControl(row, force, remaining - 1);
    }
  }
  getLogger().info(
    { workflowId, runId: run?.runId, inputId: row.input.id, kind: row.input.kind },
    'cr.control.execution_stopped',
  );
  return applyControl(row);
}

async function usesWorkflow(
  run: WorkflowRun | null,
  workflowId: string,
  force: boolean,
): Promise<boolean> {
  // These statuses do not prove absence of a successor execution.
  if (run?.status === 'unknown' || run?.status === 'continued_as_new') return !force;
  if (run?.status !== 'running' || force) return false;
  const health = await getWorkflowEngine().health(workflowId);
  return !health.stuck;
}

async function assertControlIdentity(
  row: CrControlInputRow,
  run: WorkflowRun | null,
): Promise<void> {
  const current = await getCrStore().read(row.changeRequestId);
  if (current?.generation !== row.input.generation)
    throw new CrNotControllableError(row.changeRequestId, 'state-changed');
  if (run?.generation != null && run.generation !== current.generation)
    throw new CrNotControllableError(row.changeRequestId, 'state-changed');
  const epoch = row.data['executionEpoch'];
  if (typeof epoch === 'number' && epoch !== current.view.progress?.state.executionEpoch)
    throw new CrNotControllableError(row.changeRequestId, 'state-changed');
}

async function nextState(
  state: CrProgressState,
  row: CrControlInputRow,
  at: string,
): Promise<{ state: CrProgressState; receipt: CrInputReceipt }> {
  const accepted = acceptInput(state, row.input);
  if (!accepted.receipt.accepted) return accepted;
  const next =
    row.input.kind === 'cancel'
      ? await cancelledCrState(
          accepted.state,
          `control:${row.input.id}:park:${state.park?.id ?? 'none'}`,
          at,
        )
      : clearFor(accepted.state, { kind: 'pause', inputId: row.input.id, at }).state;
  return { state: next, receipt: { ...accepted.receipt, applied: true, seq: next.seq } };
}

async function applyControl(row: CrControlInputRow): Promise<CrInputReceipt> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const receipt = await applyOnce(row);
      if (receipt !== null) return receipt;
    } catch (error) {
      if (!(error instanceof CrStaleVersionError)) throw error;
      getLogger().debug({ err: error, inputId: row.input.id }, 'cr.control.state_changed');
    }
  }
  throw new CrNotControllableError(row.changeRequestId, 'state-changed');
}

async function applyOnce(row: CrControlInputRow): Promise<CrInputReceipt | null> {
  const store = getCrStore();
  const read = await store.read(row.changeRequestId);
  const state = read?.view.progress?.state;
  if (state === undefined || read?.generation !== row.input.generation)
    throw new CrNotControllableError(row.changeRequestId, 'state-changed');
  const saved = read.view.inputs?.find((input) => input.id === row.input.id);
  if (
    saved?.receipt != null &&
    (saved.disposition === 'applied' || saved.disposition === 'refused')
  ) {
    await finishControl(row, state, false);
    return controlInputRowOf(row.changeRequestId, saved).receipt;
  }
  const at = new Date().toISOString();
  const result = await nextState(state, row, at);
  // Retaining a cancelled park writes evidence. Re-read its version without rebasing the
  // decision over a concurrent progress change or recovery generation.
  const fresh = await store.read(row.changeRequestId);
  if (fresh?.generation !== read.generation)
    throw new CrNotControllableError(row.changeRequestId, 'state-changed');
  if (canonicalJson(fresh.view.progress?.state) !== canonicalJson(state)) return null;
  return writeControl(row, fresh, state, result, at);
}

async function writeControl(
  row: CrControlInputRow,
  fresh: CrRead,
  state: CrProgressState,
  result: { state: CrProgressState; receipt: CrInputReceipt },
  at: string,
): Promise<CrInputReceipt> {
  const store = getCrStore();
  const changes: CrChange[] = [];
  const ops = progressOps(state, result.state);
  if (ops.length > 0)
    changes.push({
      kind: 'progressAdvanced',
      from: { generation: state.generation, seq: state.seq },
      ops: ops.map((op) => ({ ...op, path: [...op.path] })),
      correlationId: state.correlationId,
      at,
      reason: `${row.input.kind} requested while the workflow was stopped`,
    });
  changes.push({
    kind: 'inputRecorded',
    inputId: row.input.id,
    disposition: result.receipt.accepted ? 'applied' : 'refused',
    receipt: { ...result.receipt },
    at,
  });
  const applied = await store.applyChanges(
    row.changeRequestId,
    {
      generation: fresh.generation,
      version: fresh.version,
      opId: `control:${row.input.id}:stopped`,
    },
    changes,
  );
  for (const event of applied.events ?? []) await getEventPublisher().publish(event);
  if (result.receipt.accepted) await finishControl(row, result.state, true);
  getLogger().info(
    { inputId: row.input.id, kind: row.input.kind, accepted: result.receipt.accepted },
    'cr.control.applied_without_workflow',
  );
  return result.receipt;
}

async function finishControl(
  row: CrControlInputRow,
  state: CrProgressState,
  changed: boolean,
): Promise<void> {
  if (
    row.input.kind !== 'cancel' ||
    state.lifecycle.kind !== 'terminal' ||
    state.lifecycle.outcome !== 'cancelled'
  )
    return;
  await finishCrCancellation(
    row.changeRequestId,
    {
      eventId: `cr:${state.crId}:generation:${String(state.generation)}:seq:${String(state.seq)}:terminal`,
      type: 'cr.workflow.cancelled',
      correlationId: state.correlationId,
      changeRequestId: state.crId,
      occurredAt: state.lifecycle.at,
      data: {},
    },
    changed,
  );
}
