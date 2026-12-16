import { proxyActivities } from '@temporalio/workflow';
import type { AskFormatRequest, AskFormatResult } from '../../../core/ports/AskWorkspace.port.js';

// The Ask hotfix's formatting (model-step-tools 7.2): a separate workflow type, like
// `askSandboxWorkflow` — adding it changes no command sequence in an existing history.
const activity = proxyActivities<{
  runAskFormatFn(request: AskFormatRequest): Promise<AskFormatResult>;
}>({
  startToCloseTimeout: '4 minutes',
  heartbeatTimeout: '15 seconds',
  retry: { maximumAttempts: 1 },
});
export async function askFormatWorkflow(request: AskFormatRequest): Promise<AskFormatResult> {
  return activity.runAskFormatFn(request);
}
