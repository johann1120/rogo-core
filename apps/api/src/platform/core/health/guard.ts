import { SystemDownError } from '../../../shared/core/domain/errors.js';
import { blockingFailureIds, refusesNewWork } from '../domain/system-status.js';
import { systemStatus } from './report.js';

// The one question asked before new work starts: may it?
//
// `degraded` flows. Only a failed BLOCKING check refuses, and the refusal
// quotes that check's id (`_plans/system-processing-status.md` Phase 4).
export async function refuseIfSystemDown(version: string): Promise<void> {
  const report = await systemStatus(version);
  if (!refusesNewWork(report.status)) return;
  throw new SystemDownError(blockingFailureIds(report));
}
