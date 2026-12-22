import { describe, expect, it } from 'vitest';
import { EVERYONE } from '../../../../test/_helpers/tool-call.js';
import type {
  BaseMoves,
  BaseMovesResult,
  LandedCommit,
} from '../../../change-requests/core/ports/BaseMoves.port.js';
import type {
  IOrgDirectory,
  OrgProduct,
  OrgRepository,
} from '../../../organization/core/ports/OrgDirectory.port.js';
import { FakeBaseMoves } from '../../../shared/core/ports/__fakes__/FakeBaseMoves.js';
import { changedLines, countsTowardSize, sizeOf } from './size.js';
import {
  HIDDEN_REQUEST_WORK,
  type LandedRequest,
  ROGO_PERSON,
  ROWS_KEPT,
  WorkActivity,
  type WorkActivityPlace,
  WorkActivityWindowError,
} from './work-activity.js';

const CUSTOMER = 'customer-1';
const PRODUCT = 'product-1';
const NOW = new Date('2026-09-30T12:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);
const ANA = { name: 'Ana Lima', email: 'ana@example.com' };
const BEN = { name: 'Ben Ode', email: 'ben@example.com' };
const place: WorkActivityPlace = { customerId: CUSTOMER, productId: PRODUCT, projectIds: null };

function org(repositories: (OrgRepository & { projectId: string })[]) {
  const projectIds = [...new Set(repositories.map((repository) => repository.projectId))];
  const products: OrgProduct[] = [
    {
      id: PRODUCT,
      customerId: CUSTOMER,
      name: 'Shop',
      projects: projectIds.map((id) => ({ id, productId: PRODUCT, name: id })),
    },
  ];
  const directory: Pick<IOrgDirectory, 'products' | 'repositories'> = {
    products: () => Promise.resolve(products),
    repositories: (ids) =>
      Promise.resolve(repositories.filter((repository) => ids.includes(repository.projectId))),
  };
  return directory;
}

function repository(id: string, projectId = 'project-1'): OrgRepository {
  return { id, projectId, name: `repo ${id}`, defaultBranch: 'main' };
}

function world(
  options: {
    repositories?: OrgRepository[];
    moves?: BaseMoves;
    requests?: Map<string, LandedRequest>;
  } = {},
) {
  const moves = options.moves ?? new FakeBaseMoves(() => NOW);
  const asked: string[][] = [];
  const activity = new WorkActivity({
    org: org(options.repositories ?? [repository('repo-a')]),
    moves: () => moves,
    requests: (_place, _person, ids) => {
      asked.push([...ids]);
      const known = options.requests ?? new Map<string, LandedRequest>();
      return Promise.resolve(
        new Map(
          ids.flatMap((id) => {
            const request = known.get(id);
            return request === undefined ? [] : [[id, request] as const];
          }),
        ),
      );
    },
    now: () => NOW,
  });
  return { activity, moves, asked };
}

function landed(sha: string, at: Date, overrides: Partial<LandedCommit> = {}): LandedCommit {
  return {
    sha,
    at: at.toISOString(),
    subject: `change ${sha}`,
    author: ANA,
    changeRequestId: null,
    functionalAreas: [],
    unclaimed: 0,
    paths: [{ path: 'src/a.ts', added: 1, removed: 0 }],
    ...overrides,
  };
}

class StubMoves implements BaseMoves {
  constructor(private readonly results: Map<string, BaseMovesResult>) {}
  since(repositoryId: string): Promise<BaseMovesResult> {
    return Promise.resolve(this.results.get(repositoryId) ?? { unknown: 'no_checkout' });
  }
  refresh(): Promise<void> {
    return Promise.resolve();
  }
  fetchedAt(): string | null {
    return null;
  }
}

function lines(n: number) {
  return [{ path: 'src/a.ts', added: n, removed: 0 }];
}

describe('size', () => {
  it('is S below 50 changed lines, M below 400, L from 400', () => {
    expect(sizeOf(lines(0))).toBe('S');
    expect(sizeOf(lines(49))).toBe('S');
    expect(sizeOf(lines(50))).toBe('M');
    expect(sizeOf(lines(399))).toBe('M');
    expect(sizeOf(lines(400))).toBe('L');
    expect(sizeOf([{ path: 'src/a.ts', added: 30, removed: 30 }])).toBe('M');
  });

  it('leaves lockfiles, generated and vendored paths out', () => {
    for (const path of [
      'pnpm-lock.yaml',
      'apps/web/package-lock.json',
      'Cargo.lock',
      'dist/index.js',
      'packages/x/dist/a.js',
      'vendor/lib.go',
      'public/app.min.js',
      'test/__snapshots__/a.snap',
    ])
      expect(countsTowardSize(path), path).toBe(false);
    for (const path of ['src/a.ts', 'distance.ts', 'docs/vendors.md', 'lock.ts'])
      expect(countsTowardSize(path), path).toBe(true);
    expect(
      changedLines([
        { path: 'pnpm-lock.yaml', added: 5000, removed: 4000 },
        { path: 'src/a.ts', added: 10, removed: 2 },
      ]),
    ).toBe(12);
  });
});

describe('WorkActivity', () => {
  it('lists one row per change by its author, sized from its counted lines, oldest first', async () => {
    const { activity, moves } = world();
    const fake = moves as FakeBaseMoves;
    fake.addRepository('repo-a', { at: ago(30 * DAY) });
    fake.landEdits(
      'repo-a',
      [
        { write: 'pnpm-lock.yaml', lines: 3000 },
        { write: 'src/cart.ts', lines: 20 },
      ],
      ago(2 * DAY),
      ANA,
      'Show the cart total',
    );
    fake.landEdits('repo-a', [{ write: 'src/pay.ts', lines: 120 }], ago(1 * DAY), BEN, 'Pay');

    const window = await activity.of(place, 'me', { since: ago(7 * DAY).toISOString() }, EVERYONE);

    expect(window.rows).toEqual([
      {
        person: 'Ana Lima',
        at: ago(2 * DAY).toISOString(),
        what: 'Show the cart total',
        size: 'S',
      },
      { person: 'Ben Ode', at: ago(1 * DAY).toISOString(), what: 'Pay', size: 'M' },
    ]);
    expect(window.totals).toEqual([
      { person: 'Ana Lima', changes: 1, S: 1, M: 0, L: 0 },
      { person: 'Ben Ode', changes: 1, S: 0, M: 1, L: 0 },
    ]);
    expect(window).toMatchObject({
      since: ago(7 * DAY).toISOString(),
      until: NOW.toISOString(),
      cut: 0,
      unavailable: [],
    });
  });

  it('puts what Rogo landed in one Rogo lane, named by its request and who asked', async () => {
    const { activity, moves, asked } = world({
      requests: new Map([['cr-1', { number: '12', title: 'Refund twice', requestedBy: 'Cleo' }]]),
    });
    const fake = moves as FakeBaseMoves;
    fake.addRepository('repo-a', { at: ago(30 * DAY) });
    fake.merge('repo-a', [['src/refund.ts']], ago(DAY), 'cr-1');
    fake.merge('repo-a', [['src/hidden.ts']], ago(HOUR), 'cr-2');

    const window = await activity.of(place, 'me', { since: ago(7 * DAY).toISOString() }, EVERYONE);

    expect(asked).toEqual([['cr-1', 'cr-2']]);
    expect(window.rows).toEqual([
      {
        person: ROGO_PERSON,
        at: ago(DAY).toISOString(),
        what: 'Refund twice',
        size: 'S',
        request: '12',
        requestedBy: 'Cleo',
      },
      { person: ROGO_PERSON, at: ago(HOUR).toISOString(), what: HIDDEN_REQUEST_WORK, size: 'S' },
    ]);
    expect(JSON.stringify(window)).not.toMatch(/cr-1|cr-2|Merge/);
    expect(window.totals).toEqual([{ person: ROGO_PERSON, changes: 2, S: 2, M: 0, L: 0 }]);
  });

  it('counts a commit two repositories share once, and lists a repository it cannot read as not available', async () => {
    const shared = landed('a'.repeat(40), ago(DAY));
    const moves = new StubMoves(
      new Map<string, BaseMovesResult>([
        ['repo-a', { head: shared.sha, commits: [shared] }],
        ['repo-b', { head: 'b', commits: [shared, landed('b'.repeat(40), ago(HOUR))] }],
      ]),
    );
    const { activity } = world({
      moves,
      repositories: [repository('repo-a'), repository('repo-b'), repository('repo-c')],
    });

    const window = await activity.of(place, 'me', { since: ago(7 * DAY).toISOString() }, EVERYONE);

    expect(window.rows.map((row) => row.what)).toEqual([
      `change ${'a'.repeat(40)}`,
      `change ${'b'.repeat(40)}`,
    ]);
    expect(window.unavailable).toEqual(['repo repo-c']);
  });

  it('reads only the repositories of the projects the person may see', async () => {
    const { activity, moves } = world({
      repositories: [repository('repo-a', 'seen'), repository('repo-b', 'hidden')],
    });
    const fake = moves as FakeBaseMoves;
    fake.addRepository('repo-a', { at: ago(30 * DAY) });
    fake.addRepository('repo-b', { at: ago(30 * DAY) });
    fake.land('repo-a', ['src/a.ts'], ago(DAY), 'Seen');
    fake.land('repo-b', ['src/b.ts'], ago(DAY), 'Hidden');

    const narrowed = await activity.of(
      { ...place, projectIds: ['seen'] },
      'me',
      {
        since: ago(7 * DAY).toISOString(),
      },
      EVERYONE,
    );
    expect(narrowed.rows.map((row) => row.what)).toEqual(['Seen']);
    const none = await activity.of(
      { ...place, projectIds: [] },
      'me',
      {
        since: ago(7 * DAY).toISOString(),
      },
      EVERYONE,
    );
    expect(none.rows).toEqual([]);
  });

  it('caps the window at 31 days and reads up to its end', async () => {
    const { activity, moves } = world();
    const fake = moves as FakeBaseMoves;
    fake.addRepository('repo-a', { at: ago(90 * DAY) });
    fake.land('repo-a', ['src/old.ts'], ago(40 * DAY), 'Old');
    fake.land('repo-a', ['src/in.ts'], ago(20 * DAY), 'In');
    fake.land('repo-a', ['src/late.ts'], ago(DAY), 'Late');

    const window = await activity.of(
      place,
      'me',
      {
        since: ago(60 * DAY).toISOString(),
        until: ago(2 * DAY).toISOString(),
      },
      EVERYONE,
    );

    expect(window.since).toBe(ago(33 * DAY).toISOString());
    expect(window.rows.map((row) => row.what)).toEqual(['In']);
    await expect(
      activity.of(
        place,
        'me',
        { since: NOW.toISOString(), until: ago(DAY).toISOString() },
        EVERYONE,
      ),
    ).rejects.toBeInstanceOf(WorkActivityWindowError);
    await expect(activity.of(place, 'me', { since: 'yesterday' }, EVERYONE)).rejects.toBeInstanceOf(
      WorkActivityWindowError,
    );
  });

  it('keeps the latest 500 rows, says how many it cut and totals every change', async () => {
    const commits = Array.from({ length: ROWS_KEPT + 20 }, (_, i) =>
      landed(i.toString(16).padStart(40, '0'), ago((ROWS_KEPT + 20 - i) * 60_000)),
    );
    const { activity } = world({
      moves: new StubMoves(new Map([['repo-a', { head: 'h', commits }]])),
    });

    const window = await activity.of(place, 'me', { since: ago(7 * DAY).toISOString() }, EVERYONE);

    expect(window.rows).toHaveLength(ROWS_KEPT);
    expect(window.cut).toBe(20);
    expect(window.rows[0]?.at).toBe(commits[20]?.at);
    expect(window.totals).toEqual([
      { person: 'Ana Lima', changes: ROWS_KEPT + 20, S: 520, M: 0, L: 0 },
    ]);
  });
});
