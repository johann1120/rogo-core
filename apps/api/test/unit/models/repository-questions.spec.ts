import { expect, it, vi } from 'vitest';
import { FakeRepositoryQuestionCheckouts } from '../../../src/models/core/ports/__fakes__/FakeRepositoryQuestionCheckouts.js';
import type { RepositoryQuestion } from '../../../src/models/core/ports/RepositoryQuestions.port.js';
import { ReadEvidence } from '../../../src/models/core/repository-questions/evidence.js';
import type { PinnedRepository } from '../../../src/models/core/repository-questions/scope.js';
import { RepositoryQuestionService } from '../../../src/models/core/repository-questions/service.js';
import { repositoryInvestigator } from '../../../src/models/infrastructure/agents/repository-questions/investigate.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { specRunTools } from '../../_helpers/run-tools.js';

const pin = {
  revision: 'a'.repeat(40),
  aliases: ['A'],
  product: 'P',
  responsibilities: 'storage',
  repositoryId: 'a',
};
const request = {
  questionId: 'q',
  customerId: 'c',
  question: 'Where is the preference?',
  context: '',
  repositories: [pin],
  deadlineMs: Date.now() + 600_000,
  authorize: () => Promise.resolve(true),
};
const citation = { path: 'src/storage.ts', fromLine: 2, toLine: 2 };
const source = 'first\nconst locale = "is-IS"';
const finding = {
  finding: 'is-IS',
  status: 'supported' as const,
  evidence: [citation],
  uncertainty: '',
};
const started = {
  kind: 'tool.started' as const,
  actor: 'agent' as const,
  refId: 'call',
  category: 'read' as const,
  label: 'read',
};
const ended = {
  kind: 'tool.ended' as const,
  actor: 'agent' as const,
  refId: 'call',
  outcome: 'ok' as const,
};

it.each([
  'Read',
  'read_file',
])('checks %s against the delivered lines and pinned source', async (toolName) => {
  const checkouts = new FakeRepositoryQuestionCheckouts();
  const finish = vi.fn(() => Promise.resolve());
  const run = repositoryInvestigator({
    checkouts,
    agentFor: () => Promise.resolve('agent'),
    git: { readFileAtSha: () => Promise.resolve(source) },
    engine: () => ({
      ...specRunTools(),
      audit: new FakeAuditEmitter(),
      comments: {} as never,
      persister: {} as never,
    }),
    runs: () => ({
      open: (input) => {
        expect(input.subscription?.leaseKind).toBe('question');
        expect(input.prompt).not.toContain('is-IS');
        return Promise.resolve({
          finish,
          usage: () => null,
          host: {
            obtainSubmission: () => {
              input.onEvent?.({
                ...started,
                toolName,
                input:
                  toolName === 'Read'
                    ? { file_path: input.workspace.cwd + '/' + citation.path }
                    : { path: citation.path },
              });
              input.onEvent?.({
                ...ended,
                summary:
                  toolName === 'Read'
                    ? '     2→const locale = "is-IS"'
                    : JSON.stringify({ content: '2: const locale = "is-IS"' }),
              });
              return Promise.resolve({ payload: finding, degraded: false });
            },
          },
        });
      },
    }),
  });
  expect(await run(request, pin, [pin])).toMatchObject(finding);
  expect(finish).toHaveBeenCalledWith({ delivered: true });
  expect(checkouts.roots.size).toBe(0);
});

it('checks a Codex repository read using its wrapped arguments and delivered lines', () => {
  const reads = new ReadEvidence('/repo');
  reads.observe({
    ...started,
    toolName: 'repository: read_file',
    input: {
      server: 'repository',
      tool: 'read_file',
      arguments: { path: citation.path, fromLine: 2, lineCount: 1 },
    },
  });
  reads.observe({ ...ended, summary: JSON.stringify({ content: '2: const locale = "is-IS"' }) });
  expect(reads.matches(citation, source)).toBe(true);
  expect(reads.covers({ ...citation, fromLine: 1 })).toBe(false);
});

it('rejects failed, out of range, mismatched and escaped reads', () => {
  const reads = new ReadEvidence('/repo');
  const call = { ...started, toolName: 'Read', input: { file_path: '/repo/src/storage.ts' } };
  reads.observe(call);
  reads.observe({ ...ended, outcome: 'error', summary: '2→wrong' });
  expect(reads.covers(citation)).toBe(false);
  reads.observe(call);
  reads.observe({ ...ended, summary: '2→wrong' });
  expect(reads.matches(citation, source)).toBe(false);
  expect(reads.covers({ ...citation, fromLine: 1 })).toBe(false);
  reads.observe({ ...call, input: { file_path: '/sibling/src/storage.ts' } });
  expect(reads.covers(citation)).toBe(false);
});

it('starts independent sessions together and never synthesizes a cancelled investigation', async () => {
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const controller = new AbortController();
  const synthesize = vi.fn(() => Promise.resolve('unused'));
  const run = vi.fn(async () => {
    await barrier;
    return { ...pin, ...finding, sessionId: 's' };
  });
  const service = new RepositoryQuestionService({
    run,
    synthesize,
    resolve: () =>
      Promise.resolve({ ok: true, repositories: [pin, { ...pin, repositoryId: 'b' }] }),
  });
  const result = service.ask({ ...request, signal: controller.signal });
  await Promise.resolve();
  expect(run).toHaveBeenCalledTimes(2);
  controller.abort();
  release();
  expect(await result).toMatchObject({ failure: 'stopped' });
  expect(synthesize).not.toHaveBeenCalled();
});

it('reauthorizes each retry and reuses only successful findings at the same revision', async () => {
  let revision = pin.revision;
  const resolve = vi.fn(() =>
    Promise.resolve({
      ok: true as const,
      repositories: [
        { ...pin, revision },
        { ...pin, repositoryId: 'b' },
      ],
    }),
  );
  const run = vi.fn((_input: RepositoryQuestion, repo: PinnedRepository) =>
    Promise.resolve({
      ...repo,
      ...finding,
      sessionId: 'session',
      status: repo.repositoryId === 'a' ? ('supported' as const) : ('failed' as const),
    }),
  );
  const service = new RepositoryQuestionService({
    resolve,
    run,
    synthesize: () => Promise.resolve(''),
  });
  await service.investigate(request);
  await service.investigate(request);
  expect(run).toHaveBeenCalledTimes(3);
  revision = 'b'.repeat(40);
  await service.investigate(request);
  expect(run).toHaveBeenCalledTimes(5);
  expect(resolve).toHaveBeenCalledTimes(3);
});
