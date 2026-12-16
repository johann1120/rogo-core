// What the workers ask of a change request's redo requests
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a): the executor, whether the newest
// one blocks work; the context gatherer, the applied one's instructions for the redone step's
// first cycle. Reads only the requests: nothing here reaches git or the preview.

import type { RedoInstructions } from '../../../../agent-execution/core/domain/agent.js';
import { actorFromId, actorName } from '../../../../shared/core/domain/actor.js';
import type { IRedoRequests, RedoRequest } from '../../ports/RedoRequests.port.js';

import { RedoNotPreparedError } from './errors.js';
import { underPrefix } from './target.js';

// The newest request blocks every activity when its update from main conflicted (9a "A
// conflict"), or when prepareRedo began it (the old head kept) and could not finish.
export function blockingRedo(requests: readonly RedoRequest[]): RedoRequest | null {
  const newest = requests.toSorted((a, b) => a.number - b.number).at(-1);
  if (newest === undefined) return null;
  if (newest.outcome === 'update_conflicted') return newest;
  if (newest.outcome === 'failed' && newest.headBefore !== null) return newest;
  return null;
}

export function refusalOf(request: RedoRequest): string {
  if (request.outcome === 'update_conflicted') {
    return `Update from main conflicted in ${(request.conflict ?? []).join(', ')}`;
  }
  return `Redo ${String(request.number)} could not be prepared: ${request.reason ?? 'unknown'}`;
}

// Refuses an activity of a change request whose newest redo blocks work. The executor calls it
// before the handler runs.
export async function assertRedoPrepared(
  requests: Pick<IRedoRequests, 'list'>,
  changeRequestId: string,
): Promise<void> {
  const blocking = blockingRedo(await requests.list(changeRequestId));
  if (blocking !== null) throw new RedoNotPreparedError(refusalOf(blocking));
}

// The first cycle's key: an activity step runs only it; a gate's validators run cycle 1 and its
// producer's revise turns cycle 2 and later.
const FIRST_CYCLE = '/cycle-1';

// The applied request's instructions, for an activity of the target step's first cycle that
// starts after it was applied (9a "The instructions reach the step"): the activity step's own
// activity, each of a gate's cycle-1 validators, each phase's first step for the implementation.
// Not later cycles, not later steps: they read the redone step's outputs.
export function redoInstructionsFor(
  requests: readonly RedoRequest[],
  stepKey: string,
  startedAt: Date,
): RedoInstructions | null {
  const applied = requests
    .filter((r) => r.appliedAt !== null)
    .toSorted((a, b) => a.number - b.number)
    .at(-1);
  if (applied?.appliedAt == null || applied.instructions === null) return null;
  if (!stepKey.endsWith(FIRST_CYCLE) || !underPrefix(applied.stepKey, stepKey)) return null;
  if (startedAt.getTime() < applied.appliedAt.getTime()) return null;
  return {
    number: applied.number,
    // A person through a model is "<person> via chat" (11-rogo-toolsets).
    from: actorName(actorFromId(applied.requestedBy)),
    text: applied.instructions,
  };
}
