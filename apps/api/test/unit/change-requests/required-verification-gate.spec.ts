// The actual validator and gate interpreter: a required browser command can
// reject for correction, park for environment repair, and run again on resume.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import type {
  IVerificationRunner,
  VerificationCheck,
  VerifyOptions,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import { verifyHandler } from '../../../src/change-requests/infrastructure/agents/system/verify.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';
import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';

const COMMAND = 'pnpm e2e:smoke';
const SETTINGS = {
  verification: {
    install: false,
    scripts: { 'browser-smoke': { command: COMMAND, timeoutMs: 1_200_000 } },
    requiredScripts: ['browser-smoke'],
  },
};
const SUCCESS = {
  shape: 'system_result' as const,
  summary: 'review passed',
  decision: 'approved',
  comments: 'review passed',
};
function gate(): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  const phase = buildDefaultDefinition('phase').steps;
  const row = phase.find((step) => step.kind === 'gate_cycle');
  if (row?.kind !== 'gate_cycle') throw new Error('missing real phase gate');
  return row;
}
const HUMAN = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human session')),
  clearVerdicts: () => {
    /* No person verdict exists in these headless gate tests. */
  },
};
function harness(checks: VerificationCheck[][], settings: Record<string, unknown> = SETTINGS) {
  registerRepositoryService({ findById: () => Promise.resolve({ settings }) } as never);
  const order: string[] = [];
  const options: VerifyOptions[] = [];
  let calls = 0;
  const runner: IVerificationRunner = {
    verify: (_worktree, input) => {
      if (input !== undefined) options.push(input);
      const result = checks[Math.min(calls++, checks.length - 1)] ?? [];
      return Promise.resolve({ packageManager: 'pnpm', checks: result });
    },
  };
  const execute = vi.fn(
    async (input: { activityType: string; cycle?: number; priorComments?: string[] }) => {
      order.push(`${input.activityType}@${String(input.cycle ?? 1)}`);
      const activityRecordId = `${input.activityType}-${String(order.length)}`;
      const result =
        input.activityType === 'local_verification'
          ? await verifyHandler(
              {
                repositoryId: 'repo-1',
                changeRequestId: 'cr-1',
                activityRecordId,
                worktreePath: '/wt',
              } as AgentContext,
              runner,
            )
          : {
              status: 'success' as const,
              outputData: input.activityType === 'developer' ? null : SUCCESS,
              artifacts: [],
            };
      return { activityRecordId, result };
    },
  );
  const context = {
    correlationId: 'corr-required-browser',
    changeRequestId: 'cr-1',
    currentPhaseId: 'phase-1',
    cyclesUsedByStep: new Map<number, number>(),
  };
  return { execute, context, order, options };
}
function check(ok: boolean, over: Partial<VerificationCheck> = {}): VerificationCheck {
  return {
    name: 'browser-smoke',
    command: COMMAND,
    exitCode: ok ? 0 : 1,
    ok,
    outputTail: ok ? 'browser smoke passed' : 'FAIL browser smoke spec',
    ...over,
  };
}
afterEach(() => {
  resetRepositoryService();
});

describe('required browser verification in the real phase gate', () => {
  it('runs the required check, revises the developer on failure, then repeats checks and reviews without shifting indexes', async () => {
    const { execute, context, order, options } = harness([
      [check(false)],
      [check(false)],
      [check(true)],
    ]);
    const phaseGate = gate();
    expect(phaseGate.stepIndex).toBe(2);
    const result = await runGateCycle(
      context,
      phaseGate,
      execute,
      vi.fn().mockResolvedValue(null),
      HUMAN,
      () => true,
    );
    expect(result.status).toBe('success');
    expect(order[0]).toBe('local_verification@1');
    expect(order[1]).toBe('developer@2');
    expect(order[2]).toBe('local_verification@2');
    expect(order.slice(3).every((entry) => entry.startsWith('code_review_'))).toBe(true);
    expect(
      execute.mock.calls
        .find(([input]) => input.activityType === 'developer')?.[0]
        .priorComments?.join('\n'),
    ).toContain('FAIL browser smoke spec');
    expect(options).toHaveLength(3);
    expect(options[1]).toMatchObject({ commands: [COMMAND], install: false });
    for (const input of options)
      expect(input).toMatchObject({
        requiredScripts: [{ name: 'browser-smoke', command: COMMAND, timeoutMs: 1_200_000 }],
        runOwner: {
          repositoryId: 'repo-1',
          changeRequestId: 'cr-1',
          activityRecordId: expect.stringContaining('local_verification-'),
        },
      });
    expect(
      buildDefaultDefinition('phase').steps.map((step) => [step.stepIndex, step.activityType]),
    ).toEqual(
      expect.arrayContaining([
        [2, null],
        [3, 'remote_ci'],
        [4, 'phase_committer'],
        [5, 'phase_closer'],
      ]),
    );
  });

  it('parks an environmental boot failure without revising, then reruns the validator and review when resumed', async () => {
    const { execute, context, order } = harness([
      [check(false, { environmentFailure: 'required checks keys missing or empty: AUTH0_ISSUER' })],
      [check(true)],
    ]);
    const row = gate();
    const blocked = await runGateCycle(
      context,
      row,
      execute,
      vi.fn().mockResolvedValue(null),
      HUMAN,
      () => true,
    );
    expect(blocked.status).toBe('blocked');
    expect(blocked.errorMessage).toContain('AUTH0_ISSUER');
    expect(order).toEqual(['local_verification@1']);
    const resumed = await runGateCycle(
      context,
      row,
      execute,
      vi.fn().mockResolvedValue(null),
      HUMAN,
      () => true,
    );
    expect(resumed.status).toBe('success');
    expect(order.filter((entry) => entry.startsWith('local_verification'))).toHaveLength(2);
    expect(order.some((entry) => entry.startsWith('developer'))).toBe(false);
    expect(order.some((entry) => entry.startsWith('code_review'))).toBe(true);
  });

  it('sends a code-caused boot failure back to the developer rather than treating marker text as environment evidence', async () => {
    const { execute, context, order } = harness([
      [
        check(false, {
          outputTail: 'ROGO_E2E_BOOT_FAILED\nError: import missing export in changed module',
        }),
      ],
      [
        check(false, {
          outputTail: 'ROGO_E2E_BOOT_FAILED\nError: import missing export in changed module',
        }),
      ],
      [check(true)],
    ]);
    const result = await runGateCycle(
      context,
      gate(),
      execute,
      vi.fn().mockResolvedValue(null),
      HUMAN,
      () => true,
    );
    expect(result.status).toBe('success');
    expect(order.slice(0, 3)).toEqual([
      'local_verification@1',
      'developer@2',
      'local_verification@2',
    ]);
  });

  it('parks invalid required configuration before any runner or reviewer can silently skip it', async () => {
    const { execute, context, order, options } = harness([], {
      verification: { requiredScripts: ['browser-smoke'] },
    });
    const result = await runGateCycle(
      context,
      gate(),
      execute,
      vi.fn().mockResolvedValue(null),
      HUMAN,
      () => true,
    );
    expect(result.status).toBe('blocked');
    expect(result.errorMessage).toContain(
      "Required verification script 'browser-smoke' is missing or invalid",
    );
    expect(options).toEqual([]);
    expect(order).toEqual(['local_verification@1']);
  });

  it.each([
    'mixed',
    'timeout',
  ] as const)('retains %s evidence without an unrelated developer repair and resumes after recovery', async (kind) => {
    const failed =
      kind === 'mixed'
        ? [
            check(false, { environmentFailure: 'browser environment is unavailable' }),
            check(false, {
              name: 'lint',
              command: 'pnpm lint',
              outputTail: 'a separate candidate diagnostic',
            }),
          ]
        : [
            check(false, {
              timedOut: true,
              outputTail: 'an informational suggestion before timeout',
            }),
          ];
    const { execute, context, order } = harness([failed, [check(true)]]);
    const row = gate();
    const blocked = await runGateCycle(
      context,
      row,
      execute,
      vi.fn().mockResolvedValue(null),
      HUMAN,
      () => true,
    );
    expect(blocked.status).toBe('blocked');
    expect(order).toEqual(['local_verification@1']);
    const attempted = await execute.mock.results[0]?.value;
    expect(attempted?.result.outputData).toMatchObject({
      checks: failed,
      verification: {
        outcome: kind === 'mixed' ? 'mixed' : 'unavailable',
        findings:
          kind === 'mixed'
            ? [
                { kind: 'environment', check: failed[0] },
                { kind: 'unknown', check: failed[1] },
              ]
            : [{ kind: 'timeout', check: failed[0] }],
      },
    });
    const resumed = await runGateCycle(
      context,
      row,
      execute,
      vi.fn().mockResolvedValue(null),
      HUMAN,
      () => true,
    );
    expect(resumed.status).toBe('success');
    expect(order.filter((entry) => entry.startsWith('local_verification'))).toHaveLength(2);
    expect(order.some((entry) => entry.startsWith('developer'))).toBe(false);
  });
});

describe('a required check that fails once and passes on its second run', () => {
  it('passes the gate with no developer turn, and the report names the first failure', async () => {
    const { execute, context, order, options } = harness([[check(false)], [check(true)]]);
    const result = await runGateCycle(
      context,
      gate(),
      execute,
      vi.fn().mockResolvedValue(null),
      HUMAN,
      () => true,
    );
    expect(result.status).toBe('success');
    expect(order[0]).toBe('local_verification@1');
    expect(order.some((entry) => entry.startsWith('developer'))).toBe(false);
    expect(options).toHaveLength(2);
    const verified = await execute.mock.results[0]?.value;
    expect(verified?.result.outputData).toMatchObject({
      decision: 'approved',
      checks: [{ ok: true, flaky: { exitCode: 1 } }],
    });
    expect(String(verified?.result.outputData?.comments)).toContain(
      'Failed once (exit 1), then passed on this same tree',
    );
  });
});
