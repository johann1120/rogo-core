import { errorMessage } from '@rogo/api-schemas/primitives';
import { observedRunner } from '../../src/agent-execution/core/domain/request-observer.js';
import type {
  IHeadlessAgentRunner,
  RunResult,
} from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { ExecuteActivityInput } from '../../src/change-requests/core/domain/inputs.js';
import type { IActivityExecutor } from '../../src/change-requests/core/ports/ActivityExecutor.port.js';
import { requestFingerprint } from '../../src/run-insights/core/activity-replay/preparation.js';

export async function invoke(
  executor: IActivityExecutor,
  input: ExecuteActivityInput,
  signal: AbortSignal,
  bind: (wrap: (runner: IHeadlessAgentRunner) => IHeadlessAgentRunner) => void,
  dry: boolean,
  fingerprint: typeof requestFingerprint = requestFingerprint,
) {
  const requests: ReturnType<typeof requestFingerprint>[] = [];
  const responses: Pick<
    RunResult,
    'model' | 'answeredModel' | 'totalCostUsd' | 'usage' | 'subscription'
  >[] = [];
  bind((runner) =>
    observedRunner(runner, {
      dry,
      before: (p) => {
        requests.push(fingerprint(p));
      },
      after: (r) => {
        responses.push({
          model: r.model,
          ...(r.answeredModel && { answeredModel: r.answeredModel }),
          totalCostUsd: r.totalCostUsd,
          usage: r.usage,
          ...(r.subscription && { subscription: r.subscription }),
        });
      },
    }),
  );
  signal.throwIfAborted();
  try {
    const { result } = await executor.execute(input, { signal });
    const session = result.session;
    return {
      requests,
      responses,
      status: result.status,
      output: result.outputData,
      artifacts: result.artifacts,
      error: result.errorMessage,
      actual: session?.answeredModel ?? session?.model,
      harness: session?.harness,
      tokens: session?.tokenUsage?.totalTokens ?? null,
      cost: session?.estimatedCost ?? null,
    };
  } catch (error) {
    return {
      requests,
      responses,
      status: 'failed',
      error: errorMessage(error),
      tokens: null,
      cost: null,
    };
  }
}
