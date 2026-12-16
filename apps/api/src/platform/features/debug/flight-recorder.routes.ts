// B3 — GET /api/debug/flight-recorder/:correlationId. The LIVE pull of a
// correlationId's in-memory breadcrumb ring, so an AI can inspect a session's
// fine-grained trail BEFORE any trigger flushes it (the buffer dies with the
// process, so live-pull is the only way to see a still-open session in full).
//
// This exposes raw relay/inbound breadcrumbs (= agent activity metadata), so it
// is a debug surface. Behind the standard /api auth (JWT in prod, AUTH_BYPASS in
// dev) for now; E1 is the hard gate that adds healthAuth + redaction before any
// customer-facing environment — see the production-hardening plan.

import { type Router as ExpressRouter, Router } from 'express';

import { getFlightRecorder } from '../../core/ports/FlightRecorder.port.js';

export const debugRouter: ExpressRouter = Router();

debugRouter.get('/flight-recorder/:correlationId', (req, res) => {
  const { correlationId } = req.params;
  const entries = getFlightRecorder().get(correlationId);
  res.json({ data: { correlationId, entryCount: entries.length, entries } });
});
