// K1 — GET /api/debug/triage/:crId. Runs the read-only on-call triage agent on
// demand and returns its verdict + the typed evidence bundle it reasoned over.
// The one-call "what's wrong with this CR, and probably why?" surface — the
// verdict carries a severity, a suspected component, and ADVICE (never an action:
// triage is read-only; acting is the deferred K2 Operator).
//
// A cross-cutting debug surface, so it sits behind the standard /api auth
// (AUTH_BYPASS in dev); E1 adds healthAuth + redaction before any
// customer-facing exposure — same posture as the invariants / diagnostics
// surfaces.

import { type Router as ExpressRouter, Router } from 'express';

import { triageCr } from './triage.js';

export const triageRouter: ExpressRouter = Router();

triageRouter.get('/:crId', async (req, res, next) => {
  try {
    // The evidence gatherer's workflowStatus() performs the existence check and
    // throws a structured notFound for an unknown CR — no silent empty report.
    const report = await triageCr(req.params.crId);
    res.json({ data: report });
  } catch (error) {
    next(error);
  }
});
