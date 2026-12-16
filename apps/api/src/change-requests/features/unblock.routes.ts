// `unblock_cr` and who paused it, for the CR page (_plans/dispatcher-keeps-work-moving.md 4.2, 4.4,
// 5.3):
//
//   POST /api/change-requests/:id/unblock  `{ mode }`: for a running change request that is stuck
//                                           or failed, what to do about it (`read`), or doing it
//                                           (`act`) — the one service the Dispatcher and the
//                                           `unblock_cr` tool call (`IUnblock`). The person who
//                                           sends the act is the approval a row that never acts
//                                           alone needs (`approvedBy`); the safety checks stay the
//                                           service's. The answer is the service's, as it is.
//   GET  /api/change-requests/:id/pause     who paused a paused change request: the Dispatcher,
//                                           with its reason and what clears it — the words
//                                           `explain_cr` says — or a person. Not paused, or
//                                           waiting at its stop point (no one's pause): `by: null`.
//
// A read of the change request is guarded as its other routes are. 404 for one that does not exist.

import {
  type CrPause,
  idParamSchema,
  type UnblockBody,
  type UnblockResult,
  unblockBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { actorOf } from '../../platform/features/middleware/actor.js';
import { validate } from '../../platform/features/middleware/validate.js';
import { actorId } from '../../shared/core/domain/actor.js';
import {
  dispatcherPauseWords,
  getDispatcherPauses,
} from '../../shared/core/ports/DispatcherPauses.port.js';
import { notFound } from '../../shared/features/_shared/httpErrors.js';
import { getChangeRequestService } from '../core/ports/ChangeRequestService.port.js';
import { getCrStateReader } from '../core/ports/CrStateReader.port.js';
import { getUnblock } from '../core/ports/Unblock.port.js';

import { unblockWire } from './unblock-wire.js';

export const unblockRouter: ExpressRouter = Router();

unblockRouter.post(
  '/:id/unblock',
  validate({ params: idParamSchema, body: unblockBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { mode } = req.body as UnblockBody;
    const cr = await getChangeRequestService().findById(id);
    if (!cr) throw notFound('ChangeRequest', id);
    const by = actorId(actorOf(req));
    const result = await getUnblock().unblock({
      changeRequestId: id,
      mode,
      by,
      ...(mode === 'act' && { approvedBy: by }),
    });
    const data: UnblockResult = unblockWire(result);
    res.json({ data });
  },
);

// A change request's number as the page names it; its id when it cannot be read.
async function displayOf(changeRequestId: string): Promise<string> {
  const cr = await getChangeRequestService().findById(changeRequestId);
  return cr === null ? changeRequestId : `CR-${String(cr.crNumber)}`;
}

unblockRouter.get('/:id/pause', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const cr = await getChangeRequestService().findById(id);
  if (!cr) throw notFound('ChangeRequest', id);
  const none: CrPause = { by: null };
  if (cr.status !== 'paused') {
    res.json({ data: none });
    return;
  }
  // Waiting at its stop point reads `paused` too: no one paused it.
  const projection = await getCrStateReader().read(id);
  if (projection?.state.park?.kind === 'stop_point') {
    res.json({ data: none });
    return;
  }
  const pauses = await getDispatcherPauses().liveOf([id]);
  const live = pauses.get(id);
  if (live === undefined) {
    const data: CrPause = { by: 'person', says: 'Paused by a person.' };
    res.json({ data });
    return;
  }
  const waitsFor = await Promise.all(live.waitsFor.map((w) => displayOf(w)));
  const { reason, clears } = dispatcherPauseWords(waitsFor);
  const data: CrPause = {
    by: 'dispatcher',
    says: `Paused by the Dispatcher: ${reason}.`,
    reason,
    clears,
    since: live.pausedAt.toISOString(),
  };
  res.json({ data });
});
