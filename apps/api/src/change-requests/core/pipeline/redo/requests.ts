// A redo request, from the api's side (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 9a "A redo request"): after today's refusals (`features/change-requests/control.ts`), the
// preview is read again and a token that no longer matches is refused PREVIEW_CHANGED; the row
// is written, marking an older one not applied `superseded`, and the CR's open merge conflict is
// superseded; then today's signal is sent, unchanged. A signal that fails leaves the row `failed`.
//
// Under an execution id (_plans/change-request-agent-interface.md 2.7) a request is filed once: a
// repeat of the execution — an approval's execution recovered after a crash, a retried call —
// gets the request the first run filed, `reused`, and nothing is read, written or signalled
// again. Whatever that request's state, it is the execution's outcome: `failed` when its signal
// failed, unapplied while the workflow has not prepared it. A crash between the row and the
// signal leaves a request the workflow never heard of; the repeat does not send it, because a
// second `redoFromStep` after the first was prepared would rewind the run again.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { actorId, type RecordedActor } from '../../../../shared/core/domain/actor.js';
import type { RecordedDefinition } from '../../domain/definition-snapshot.js';
import { getBaseConflicts } from '../../ports/BaseConflicts.port.js';
import { getCrChangeNotifier } from '../../ports/CrChangeNotifier.port.js';
import type { RedoRequest } from '../../ports/RedoRequests.port.js';
import { getRedoRequests } from '../../ports/RedoRequests.port.js';

import { RedoPreviewChangedError } from './errors.js';
import { readRedoPreview } from './preview.js';
import type { RedoTarget } from './target.js';

const REASON_MAX = 600;

export interface RedoAsk {
  changeRequestId: string;
  definition: RecordedDefinition;
  target: RedoTarget;
  instructions: string | null;
  updateBase: boolean;
  // The token the person's preview carried; null when the caller showed none (the control bar's
  // Redo, until the redo dialog replaces it).
  previewToken: string | null;
  by: RecordedActor;
  // The agent interface's execution the redo runs under; absent for a person's redo.
  executionId?: string | null;
}

export interface FiledRedo {
  request: RedoRequest;
  // A repeat of an execution already filed: nothing was written or signalled now.
  reused: boolean;
}

export async function fileRedoRequest(
  ask: RedoAsk,
  send: (request: RedoRequest) => Promise<void>,
): Promise<FiledRedo> {
  const requests = getRedoRequests();
  const executionId = ask.executionId ?? null;
  if (executionId !== null) {
    const existing = await requests.findByExecutionId(executionId);
    if (existing !== null) return { request: existing, reused: true };
  }
  const preview = await readRedoPreview(ask.changeRequestId, ask.definition, ask.target);
  if (ask.previewToken !== null && ask.previewToken !== preview.previewToken) {
    throw new RedoPreviewChangedError(preview);
  }
  const input = {
    changeRequestId: ask.changeRequestId,
    stepIndex: ask.target.stepIndex,
    phaseId: ask.target.phaseId,
    stepKey: ask.target.stepKey,
    label: ask.target.label,
    instructions: ask.instructions,
    updateBase: ask.updateBase,
    replaces: preview,
    requestedBy: actorId(ask.by),
  };
  let request: RedoRequest;
  if (executionId === null) {
    request = await requests.create(input);
  } else {
    // Two calls racing past the lookup above: the loser gets the winner's request.
    const filed = await requests.createOnce(input, executionId);
    if (!filed.created) return { request: filed.request, reused: true };
    request = filed.request;
  }
  // The redo replaces whatever merge conflict the CR is parked on, whatever found it
  // (merge-conflict-with-main 1.8): its own run checks again. Before the signal, so it can never
  // supersede one the redone run has already raised.
  await getBaseConflicts().supersedeOpen(ask.changeRequestId);
  try {
    await send(request);
  } catch (error) {
    const reason = errorMessage(error);
    await requests.stamp(request.id, {
      outcome: 'failed',
      reason: `the signal failed: ${reason}`.slice(0, REASON_MAX),
    });
    throw error;
  }
  await getCrChangeNotifier().bump(ask.changeRequestId, 'redo.requested');
  return { request, reused: false };
}
