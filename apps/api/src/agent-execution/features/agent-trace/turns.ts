// The per-turn agent trace of one CR, without HTTP: `GET /:id/turns` (the
// machine surface in agent-trace.routes.ts) and the agent interface's
// `cr_events` both read it here.
//
// No tenant gate and no access audit line: those belong to the caller.
// The route runs `authorizeTraceAccess` (G7) on its request before it calls
// this; any other caller answers for its own gate.

import { getChangeRequestService } from '../../../change-requests/core/ports/ChangeRequestService.port.js';
import { notFound } from '../../../shared/features/_shared/httpErrors.js';
import type { AgentTurnRow } from '../../core/domain/agent-trace.js';
import { getAgentTraceRepository } from '../../core/ports/AgentTraceRepository.port.js';

export const DEFAULT_CR_TURN_LIMIT = 2000;

export async function requireCr(id: string): Promise<void> {
  const cr = await getChangeRequestService().findById(id);
  if (!cr) throw notFound('ChangeRequest', id);
}

// Every turn captured for the CR (across its activities), oldest first.
// Throws `notFound` for an unknown CR. A `limit` that is absent, not finite or
// not positive reads the default, 2000.
export async function turnsOf(
  changeRequestId: string,
  opts: { readonly limit?: number } = {},
): Promise<AgentTurnRow[]> {
  await requireCr(changeRequestId);
  const { limit } = opts;
  return getAgentTraceRepository().listTurnsForCr(
    changeRequestId,
    limit !== undefined && Number.isFinite(limit) && limit > 0 ? limit : DEFAULT_CR_TURN_LIMIT,
  );
}
