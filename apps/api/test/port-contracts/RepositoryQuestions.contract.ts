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

const stalePolicy = (area: string) =>
  JSON.stringify({
    functionalAreas: [area],
    files: { 'deleted.ts': { functionalAreas: [area] } },
  });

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
  const refresh = vi.fn((_id: string): Promise<string | null> => Promise.resolve(sha));
  const withoutMap = new Set<string>();
  const maps = new Map<string, string>();
  const deps = {
    directory,
    refresh,
    repository: () => Promise.resolve({ isActive: true, projectId: 'customer', description: null }),
    git: {
      listFilesAtSha: (id: string) =>
        Promise.resolve(
          withoutMap.has(id)
            ? ['src/store.ts']
            : ['_rogo/functional-area-list.yaml', 'src/store.ts'],
        ),
      readFileAtSha: (id: string, _sha: string, path: string) => {
        const override = maps.get(`${id}:${path}`) ?? maps.get(id);
        if (override !== undefined) return Promise.resolve(override);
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
    maps,
    git: deps.git,
    directory,
    refresh,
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
        responsibilities: expect.stringContaining('No usable code map'),
      });
    });
    it('keeps using a map that names a file the repository no longer has', async () => {
      const f = fixture();
      vi.spyOn(f.git, 'listFilesAtSha').mockResolvedValue([
        '_rogo/functional-area-list.yaml',
        'src/_rogo/policy.yaml',
        'src/store.ts',
      ]);
      f.maps.set('profiles:src/_rogo/policy.yaml', stalePolicy('preferences'));
      f.maps.set('billing:src/_rogo/policy.yaml', stalePolicy('accounts'));
      const result = await create(f).investigate(f.request);
      expect(result.failure).toBeUndefined();
      expect(result.answers.map((a) => a.responsibilities)).toEqual([
        expect.stringContaining('The preferences area.'),
        expect.stringContaining('The accounts area.'),
      ]);
    });
    it.each([
      ['does not parse', '{ functionalAreas: ['],
      ['is empty', ''],
      [
        'has a broken hierarchy',
        JSON.stringify({
          functionalAreas: [{ id: 'a', name: 'a', purpose: 'a', parent: 'missing' }],
        }),
      ],
    ])('reads the source when a map %s', async (_reason, map) => {
      const f = fixture();
      f.maps.set('billing', map);
      const result = await create(f).investigate(f.request);
      expect(result.failure).toBeUndefined();
      expect(f.run).toHaveBeenCalledTimes(2);
      expect(result.answers.find((r) => r.repositoryId === 'billing')?.responsibilities).toContain(
        'No usable code map',
      );
    });
    it('does not mistake an unreadable tree for a repository without a map', async () => {
      const f = fixture();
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
    it('starts no sessions without a revision', async () => {
      const f = fixture();
      f.refresh.mockResolvedValueOnce(null);
      expect((await create(f).investigate(f.request)).failure).toBe('unavailable');
      expect(f.run).not.toHaveBeenCalled();
    });
  });
}
