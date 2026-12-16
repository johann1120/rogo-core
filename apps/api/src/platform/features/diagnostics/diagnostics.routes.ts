// D4 — GET /api/diagnostics. A read-only "system right now" view (open sessions,
// attached tickets, concurrency-cap headroom, open interactive tickets). Behind
// the standard /api auth (JWT in prod, AUTH_BYPASS in dev); E1 adds healthAuth
// gating + redaction before any customer-facing exposure (it returns ticket
// correlationIds + activity types, not raw agent content, but it IS a debug
// surface).

import { type Router as ExpressRouter, Router } from 'express';

import { buildDiagnosticsReport } from './diagnostics.js';

export const diagnosticsRouter: ExpressRouter = Router();

diagnosticsRouter.get('/', async (_req, res, next) => {
  try {
    const report = await buildDiagnosticsReport();
    res.json({ data: report });
  } catch (error) {
    next(error);
  }
});
