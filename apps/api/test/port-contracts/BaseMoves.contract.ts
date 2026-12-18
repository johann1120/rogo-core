// The BaseMoves port CONTRACT (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 7b "What landed since"): a default branch's first-parent history after a
// commit or a time, each commit's files placed with today's code map, a Rogo
// merge named by its change request, and a basis history no longer holds
// answered as unknown. Run against the fake (BaseMoves.fake.spec.ts) and
// against GitBaseMoves over real git in temp dirs
// (test/integration/git-base-moves.int.spec.ts), both in `pnpm check`.

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type {
  BaseMoves,
  BaseMovesResult,
} from '../../src/change-requests/core/ports/BaseMoves.port.js';

// The code map every repository is made with, a central list
// (_plans/functional-areas/functional-area-hierarchy.md, Phase 2): `refunds`
// carved out of `payments`, `src/checkout/` belonging to both, and nothing
// claiming the rest.
export const CODE_MAP: Record<string, string> = {
  '_rogo/functional-area-list.yaml': [
    'functionalAreas:',
    '  - { id: payments, name: Payments, purpose: Money in. }',
    '  - { id: refunds, name: Refunds, purpose: Money back., parent: payments }',
    '',
  ].join('\n'),
  'src/payments/_rogo/policy.yaml': 'functionalAreas: [payments]\n',
  'src/payments/refunds/_rogo/policy.yaml': 'functionalAreas: [refunds]\n',
  'src/checkout/_rogo/policy.yaml': 'functionalAreas: [payments, refunds]\n',
};

export type LandingEdit =
  | { write: string; lines: number }
  | { binary: string }
  | { rename: string; to: string };

export interface LandingAuthor {
  name: string;
  email: string;
}

export interface BaseMovesContractHarness {
  port: BaseMoves;
  // A repository whose default branch has one commit at `at`, with the code
  // map and a README; cloned, as Rogo clones a repository it registers. Its id
  // and that commit.
  addRepository(at: Date): Promise<{ repositoryId: string; first: string }>;
  // A commit changing `files` lands on origin's default branch at `at`; its
  // sha. Not seen until a refresh.
  land(repositoryId: string, files: string[], at: Date, subject?: string): Promise<string>;
  landEdits(
    repositoryId: string,
    edits: LandingEdit[],
    at: Date,
    author: LandingAuthor,
  ): Promise<string>;
  // A branch of these commits landed at `at`; its sha. Recorded as `changeRequestId`'s landing
  // when one is given, and then squashed into ONE commit, as Rogo lands a change request
  // (_plans/cr-lands-as-one-commit.md 2.1); with none, merged with a merge commit, as a person
  // merges.
  merge(
    repositoryId: string,
    branch: string[][],
    at: Date,
    changeRequestId: string | null,
  ): Promise<string>;
  // History rewritten: origin's default branch forced back to `to`, with one
  // commit of `files` on top; its sha.
  forcePush(repositoryId: string, to: string, files: string[], at: Date): Promise<string>;
  teardown?(): Promise<void>;
}

const HOUR = 3_600_000;
const T0 = new Date('2026-09-01T09:00:00.000Z');
const hours = (n: number): Date => new Date(T0.getTime() + n * HOUR);

type Read = Extract<BaseMovesResult, { head: string }>;

function read(result: BaseMovesResult): Read {
  if ('unknown' in result) throw new Error(`unknown: ${result.unknown}`);
  return result;
}

export function describeBaseMovesContract(
  name: string,
  setup: () => Promise<BaseMovesContractHarness>,
): void {
  describe(`BaseMoves contract — ${name}`, () => {
    let h: BaseMovesContractHarness;

    beforeAll(async () => {
      h = await setup();
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    it('reads what the last fetch saw: a commit that landed shows once refreshed', async () => {
      const { repositoryId, first } = await h.addRepository(T0);
      expect(h.port.fetchedAt(repositoryId)).toBeNull();
      const landed = await h.land(repositoryId, ['src/payments/pay.ts'], hours(1));

      expect(read(await h.port.since(repositoryId, { sha: first }))).toEqual({
        head: first,
        commits: [],
      });
      await h.port.refresh(repositoryId, 10_000);

      const after = read(await h.port.since(repositoryId, { sha: first }));
      expect(after.head).toBe(landed);
      expect(after.commits.map((c) => c.sha)).toEqual([landed]);
      expect(h.port.fetchedAt(repositoryId)).not.toBeNull();
    });

    it('lists the first-parent commits after a commit, oldest first, up to the head', async () => {
      const { repositoryId, first } = await h.addRepository(T0);
      const a = await h.land(repositoryId, ['docs/a.md'], hours(1), 'Write a');
      const b = await h.land(repositoryId, ['docs/b.md'], hours(2), 'Write b');
      const m = await h.merge(repositoryId, [['docs/c.md'], ['docs/d.md']], hours(3), null);
      await h.port.refresh(repositoryId, 10_000);

      const all = read(await h.port.since(repositoryId, { sha: first }));
      expect(all.head).toBe(m);
      // The merged branch's own commits are not the default branch's.
      expect(all.commits.map((c) => c.sha)).toEqual([a, b, m]);
      expect(all.commits[0]).toMatchObject({ subject: 'Write a', at: hours(1).toISOString() });
      expect(read(await h.port.since(repositoryId, { sha: a })).commits.map((c) => c.sha)).toEqual([
        b,
        m,
      ]);
      expect(read(await h.port.since(repositoryId, { sha: m }))).toEqual({ head: m, commits: [] });
    });

    it('places each commit’s files with the code map: a child apart from its parent, the rest unclaimed', async () => {
      const { repositoryId, first } = await h.addRepository(T0);
      await h.land(
        repositoryId,
        [
          'src/payments/refunds/refund.ts',
          'src/payments/pay.ts',
          'src/payments/refunds/partial.ts',
          'README.md',
          'docs/guide.md',
        ],
        hours(1),
      );
      // A merge's files are the branch's, against the default branch before it.
      await h.merge(
        repositoryId,
        [['src/payments/refunds/a.ts'], ['src/payments/b.ts']],
        hours(2),
        null,
      );
      // Rogo's own record is not a change to the code.
      await h.land(repositoryId, ['_rogo/change-requests/cr-1/requirements.md'], hours(3));
      await h.port.refresh(repositoryId, 10_000);

      const { commits } = read(await h.port.since(repositoryId, { sha: first }));
      expect(commits.map((c) => [c.functionalAreas, c.unclaimed])).toEqual([
        [
          [
            { functionalAreaId: 'payments', files: 1 },
            { functionalAreaId: 'refunds', files: 2 },
          ],
          2,
        ],
        [
          [
            { functionalAreaId: 'payments', files: 1 },
            { functionalAreaId: 'refunds', files: 1 },
          ],
          0,
        ],
        [[], 0],
      ]);
    });

    // Step 2.2: a file counts under every functional area it belongs to, so a commit's per-id
    // counts may sum above its file count.
    it('counts a file under each of its functional areas: the counts may sum above the files', async () => {
      const { repositoryId, first } = await h.addRepository(T0);
      await h.land(repositoryId, ['src/checkout/cart.ts', 'src/checkout/pay.ts'], hours(1));
      await h.port.refresh(repositoryId, 10_000);

      const { commits } = read(await h.port.since(repositoryId, { sha: first }));
      expect(commits.map((c) => [c.functionalAreas, c.unclaimed])).toEqual([
        [
          [
            { functionalAreaId: 'payments', files: 2 },
            { functionalAreaId: 'refunds', files: 2 },
          ],
          0,
        ],
      ]);
    });

    it('names a Rogo change request’s merge by it, and any other commit by none', async () => {
      const { repositoryId, first } = await h.addRepository(T0);
      const changeRequestId = randomUUID();
      const rogo = await h.merge(
        repositoryId,
        [['src/payments/pay.ts']],
        hours(1),
        changeRequestId,
      );
      const person = await h.merge(repositoryId, [['docs/x.md']], hours(2), null);
      const pushed = await h.land(repositoryId, ['docs/y.md'], hours(3));
      await h.port.refresh(repositoryId, 10_000);

      const { commits } = read(await h.port.since(repositoryId, { sha: first }));
      expect(commits.map((c) => [c.sha, c.changeRequestId])).toEqual([
        [rogo, changeRequestId],
        [person, null],
        [pushed, null],
      ]);
    });

    it('reads after the commit that was the head at a time', async () => {
      const { repositoryId, first } = await h.addRepository(T0);
      const a = await h.land(repositoryId, ['docs/a.md'], hours(1));
      const b = await h.land(repositoryId, ['docs/b.md'], hours(3));
      await h.port.refresh(repositoryId, 10_000);

      const shas = async (at: Date): Promise<string[]> =>
        read(await h.port.since(repositoryId, { at: at.toISOString() })).commits.map((c) => c.sha);
      expect(await shas(hours(2))).toEqual([b]);
      expect(await shas(hours(0.5))).toEqual([a, b]);
      expect(await shas(hours(4))).toEqual([]);
      // Older than the branch: everything on it landed after.
      expect(await shas(hours(-24))).toEqual([first, a, b]);
    });

    it('answers no_such_commit for a commit history no longer holds, or never held', async () => {
      const { repositoryId, first } = await h.addRepository(T0);
      const a = await h.land(repositoryId, ['docs/a.md'], hours(1));
      await h.port.refresh(repositoryId, 10_000);
      const rewrite = await h.forcePush(repositoryId, first, ['docs/b.md'], hours(2));
      await h.port.refresh(repositoryId, 10_000);

      expect(await h.port.since(repositoryId, { sha: a })).toEqual({ unknown: 'no_such_commit' });
      expect(
        read(await h.port.since(repositoryId, { sha: first })).commits.map((c) => c.sha),
      ).toEqual([rewrite]);
      expect(await h.port.since(repositoryId, { sha: 'f'.repeat(40) })).toEqual({
        unknown: 'no_such_commit',
      });
      expect(await h.port.since(repositoryId, { sha: 'HEAD~1' })).toEqual({
        unknown: 'no_such_commit',
      });
    });

    it('names each commit’s author and counts its lines per path: one total split differently', async () => {
      const { repositoryId, first } = await h.addRepository(T0);
      const ana = { name: 'Ana Lima', email: 'ana@example.com' };
      const ben = { name: 'Ben Ode', email: 'ben@example.com' };
      await h.landEdits(
        repositoryId,
        [
          { write: 'src/a.ts', lines: 30 },
          { write: 'src/b.ts', lines: 10 },
        ],
        hours(1),
        ana,
      );
      await h.landEdits(
        repositoryId,
        [
          { write: 'src/c.ts', lines: 20 },
          { write: 'src/d.ts', lines: 20 },
        ],
        hours(2),
        ben,
      );
      await h.landEdits(repositoryId, [{ write: 'src/a.ts', lines: 5 }], hours(3), ana);
      await h.port.refresh(repositoryId, 10_000);

      const { commits } = read(await h.port.since(repositoryId, { sha: first }));
      expect(commits.map((c) => [c.author, c.paths])).toEqual([
        [
          ana,
          [
            { path: 'src/a.ts', added: 30, removed: 0 },
            { path: 'src/b.ts', added: 10, removed: 0 },
          ],
        ],
        [
          ben,
          [
            { path: 'src/c.ts', added: 20, removed: 0 },
            { path: 'src/d.ts', added: 20, removed: 0 },
          ],
        ],
        [ana, [{ path: 'src/a.ts', added: 5, removed: 30 }]],
      ]);
    });

    it('counts a binary file as no lines and a rename under its new path', async () => {
      const { repositoryId, first } = await h.addRepository(T0);
      const author = { name: 'Ana Lima', email: 'ana@example.com' };
      await h.landEdits(repositoryId, [{ write: 'docs/old.md', lines: 3 }], hours(1), author);
      await h.landEdits(
        repositoryId,
        [{ rename: 'docs/old.md', to: 'docs/new.md' }, { binary: 'assets/logo.png' }],
        hours(2),
        author,
      );
      await h.port.refresh(repositoryId, 10_000);

      const { commits } = read(await h.port.since(repositoryId, { sha: first }));
      expect(commits[1]).toMatchObject({
        paths: [
          { path: 'assets/logo.png', added: 0, removed: 0 },
          { path: 'docs/new.md', added: 0, removed: 0 },
        ],
        unclaimed: 3,
      });
    });

    it('reads up to the head at an end time, a commit at that time included', async () => {
      const { repositoryId, first } = await h.addRepository(T0);
      const a = await h.land(repositoryId, ['docs/a.md'], hours(1));
      const b = await h.land(repositoryId, ['docs/b.md'], hours(2));
      const c = await h.land(repositoryId, ['docs/c.md'], hours(3));
      await h.port.refresh(repositoryId, 10_000);

      const window = async (since: Date | string, until: Date): Promise<BaseMovesResult> =>
        h.port.since(
          repositoryId,
          typeof since === 'string'
            ? { sha: since, until: until.toISOString() }
            : { at: since.toISOString(), until: until.toISOString() },
        );
      const shas = async (since: Date | string, until: Date): Promise<string[]> =>
        read(await window(since, until)).commits.map((commit) => commit.sha);
      expect(await shas(hours(0.5), hours(2))).toEqual([a, b]);
      expect(await shas(first, hours(2.5))).toEqual([a, b]);
      expect(await shas(hours(1), hours(3))).toEqual([b, c]);
      expect(await shas(first, hours(0.5))).toEqual([]);
      expect(await shas(first, hours(-24))).toEqual([]);
      expect(read(await window(first, hours(2))).head).toBe(c);
    });

    it('answers no_checkout for a repository it cannot read', async () => {
      const { first } = await h.addRepository(T0);
      expect(await h.port.since(randomUUID(), { sha: first })).toEqual({ unknown: 'no_checkout' });
    });
  });
}
