// What of a step's result crosses into the workflow (CR-18, "Complete result exceeds size limit."):
// everything the executor returned but the run's `session` — its raw turns, transcript, model
// requests and resolved prompt, already filed on the attempt's rows and read by no workflow code.
// A detailed-design consolidator's session made its completion 4 MB, past Temporal's frontend.

import type { Logger } from '@temporalio/common';
import { defaultPayloadConverter } from '@temporalio/common';
import { MockActivityEnvironment } from '@temporalio/testing';
import { describe, expect, it } from 'vitest';
import type { AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import type { ExecuteActivityInput } from '../../../src/change-requests/core/domain/inputs.js';
import type { IActivityExecutor } from '../../../src/change-requests/core/ports/ActivityExecutor.port.js';
import {
  type ExecuteActivityFnResult,
  makeExecuteActivityFn,
} from '../../../src/change-requests/infrastructure/temporal/activities/execute-activity.js';

const noop = (): void => undefined;
const SILENT: Logger = { log: noop, trace: noop, debug: noop, info: noop, warn: noop, error: noop };

const INFO = {
  activityId: '47',
  workflowExecution: { workflowId: 'cr-big-1', runId: '00000000-0000-0000-0000-000000000001' },
};

const INPUT: ExecuteActivityInput = {
  correlationId: 'corr-1',
  activityType: 'detailed_design',
  changeRequestId: 'cr-1',
  stepId: 'default-cr-4',
};

const MB = 1024 * 1024;
const big = (bytes: number): string => 'x'.repeat(bytes);

// A consolidator's delivery as the executor returns it: a modest output beside a session whose
// prompt holds the members' designs and whose turns hold every submit's full input.
const DELIVERED: AgentResult = {
  status: 'success',
  outputData: {
    shape: 'detailed_design',
    summary: 'Detailed design',
    forWorkflow: { assuranceLevel: 2 },
  } as unknown as AgentResult['outputData'],
  artifacts: [],
  session: {
    sessionId: 'session-1',
    model: 'claude-opus-5-5',
    tokenUsage: { input: 1, output: 1 } as never,
    resolvedPromptText: big(2 * MB),
    transcript: [{ turn: 1, type: 'assistant', text: big(MB) }],
    turns: [{ toolCalls: [{ input: { payload: big(MB) } }] }] as never,
  },
};

function executorReturning(result: AgentResult): IActivityExecutor {
  return { execute: () => Promise.resolve({ activityRecordId: 'record-1', result }) };
}

function payloadBytes(value: unknown): number {
  return defaultPayloadConverter.toPayload(value).data?.byteLength ?? 0;
}

describe('executeActivityFn: what crosses into the workflow', () => {
  it('returns the result without its session, everything else as the executor gave it', async () => {
    const env = new MockActivityEnvironment(INFO, { logger: SILENT });
    const out: ExecuteActivityFnResult = await env.run(
      makeExecuteActivityFn({ executor: executorReturning(DELIVERED) }),
      INPUT,
    );

    const rest: AgentResult = { ...DELIVERED };
    delete rest.session;
    expect(out).toEqual({ activityRecordId: 'record-1', result: rest });
    expect(out.result).not.toHaveProperty('session');
    expect(payloadBytes(out)).toBeLessThan(4096);
  });

  it('leaves the executor’s own result whole', async () => {
    const env = new MockActivityEnvironment(INFO, { logger: SILENT });
    const result: AgentResult = { ...DELIVERED };
    await env.run(makeExecuteActivityFn({ executor: executorReturning(result) }), INPUT);
    expect(result.session?.sessionId).toBe('session-1');
  });
});
