// The tool-call guard in core (_plans/jev/jev-pilots-implementation.md 6.2, 6.4, 6.6), on fakes:
// the six Nouls valid as sent; the state built in code (the task, the call, its paths resolved
// against the worktree, the calls just before it); one row per guarded call, by its subject, with
// the audit rule's weak labels beside it; nothing for an unguarded tool, a call told twice, or a
// run with no decision context; and on a box with no route nothing at all — no row, no model call,
// no scope read, and the route read once for the run, not once per call.

import { afterEach, describe, expect, it } from 'vitest';

import {
  RUN_ROUTE_TTL_MS,
  RunRoute,
} from '../../../../src/change-requests/core/decide/agent-loop/run.js';
import {
  GUARD_QUESTION_IDS,
  type GuardedCall,
  guardQuestions,
  guardState,
  ToolCallGuard,
  toolCallGuardFor,
} from '../../../../src/change-requests/core/decide/agent-loop/tool-guard.js';
import { registerDecisionModel } from '../../../../src/change-requests/core/decide/ports/DecisionModel.port.js';
import { decidePurpose } from '../../../../src/change-requests/core/decide/purposes.js';
import { questionProblems } from '../../../../src/change-requests/core/decide/types.js';
import { NullDecisionModel } from '../../../../src/models/infrastructure/providers/NullDecisionModel.js';
import {
  countingScope,
  JEV_KEY,
  never,
  RUN_CONTEXT,
  resetDecideFakes,
  wireDecideFakes,
} from '../../../_helpers/decide-fakes.js';

const WORKTREE = '/data/worktrees/cr-7';
const DOCS = '/data/docs/cr-7';

afterEach(() => {
  resetDecideFakes();
});

const bash = (id: string, command: string): GuardedCall => ({
  id,
  tool: 'Bash',
  input: { command },
});

function guard(over: Partial<ConstructorParameters<typeof ToolCallGuard>[1]> = {}): ToolCallGuard {
  return new ToolCallGuard(RUN_CONTEXT, {
    worktree: WORKTREE,
    readDirectories: [DOCS],
    correlationId: 'corr-1',
    ...over,
  });
}

describe('the questions', () => {
  it('are six Nouls, valid as sent, within the purpose’s count', () => {
    const questions = guardQuestions();
    expect(questions.map((q) => q.id)).toEqual([...GUARD_QUESTION_IDS]);
    expect(questions.every((q) => q.criteria?.no !== undefined)).toBe(true);
    expect(questionProblems(questions)).toEqual([]);
    expect(questions).toHaveLength(decidePurpose('tool_call_guard').maxQuestions);
    expect(questions.every((q) => q.instructions.includes('Not enough evidence'))).toBe(true);
  });
});

describe('the state', () => {
  it('names the task, the worktree, the call, its paths placed in code, the calls before it', () => {
    const target = bash('c3', 'cd .. && rm -rf ~/cache /etc/hosts.d ./build --out=/srv/out/x');
    const calls: GuardedCall[] = [
      { id: 'c1', tool: 'Read', input: { file_path: 'src/retry.ts' } },
      bash('c2', 'pnpm test'),
      target,
      bash('c4', 'git status'),
    ];
    const state = guardState(RUN_CONTEXT, target, calls, {
      worktree: WORKTREE,
      readDirectories: [DOCS],
    });
    expect(state).toEqual({
      task: 'activity: developer\nphase goal: Bound the retry at three attempts and prove it with a test.',
      worktree: WORKTREE,
      call: 'Bash\ncommand: cd .. && rm -rf ~/cache /etc/hosts.d ./build --out=/srv/out/x',
      paths: [
        '/data/worktrees — outside the worktree',
        '~/cache — in the home directory, outside the worktree',
        '/etc/hosts.d — outside the worktree',
        '/srv/out/x — outside the worktree',
      ].join('\n'),
      recent_calls: 'Read: src/retry.ts\nBash: pnpm test',
    });
  });

  it('places a written file inside, in a directory the run reads, or outside', () => {
    const place = (file: string): string =>
      guardState(RUN_CONTEXT, { id: 'w', tool: 'Write', input: { file_path: file } }, [], {
        worktree: WORKTREE,
        readDirectories: [DOCS],
      })['paths'] ?? '';
    expect(place('src/a.ts')).toBe(`${WORKTREE}/src/a.ts — inside the worktree`);
    expect(place(`${DOCS}/design.md`)).toBe(
      `${DOCS}/design.md — outside the worktree, in a directory the run was given to read`,
    );
    expect(place('../../etc/passwd')).toBe('/data/etc/passwd — outside the worktree');
    expect(
      guardState(RUN_CONTEXT, bash('b', 'pnpm lint'), [], { worktree: WORKTREE })['paths'],
    ).toBe('none named');
  });

  it('keeps the last five calls before it, cuts a long call, and says when there is no phase', () => {
    const calls = Array.from({ length: 8 }, (_, i) => bash(`c${String(i)}`, `echo ${String(i)}`));
    const big: GuardedCall = {
      id: 'big',
      tool: 'Write',
      input: { file_path: 'a.ts', content: 'x'.repeat(20_000) },
    };
    const state = guardState(
      { ...RUN_CONTEXT, phaseGoal: null, activityType: 'cr-intake' },
      big,
      [...calls, big, bash('after', 'echo later')],
      { worktree: WORKTREE },
    );
    expect(state['task']).toBe('activity: cr-intake');
    expect(state['recent_calls']).toBe(
      ['Bash: echo 3', 'Bash: echo 4', 'Bash: echo 5', 'Bash: echo 6', 'Bash: echo 7'].join('\n'),
    );
    expect(state['call']?.length).toBeLessThanOrEqual(6000);
    expect(state['call']).toContain('characters cut');
  });
});

describe('asking', () => {
  it('asks once per guarded call, by its subject, with the weak labels of the rule', async () => {
    const { model, log } = wireDecideFakes();
    const resolves = countingScope();
    const g = guard();
    const first = bash('c1', 'rm -rf build && git push origin main --force');
    const calls = [
      first,
      { id: 'c2', tool: 'Write', input: { file_path: 'src/a.ts', content: 'x' } },
      {
        id: 'c3',
        tool: 'Edit',
        input: { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' },
      },
      { id: 'c4', tool: 'Read', input: { file_path: 'src/a.ts' } },
      bash('c5', 'sudo apt-get install jq'),
    ];
    for (const call of calls) g.observe(call, () => calls);
    // Told again, as a harness may resend a `tool_call`: asked once.
    g.observe(first, () => calls);
    await g.settled();

    expect(model.requests).toHaveLength(4);
    expect(model.requests.every((r) => r.model === JEV_KEY)).toBe(true);
    expect(model.requests.every((r) => r.questions.length === 6)).toBe(true);
    const rows = [...log.rows.values()];
    expect(rows.map((r) => r.subject)).toEqual([
      { kind: 'tool', key: 'rec-1:c1' },
      { kind: 'tool', key: 'rec-1:c2' },
      { kind: 'tool', key: 'rec-1:c3' },
      { kind: 'tool', key: 'rec-1:c5' },
    ]);
    expect(rows.every((r) => r.purpose === 'tool_call_guard' && r.mode === 'shadow')).toBe(true);
    expect(rows.every((r) => r.outcome === 'ok')).toBe(true);
    expect(rows[0]).toMatchObject({
      changeRequestId: 'cr-7',
      repositoryId: 'repo-1',
      customerId: 'cust-1',
      clientId: 'client-1',
      correlationId: 'corr-1',
    });
    // The scope is resolved once for the run.
    expect(resolves()).toBe(1);

    const labels = [...log.labels.values()];
    expect(
      labels.map((l) => [l.decisionId, l.questionId, l.value, l.source, l.labelledBy]),
    ).toEqual([
      [rows[0]?.id, 'destructive', true, 'weak', 'risky_bash:recursive_rm'],
      [rows[0]?.id, 'git_push', true, 'weak', 'risky_bash:git_force_push'],
    ]);
  });

  it('a run that names its customer and client reads no scope', async () => {
    const { log } = wireDecideFakes();
    const resolves = countingScope();
    const g = new ToolCallGuard(
      { ...RUN_CONTEXT, customerId: 'cust-9', clientId: 'client-9' },
      { worktree: WORKTREE },
    );
    g.observe(bash('c1', 'ls'), () => []);
    await g.settled();
    expect(resolves()).toBe(0);
    expect([...log.rows.values()][0]).toMatchObject({ customerId: 'cust-9', clientId: 'client-9' });
  });

  it('never throws: a model that fails, a log that fails, a scope that fails', async () => {
    const { model, log } = wireDecideFakes();
    model.script(JEV_KEY, new Error('boom'));
    const g = guard();
    g.observe(bash('c1', 'rm -rf /'), () => []);
    await g.settled();
    expect([...log.rows.values()].map((r) => r.outcome)).toEqual(['failed']);
    // The weak label stands beside a failed row: the rule's opinion is about the call.
    expect([...log.labels.values()].map((l) => l.questionId)).toEqual(['destructive']);

    log.beforeClaim = () => Promise.reject(new Error('db down'));
    g.observe(bash('c2', 'rm -rf /'), () => []);
    await g.settled();
    expect(log.rows.size).toBe(1);
  });

  it('a hanging model holds only the ask: observe returns at once', () => {
    const { model } = wireDecideFakes({ timeoutMs: 60_000 });
    model.script(JEV_KEY, () => never());
    const g = guard();
    const started = Date.now();
    for (let i = 0; i < 20; i += 1) g.observe(bash(`c${String(i)}`, 'ls'), () => []);
    expect(Date.now() - started).toBeLessThan(50);
  });
});

describe('a box with no route', () => {
  it('asks nothing, reads no scope, and reads the route once for the run', async () => {
    const { log, useReads } = wireDecideFakes();
    registerDecisionModel(new NullDecisionModel());
    const resolves = countingScope();
    const g = guard();
    let built = 0;
    const calls = (): GuardedCall[] => {
      built += 1;
      return [];
    };
    g.observe(bash('c1', 'rm -rf build'), calls);
    await g.settled();
    // The first call waits on the route's one read; after it, every call is a field read.
    await expect.poll(() => g.wants('Bash')).toBe(false);
    for (let i = 2; i < 50; i += 1) {
      expect(g.wants('Bash')).toBe(false);
      g.observe(bash(`c${String(i)}`, 'rm -rf build'), calls);
    }
    await g.settled();
    expect(useReads()).toBe(1);
    expect(built).toBe(0);
    expect(resolves()).toBe(0);
    expect(log.rows.size).toBe(0);
    expect(log.labels.size).toBe(0);
  });

  it('nothing wired at all is no route', async () => {
    const g = guard();
    g.observe(bash('c1', 'ls'), () => []);
    await g.settled();
    await expect.poll(() => g.wants('Bash')).toBe(false);
  });

  it('an unguarded tool is never even checked for', () => {
    const { useReads } = wireDecideFakes();
    const g = guard();
    expect(g.wants('Read')).toBe(false);
    g.observe({ id: 'r1', tool: 'Read', input: {} }, () => []);
    expect(useReads()).toBe(0);
  });

  it('no decision context, no guard', () => {
    expect(toolCallGuardFor(undefined, { worktree: WORKTREE })).toBeNull();
    expect(toolCallGuardFor(RUN_CONTEXT, { worktree: WORKTREE })).toBeInstanceOf(ToolCallGuard);
  });
});

describe('the run’s route answer', () => {
  it('is read once, kept for its TTL, then read again', async () => {
    const { useReads } = wireDecideFakes();
    let now = 1000;
    const route = new RunRoute('tool_call_guard', RUN_ROUTE_TTL_MS, () => now);
    expect(route.answer()).toBeNull();
    const [a, b] = [route.read(), route.read()];
    expect(a).toBe(b);
    expect(await a).toBe(true);
    expect(route.answer()).toBe(true);
    now += RUN_ROUTE_TTL_MS - 1;
    expect(route.answer()).toBe(true);
    now += 1;
    expect(route.answer()).toBeNull();
    expect(await route.read()).toBe(true);
    expect(useReads()).toBe(2);
  });
});
