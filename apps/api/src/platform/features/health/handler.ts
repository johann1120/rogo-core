import type { RequestHandler } from 'express';
import { API_VERSION } from '../../../version.js';
import { systemStatus } from '../../core/health/report.js';

// `GET /health`, behind the machine secret — the SECOND transport over the one
// system-status report (`_plans/system-processing-status.md` Phase 3). It used
// to own its own probes and its own aggregation rule, which said the opposite
// of worst-wins; both are gone.
//
// Only `operational` is 200. `degraded` answers 503 too, exactly as this
// endpoint did before, and that is why nothing may adopt it as a container
// healthcheck: `/livez` is process liveness and stays the thing compose and
// `scripts/stack-verify.sh` probe.
export const healthHandler: RequestHandler = async (_req, res, next) => {
  try {
    const report = await systemStatus(API_VERSION);
    res.status(report.status === 'operational' ? 200 : 503).json(report);
  } catch (error) {
    next(error);
  }
};
