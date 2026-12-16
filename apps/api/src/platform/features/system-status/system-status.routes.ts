import { type Router as ExpressRouter, Router } from 'express';
import { API_VERSION } from '../../../version.js';
import { systemStatus } from '../../core/health/report.js';

export const systemStatusRouter: ExpressRouter = Router();

// "Can this system process work?" — the overall status plus every check, with
// what is wrong and where to fix it (`_plans/system-processing-status.md`
// Phase 3). The web shell reads this on every page to render the banner.
//
// Behind `/api` auth like everything else, deliberately: `detail` names the
// activities and services that are failing, so it is not public. The status is
// still reachable while the system is `down` — `down` refuses new WORK, never
// the pages that fix it.
//
// Always 200: this endpoint reports a failure, it is not one. `GET /health`
// (behind the machine secret) is the transport that answers with a status code.
systemStatusRouter.get('/', async (_req, res) => {
  res.json({ data: await systemStatus(API_VERSION) });
});
