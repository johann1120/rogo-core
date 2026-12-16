// The suggestion beside a park (_plans/jev/jev-pilots-implementation.md 4.4):
//
//   GET /api/change-requests/:id/park-suggestion   the current park's `next_action` answer — its
//                                                  top options, their probabilities, the band, the
//                                                  answering model and the decision — or `none`.
//
// A read of the change request, guarded as its other reads are: no `allowsSystems()`, so every
// System is refused. 404 for a change request that does not exist. Advisory: nothing here acts.

import { idParamSchema, type ParkSuggestion } from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { validate } from '../../platform/features/middleware/validate.js';
import { notFound } from '../../shared/features/_shared/httpErrors.js';
import { parkSuggestionOf } from '../core/decide/park-triage/suggestion.js';
import { getChangeRequestService } from '../core/ports/ChangeRequestService.port.js';

export const parkSuggestionRouter: ExpressRouter = Router();

parkSuggestionRouter.get(
  '/:id/park-suggestion',
  validate({ params: idParamSchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const cr = await getChangeRequestService().findById(id);
    if (!cr) throw notFound('ChangeRequest', id);
    const data: ParkSuggestion = await parkSuggestionOf(cr);
    res.json({ data });
  },
);
