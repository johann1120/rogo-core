import { proxyActivities } from '@temporalio/workflow';
import type { AskSandboxRequest, AskSandboxResult } from '../../../core/ports/AskWorkspace.port.js';

// A separate workflow type: adding it changes no command sequence in an existing CR history.
const activity = proxyActivities<{
  runAskSandboxFn(request: AskSandboxRequest): Promise<AskSandboxResult>;
}>({
  startToCloseTimeout: '4 minutes',
  heartbeatTimeout: '15 seconds',
  retry: { maximumAttempts: 1 },
});
export async function askSandboxWorkflow(request: AskSandboxRequest): Promise<AskSandboxResult> {
  return activity.runAskSandboxFn(request);
}
