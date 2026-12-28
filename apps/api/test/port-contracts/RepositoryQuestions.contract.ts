import { describe, expect, it, vi } from 'vitest';
import type {
  RepositoryFinding,
  RepositoryQuestion,
  RepositoryQuestions,
} from '../../src/models/core/ports/RepositoryQuestions.port.js';
import {
  type PinnedRepository,
  resolveQuestionScope,
} from '../../src/models/core/repository-questions/scope.js';
import { FakeOrgDirectory } from '../../src/shared/core/ports/__fakes__/FakeOrgDirectory.js';
import { FakeRepositoryFunctionalAreas } from '../../src/work-tracking/core/ports/__fakes__/FakeRepositoryFunctionalAreas.js';

function fixture() {
  const directory = new FakeOrgDirectory({
    clients: [{ id: 'client', name: 'client' }],
    customers: ['customer', 'other'].map((id) => ({ id, name: id, clientId: 'client' })),
    products: ['customer', 'other'].map((id) => ({
      id,
      name: id,
      customerId: id,
      projects: [{ id, productId: id, name: id }],
    })),
    repositories: ['profiles', 'billing', 'foreign'].map((id) => ({
      id,
      name: id,
      projectId: id === 'foreign' ? 'other' : 'customer',
      defaultBranch: 'main',
    })),
  });
  directory.tree.products.push({
    id: 'second',
    name: 'customer',
    customerId: 'customer',
    projects: [{ id: 'elsewhere', productId: 'second', name: 'Elsewhere' }],
  });
  directory.tree.repositories.push({
    id: 'unrelated',
    projectId: 'elsewhere',
    name: 'unrelated',
    defaultBranch: 'main',
  });
  const sha = 'a'.repeat(40);
  const areas = new FakeRepositoryFunctionalAreas()
    .withAreas('profiles', ['preferences'], sha)
    .withAreas('billing', ['accounts'], sha);
  const refresh = vi.fn((_id: string): Promise<string | null> => Promise.resolve(sha));
  const withoutMap = new Set<string>();
  const deps = {
    directory,
    areas,
    refresh,
    repository: () => Promise.resolve({ isActive: true, projectId: 'customer', description: null }),
    git: {
      listFilesAtSha: (id: string) =>
        Promise.resolve(
          withoutMap.has(id)
            ? ['src/store.ts']
            : ['_rogo/functional-area-list.yaml', 'src/store.ts'],
        ),
      readFileAtSha: (id: string) => {
        const area = id === 'profiles' ? 'preferences' : 'accounts';
        return Promise.resolve(
          JSON.stringify({
            functionalAreas: [{ id: area, name: area, purpose: `The ${area} area.` }],
          }),
        );
      },
    },
  };
  const request: RepositoryQuestion = {
    questionId: 'lookup',
    customerId: 'customer',
    question: "Where is a customer's language preference stored and consumed?",
    context: 'Account settings',
    repositories: [
      { repositoryId: 'profiles', alias: 'Store' },
      { repositoryId: 'profiles', alias: 'UI' },
      { repositoryId: 'billing' },
    ],
    deadlineMs: Date.now() + 60_000,
    authorize: () => Promise.resolve(true),
  };
  const run = vi.fn(
    (_request: RepositoryQuestion, repo: PinnedRepository): Promise<RepositoryFinding> =>
      Promise.resolve({
        ...repo,
        sessionId: repo.repositoryId,
        status: repo.repositoryId === 'profiles' ? 'supported' : 'negative',
        finding:
          repo.repositoryId === 'profiles'
            ? 'Profiles stores the language.'
            : 'Billing only handles invoices.',
        uncertainty: '',
        evidence: [{ path: 'src/store.ts', fromLine: 1, toLine: 3 }],
      }),
  );
  const synthesize = vi.fn(() => Promise.resolve('Profiles stores the language.'));
  return {
    request,
    withoutMap,
    git: deps.git,
    directory,
    refresh,
    areas,
    resolve: (input: RepositoryQuestion) => resolveQuestionScope(input, deps),
    run,
    synthesize,
  };
}

export function describeRepositoryQuestions(
  label: string,
  create: (deps: ReturnType<typeof fixture>) => RepositoryQuestions,
) {
  describe(label, () => {
    it('pins once, preserves aliases, supports a negative finding and combines once', async () => {
      const f = fixture();
      const result = await create(f).ask(f.request);
      expect(result).toMatchObject({
        questionId: 'lookup',
        answer: 'Profiles stores the language.',
        answers: [
          {
            repositoryId: 'profiles',
            aliases: ['Store', 'UI'],
            status: 'supported',
            responsibilities: expect.stringContaining('description missing'),
          },
          {
            repositoryId: 'billing',
            status: 'negative',
            responsibilities: expect.stringContaining('The accounts area.'),
          },
        ],
      });
      expect(f.refresh).toHaveBeenCalledTimes(2);
      expect(f.run).toHaveBeenCalledTimes(2);
      expect(f.synthesize).toHaveBeenCalledTimes(1);
    });
    it.each([
      'ask',
      'investigate',
    ] as const)('keeps %s inside one product before refreshing any map', async (method) => {
      const f = fixture();
      const port = create(f);
      const execute = method === 'ask' ? port.ask.bind(port) : port.investigate.bind(port);
      for (const over of [
        { repositories: [...f.request.repositories, { repositoryId: 'unrelated' }] },
        { projectIds: ['customer', 'elsewhere'] },
        { productId: 'second' },
      ])
        expect(await execute({ ...f.request, ...over })).toMatchObject({
          failure: 'forbidden',
        });
      expect(f.refresh).not.toHaveBeenCalled();
      expect(f.run).not.toHaveBeenCalled();
    });
    it('investigates all four repositories when two have no code map and one has two module aliases', async () => {
      const f = fixture();
      const ids = ['kiosk', 'admin'];
      for (const id of ids) {
        f.directory.tree.repositories.push({
          id,
          name: id,
          projectId: 'customer',
          defaultBranch: 'main',
        });
        f.withoutMap.add(id);
        f.areas.set(id, { status: 'none', headSha: 'a'.repeat(40), areas: [], messages: [] });
      }
      const result = await create(f).investigate({
        ...f.request,
        repositories: [
          { repositoryId: 'profiles' },
          { repositoryId: 'billing' },
          { repositoryId: 'kiosk', alias: 'Kiosk' },
          { repositoryId: 'kiosk', alias: 'UI' },
          { repositoryId: 'admin' },
        ],
      });
      expect(result.failure).toBeUndefined();
      expect(f.run).toHaveBeenCalledTimes(4);
      expect(result.answers).toHaveLength(4);
      expect(result.answers.find((r) => r.repositoryId === 'kiosk')).toMatchObject({
        aliases: ['Kiosk', 'UI'],
        revision: 'a'.repeat(40),
        responsibilities: expect.stringContaining('No code map'),
      });
    });
    it.each([
      'stale',
      'present',
      'invalid',
      'unexpected_areas',
    ])('rejects a %s map when the catalog and pinned source cannot confirm absence', async (reason) => {
      const f = fixture();
      if (reason !== 'present') f.withoutMap.add('billing');
      f.areas.set('billing', {
        status: reason === 'invalid' ? 'invalid' : 'none',
        headSha: (reason === 'stale' ? 'b' : 'a').repeat(40),
        areas:
          reason === 'unexpected_areas'
            ? [{ id: 'area', name: 'Area', purpose: 'Area', parent: null }]
            : [],
        messages: [],
      });
      expect((await create(f).investigate(f.request)).failure).toBe('unavailable');
      expect(f.run).not.toHaveBeenCalled();
    });
    it('does not mistake an unreadable tree for a repository without a map', async () => {
      const f = fixture();
      f.areas.set('profiles', { status: 'none', headSha: 'a'.repeat(40), areas: [], messages: [] });
      vi.spyOn(f.git, 'listFilesAtSha').mockResolvedValueOnce([]);
      expect((await create(f).investigate(f.request)).failure).toBe('unavailable');
      expect(f.run).not.toHaveBeenCalled();
    });
    it('leaves synthesis to the investigator’s caller', async () => {
      const f = fixture();
      expect((await create(f).investigate(f.request)).answers).toHaveLength(2);
      expect(f.synthesize).not.toHaveBeenCalled();
    });
    it.each([
      'foreign',
      'revoked',
      'mapping',
      'conflict',
    ])('denies %s before any code access', async (reason) => {
      const f = fixture();
      const extra = {
        repositoryId: reason === 'foreign' ? 'foreign' : 'profiles',
        ...(reason === 'mapping' ? { projectId: 'other' } : {}),
      };
      const result = await create(f).ask({
        ...f.request,
        authorize: (id) => Promise.resolve(reason !== 'revoked' || id !== 'billing'),
        repositories: [
          ...f.request.repositories,
          extra,
          ...(reason === 'conflict'
            ? [
                { ...extra, revision: 'a' },
                { ...extra, revision: 'b' },
              ]
            : []),
        ],
      });
      expect(result.failure).toBe(reason === 'conflict' ? 'invalid' : 'forbidden');
      expect(f.refresh).not.toHaveBeenCalled();
      expect(f.run).not.toHaveBeenCalled();
    });
    it.each([
      'missing',
      'unreadable',
      'stale',
      'inconsistent',
    ])('starts no sessions with a %s revision or map', async (reason) => {
      const f = fixture();
      if (reason === 'missing') f.refresh.mockResolvedValueOnce(null);
      if (reason === 'unreadable')
        f.areas.set('billing', { headSha: null, status: 'unreadable', areas: [], messages: [] });
      if (reason === 'stale') f.areas.withAreas('billing', ['accounts'], 'b'.repeat(40));
      if (reason === 'inconsistent') f.areas.withAreas('billing', ['incorrect'], 'a'.repeat(40));
      expect((await create(f).investigate(f.request)).failure).toBe('unavailable');
      expect(f.run).not.toHaveBeenCalled();
    });
  });
}
