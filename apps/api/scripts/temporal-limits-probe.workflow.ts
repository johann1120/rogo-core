// The temporal:probe workflow — bundled by the probe's own worker, apart from Rogo's
// workflows. It calls the one activity that returns a result of the asked size, so the
// server's per-event blob check sees exactly that result (`temporal-limits-probe.ts`).

import { proxyActivities } from '@temporalio/workflow';

export interface ProbeActivities {
  probeResult(bytes: number): Promise<string>;
}

const { probeResult } = proxyActivities<ProbeActivities>({
  startToCloseTimeout: '1 minute',
  retry: { maximumAttempts: 1 },
});

export async function limitsProbeWorkflow(bytes: number): Promise<number> {
  const result = await probeResult(bytes);
  return result.length;
}
