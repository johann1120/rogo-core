// A headless intake as a workflow of its own (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "The headless path"): one activity that runs the contract
// `cr_intake@1` once and ends the intake `submitted` or `failed`. A workflow
// type of its own: no CR history changes.

import * as wf from '@temporalio/workflow';

import {
  INTAKE_HEADLESS_HEARTBEAT_TIMEOUT_MS,
  INTAKE_HEADLESS_MAXIMUM_ATTEMPTS,
  INTAKE_HEADLESS_START_TO_CLOSE_TIMEOUT_MS,
} from '../../../../../platform/core/domain/settings/intake.js';
import type {
  HeadlessIntakeInput,
  HeadlessIntakeResult,
} from '../../../../core/cr-intake/headless-run.js';
import type { Activities } from '../../activities/index.js';

export async function crIntakeHeadlessWorkflow(
  input: HeadlessIntakeInput,
): Promise<HeadlessIntakeResult> {
  // The timeouts arrive in the input, read live by the launcher
  // (_plans/settings-registry/step-execution-limits.md, 2.4). A run started
  // before they did carries none and gets the declarations' defaults — today's
  // 45 minutes and 90 seconds. Only the activity's options change, never the
  // commands, so a history from before replays unmarked
  // (`cr-intake-headless-submitted`). The declarations come from `intake.ts`
  // itself, never `settings/index.ts`, which would pull every area into the bundle.
  const { runHeadlessIntakeFn } = wf.proxyActivities<Activities>({
    startToCloseTimeout:
      input.startToCloseTimeoutMs ?? INTAKE_HEADLESS_START_TO_CLOSE_TIMEOUT_MS.default,
    // The headless host beats on every progress event, as a CR's does.
    heartbeatTimeout: input.heartbeatTimeoutMs ?? INTAKE_HEADLESS_HEARTBEAT_TIMEOUT_MS.default,
    // One attempt by default; a launched run keeps the allowance captured in its input.
    retry: { maximumAttempts: input.maximumAttempts ?? INTAKE_HEADLESS_MAXIMUM_ATTEMPTS.default },
  });
  return await runHeadlessIntakeFn(input);
}
