import { observedRunner } from '../../../../agent-execution/core/domain/request-observer.js';
import type { IHeadlessAgentRunner } from '../../../../agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { getLogger } from '../../../../logger.js';
import { currentRunIds } from '../../../../run-context.js';
import { requestFingerprint, sessionKind } from '../../../core/activity-replay/preparation.js';
import { captureTarget, saveBoundary } from './attempt-start.js';

export function observeStart(
  env: Parameters<typeof captureTarget>[0],
  harness: string,
  runner: IHeadlessAgentRunner,
) {
  const target = captureTarget(env);
  if (!target) return runner;
  return observedRunner(runner, {
    dry: false,
    before: async (params) => {
      const { changeRequestId, activityRecordId, stepAttempt } = currentRunIds();
      if (changeRequestId !== target.cr || !activityRecordId || !stepAttempt) return;
      try {
        await saveBoundary(target.root, {
          cr: target.cr,
          record: activityRecordId,
          attempt: stepAttempt,
          harness,
          session: sessionKind(params),
          fingerprint: requestFingerprint(params),
        });
      } catch {
        getLogger().warn({ activityRecordId, attempt: stepAttempt }, 'executor.replay.capture_gap');
      }
    },
  });
}
