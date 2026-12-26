import { expect, it, vi } from 'vitest';
import { observedRunner } from '../../../../src/agent-execution/core/domain/request-observer.js';
import type { RunParams } from '../../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { DEVELOPER_TOOLS } from '../../../../src/change-requests/core/structured-contract/write-tools.js';
import type { Source } from '../../../../src/run-insights/core/activity-replay/manifest.js';
import {
  continuation,
  reconcile,
  requestFingerprint,
  requireLiveRequest,
} from '../../../../src/run-insights/core/activity-replay/preparation.js';
import type { Attempt } from '../../../../src/run-insights/core/domain/replay-attempt.js';

it('observes the resolved request without provider calls and detects changed components', async () => {
  const run = vi.fn();
  const captured: unknown[] = [];
  const runner = observedRunner(
    { run },
    { before: (p) => captured.push(requestFingerprint(p)), after: vi.fn(), dry: true },
  );
  const base: RunParams = {
    cwd: '/t/1',
    prompt: 'a /t/1',
    authMode: 'subscription',
    model: 'model',
    tools: ['Read'],
  };
  for (const p of [base, { ...base, cwd: '/t/2', prompt: 'a /t/2' }])
    await expect(runner.run(p)).rejects.toThrow('Dry');
  expect(captured[0]).toEqual(captured[1]);
  expect(run).not.toHaveBeenCalled();
  for (const change of [
    { prompt: 'b /t/1' },
    { tools: ['Edit'] },
    { effort: 'medium' as const },
    { resume: 's' },
    { systemPromptAppend: 'a' },
  ])
    expect(requestFingerprint({ ...base, ...change })).not.toEqual(captured[0]);
});
it('requires affirmative fresh-session evidence for ownership and matches scheduled facts', () => {
  const a = {
    trigger: { trigger: 'first', priorCommentCount: 0 },
    input: { budgetContinuationOwner: { cycle: 1 } },
    id: 'a',
    step: 'developer',
    phase: null,
    attempt: 1,
  } as unknown as Attempt;
  expect(continuation(a, 'fresh')).toBe('owner only');
  expect(continuation(a, 'unknown')).toBe('unknown');
  expect(continuation(a, 'resumed')).toBe('checkpoint required');
  const source = {
    cr: 'cr',
    sealed: [
      {
        id: 'a',
        attempt: 1,
        scheduled: {
          changeRequestId: 'cr',
          activityType: 'developer',
          recordId: 'a',
          budgetContinuationOwner: { cycle: 2 },
        },
      },
    ],
  } as unknown as Source;
  expect(reconcile(source, a)).toEqual(['budgetContinuationOwner']);
});

it('refuses changed, unrecognized, resumed or misrouted requests before a live lease', () => {
  const request: RunParams = {
    cwd: '/trial',
    model: 'fixture',
    authMode: 'subscription',
    prompt: 'original',
    tools: ['Read'],
    effort: 'medium',
  };
  const recorded = { harness: 'claude_code', model: 'fixture', effort: 'medium' };
  const check = (patch: Partial<RunParams>) => {
    requireLiveRequest(
      { ...request, ...patch },
      request.cwd,
      recorded,
      requestFingerprint(request),
    );
  };
  expect(() => {
    check({});
  }).not.toThrow();
  expect(() => {
    check({ prompt: 'modified' });
  }).toThrow('differs');
  expect(() => {
    check({ tools: ['Bash'] });
  }).toThrow('read-only');
  expect(() => {
    check({ tools: ['Edit'] });
  }).toThrow('read-only');
  expect(() => {
    check({ resume: 'previous' });
  }).toThrow('session');
  expect(() => {
    check({ effort: 'low' });
  }).toThrow('assignment');
  expect(() => {
    check({ cwd: '/another' });
  }).toThrow('session');
});

const checkContract = (tools: string[], harness: string) => {
  const p: RunParams = {
    tools,
    cwd: '/trial',
    prompt: 'synthetic',
    model: 'fixture',
    authMode: 'subscription',
  };
  return requireLiveRequest(p, p.cwd, { harness, model: p.model }, requestFingerprint(p));
};

it('permits only the complete developer contract for isolated edits', () => {
  expect(checkContract(DEVELOPER_TOOLS, 'claude_code')).toBe(true);
  expect(checkContract(['Read'], 'codex')).toBe(false);
  expect(checkContract(DEVELOPER_TOOLS, 'codex')).toBe(true);
  expect(() => checkContract([...DEVELOPER_TOOLS, 'WebFetch'], 'claude_code')).toThrow('read-only');
  expect(() => checkContract(['Bash'], 'claude_code')).toThrow('read-only');
});
