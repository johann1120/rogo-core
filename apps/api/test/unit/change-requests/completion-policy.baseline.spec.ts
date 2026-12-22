// Captured before completion-policy implementation (plan 1.1, 2026-11-13).
// Each pin carries its exact runner input and correction owner. Updating one requires the
// owning phase's behavioral assertion; UPDATE_BEHAVIOUR_BASELINE is not approval to bless drift.
// Phase 3 enriches the same six correction receipts with full source facts and subject digests;
// missing historical policy identity is now explicit null. Commands and invocation counts stay.
import { afterEach, describe, expect, it } from 'vitest';

import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import type { IHeadlessAgentRunner } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  createHeadlessHost,
  noRun,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { RepoChecksPassCheck } from '../../../src/change-requests/core/activities/developer/completion-checks.js';
import {
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import type {
  IVerificationRunner,
  VerificationCheck,
  VerificationResult,
  VerifyOptions,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import type {
  CompletionContext,
  ObtainInput,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { verifyHandler } from '../../../src/change-requests/infrastructure/agents/system/verify.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';
import { pinnedJson } from '../../fixtures/behaviour-baseline/pinned.js';

const SOURCE = {
  delivery: 'cr-23-shaped-readme-only',
  plan: 'P1/S1: README.md',
  tree: 'readme-one-line',
  generation: 1,
};
const SUBMITTED = {
  summary: ['The README line is added; unrelated diagnostics remain.'],
  fileChanges: [{ filePath: 'README.md', operation: 'modify', summary: ['Adds one line.'] }],
  steps: [{ step: 'S1', status: 'blocked', note: 'An unrelated check timed out.' }],
};
const completion: CompletionContext = {
  trigger: 'end_turn',
  activityType: 'developer',
  submitTool: 'submit_file_changes',
  submitted: SUBMITTED,
  rejections: [],
  submits: { attempts: 1, rejected: 0 },
  finalText: 'Submitted.',
  gateContext: {},
  followUpsSent: [],
  run: { stepParameters: {}, priorOutputs: {} },
};
const check = (over: Partial<VerificationCheck> = {}): VerificationCheck => ({
  name: 'check',
  command: 'pnpm check',
  ok: false,
  exitCode: 1,
  outputTail: 'src/unrelated.ts: diagnostic suggestion',
  ...over,
});
const result = (checks: VerificationCheck[], over: Partial<VerificationResult> = {}) => ({
  packageManager: 'pnpm',
  checks,
  ...over,
});
const CASES = [
  { id: 'pass', owner: 'preserved', input: result([check({ ok: true, exitCode: 0 })]) },
  { id: 'failure', owner: 'phase-2', input: result([check()]) },
  { id: 'timeout', owner: 'phase-2', input: result([check({ timedOut: true, exitCode: -1 })]) },
  {
    id: 'environment',
    owner: 'phase-2',
    input: result([check({ environmentFailure: 'immutable base lacks the executable' })]),
  },
  {
    id: 'mixed',
    owner: 'phase-2',
    input: result([
      check({ environmentFailure: 'immutable base lacks the executable' }),
      check({ name: 'lint', command: 'pnpm lint', outputTail: 'README.md: lint failure' }),
    ]),
  },
  { id: 'empty', owner: 'phase-2', input: result([]) },
  { id: 'skip', owner: 'preserved', input: result([], { skipped: 'no checks detected' }) },
] as const;

afterEach(() => {
  resetRepositoryService();
  resetChangeRequestService();
});

describe('completion policy before-change execution baseline', () => {
  it.each(
    CASES,
  )('$id: completion and managed verification, with exact invocation trace', async (row) => {
    registerRepositoryService({ findById: () => Promise.resolve(null) } as never);
    registerChangeRequestService({ findById: () => Promise.resolve(null) } as never);
    const calls: {
      consumer: string;
      options?: (VerifyOptions & { timeoutMs?: number }) | undefined;
    }[] = [];
    const finding = await new RepoChecksPassCheck().check(completion, {
      verification: (timeoutMs) => {
        calls.push({ consumer: 'completion', options: { timeoutMs } });
        return Promise.resolve(row.input);
      },
    });
    const runner: IVerificationRunner = {
      verify: (_worktree, options) => {
        calls.push({ consumer: 'managed', options });
        return Promise.resolve(row.input);
      },
    };
    const managed = await verifyHandler(
      {
        repositoryId: 'fixture-repo',
        changeRequestId: 'cr-23-shaped',
        activityRecordId: 'verification-1',
        worktreePath: '/fixture/readme-only',
        phase: null,
      } as AgentContext,
      runner,
    );
    const again = ['failure', 'mixed'].includes(row.id) ? ['managed'] : [];
    expect(calls.map((call) => call.consumer)).toEqual(['completion', 'managed', ...again]);
    pinnedJson(`completion-policy/verification-${row.id}.json`, {
      source: SOURCE,
      disposition: row.owner,
      input: row.input,
      completion: finding,
      managed,
      invocations: calls,
    });
  });

  it.each([
    'normal',
    'unavailable',
    'repeating-repair',
  ] as const)('%s: accepted submission through the actual headless host', async (mode) => {
    const answers: (string | null)[] = [];
    let runnerCalls = 0;
    let verificationCalls = 0;
    const runner: IHeadlessAgentRunner = {
      async run(params) {
        runnerCalls++;
        for (let turn = 0; turn < 5; turn++) {
          const answer = await params.onTurnEnd?.({
            trigger: 'end_turn',
            turns: [],
            finalText: 'Submitted.',
          });
          answers.push(answer ?? null);
          if (answer == null) break;
        }
        return { ...noRun(), finalText: 'Submitted.', followUps: answers.filter(Boolean).length };
      },
    };
    const host = createHeadlessHost(
      runner,
      { prompt: 'Add one README line.', cwd: '/fixture', model: 'fixture', authMode: 'none' },
      undefined,
      {
        verification: () => {
          verificationCalls++;
          if (mode === 'unavailable') return Promise.reject(new Error('verification unavailable'));
          return Promise.resolve(
            result([check({ ok: mode === 'normal', exitCode: mode === 'normal' ? 0 : 1 })]),
          );
        },
      },
    );
    const submission = await host.obtainSubmission({
      spec: {
        contract: {
          serverName: 'developer',
          submitTool: 'submit_file_changes',
          ioCompletionChecks: [new RepoChecksPassCheck()],
        },
        activityRole: 'fixture',
      },
      context: { activityType: 'developer' },
      gateContext: {},
      outputSchema: '## Output schema',
      session: {
        sessionTools: { serverName: 'developer', tools: [] },
        tools: [],
        allowedTools: [],
        disallowedTools: [],
        state: { submitted: () => SUBMITTED, rejections: () => [] },
      },
    } as unknown as ObtainInput);
    expect(runnerCalls).toBe(1);
    expect(verificationCalls).toBe(mode === 'repeating-repair' ? 2 : 1);
    if (mode === 'repeating-repair') {
      expect(submission.payload).toEqual(SUBMITTED);
      expect(submission.completionHandoff?.assessment.unresolved[0]).toMatchObject({
        owner: { capability: 'environment_recovery' },
        permittedWork: [],
        evidence: { attribution: 'unknown', state: 'failed' },
      });
      expect(answers.filter(Boolean)).toHaveLength(1);
    }
    pinnedJson(`completion-policy/host-${mode}.json`, {
      source: SOURCE,
      disposition: mode === 'repeating-repair' ? 'phase-2' : 'preserved',
      submission,
      invocations: { runner: runnerCalls, verification: verificationCalls, answers },
    });
  });
});
