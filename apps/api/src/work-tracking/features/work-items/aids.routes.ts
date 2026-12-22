// The model's aids in the work item form
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 3b), mounted at
// `/api/work-items/aids`: each takes the draft as far as it has got and returns
// suggestions, each with its reason. An answer the model cannot give is an
// empty list, never an error: a form never waits for the model.
//
// A new request from the pane cancels the one in flight (the browser aborts
// it); a closed connection aborts the question here, so a model is not left
// answering nobody.

import { type AidDraft, aidDraftSchema } from '@rogo/api-schemas';
import type { Response } from 'express';
import { type Router as ExpressRouter, Router } from 'express';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import { similarWork } from '../../core/work-items/aids/similar-work.js';
import { suggestFunctionalAreas } from '../../core/work-items/aids/suggest-functional-areas.js';

export const aidsRouter: ExpressRouter = Router();

// Aborts when the client goes away before the answer is sent.
function abortOnClose(res: Response): AbortSignal {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) controller.abort();
  });
  return controller.signal;
}

aidsRouter.post('/similar-work', validate({ body: aidDraftSchema }), async (req, res) => {
  const suggestions = await similarWork(req.body as AidDraft, viewerOf(res), abortOnClose(res));
  res.json({ data: { suggestions } });
});

aidsRouter.post(
  '/suggest-functional-areas',
  validate({ body: aidDraftSchema }),
  async (req, res) => {
    const suggestions = await suggestFunctionalAreas(
      req.body as AidDraft,
      viewerOf(res),
      abortOnClose(res),
    );
    res.json({ data: { suggestions } });
  },
);
