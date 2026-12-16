// J4 — GET /api/debug/invariants/:crId. Runs the CR invariant oracle on demand
// and returns the violations (empty === healthy). The read-time counterpart to
// the continuous InvariantMonitor: an AI or operator can ask "is this CR
// internally consistent?" in one call.
//
// A debug surface, so it sits behind the standard /api auth (AUTH_BYPASS in
// dev); E1 adds healthAuth + redaction before any customer-facing exposure.

import { type Router as ExpressRouter, Router } from 'express';

import { getChangeRequestService } from '../../../change-requests/core/ports/ChangeRequestService.port.js';
import { notFound } from '../../../shared/features/_shared/httpErrors.js';

import { checkCrInvariantsForCr } from './invariantOracle.js';

export const invariantsRouter: ExpressRouter = Router();

invariantsRouter.get('/:crId', async (req, res, next) => {
  try {
    const { crId } = req.params;
    // Explicit existence check → structured 404 (matches the snapshot handler);
    // no silent empty result for an unknown CR.
    const cr = await getChangeRequestService().findById(crId);
    if (!cr) throw notFound('ChangeRequest', crId);
    const violations = await checkCrInvariantsForCr(crId);
    res.json({ data: { crId, ok: violations.length === 0, violations } });
  } catch (error) {
    next(error);
  }
});
