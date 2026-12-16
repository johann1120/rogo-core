// The IBaseConflicts port CONTRACT (_plans/merge-conflict-with-main.md 1.4): a found merge
// conflict is written with its items and a queued proposal; the same one found again is kept
// with its proposals and decisions and gains the record; a different one supersedes it; one
// proposal runs at a time under a lease, which only its holder renews; a settled-only claim
// waits for the change request to stop moving; decisions and the resolve need it open; a
// person's requeue only from `failed`. Run against the fake in `pnpm check`
// (BaseConflicts.fake.spec.ts) and against Prisma on the e2e database
// (test/e2e/change-requests/base-conflicts.contract.e2e.spec.ts).
//
// The e2e api's own propose loop runs beside the Prisma run, every 5 s, on the same table. It
// claims settled-only — a merge conflict whose change request is parked or ended — and every
// change request this contract seeds is mid-run (`final_review`), so the loop never takes one of
// its rows. Only the harness's `park` makes one settled; the Prisma harness has none (the loop
// would race it), and the e2e scenarios (test/e2e/base-conflict.e2e.spec.ts) prove that half on
// Prisma, through the loop itself.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type {
  NewBaseConflict,
  NewBaseConflictItem,
} from '../../src/change-requests/core/domain/base-conflict.js';
import type {
  ClaimOptions,
  IBaseConflicts,
} from '../../src/change-requests/core/ports/BaseConflicts.port.js';

export interface BaseConflictsContractHarness {
  port: IBaseConflicts;
  // A started change request the merge conflicts can belong to; its id.
  seedChangeRequest(): Promise<string>;
  // A redo request of that change request; its id.
  seedRedoRequest(changeRequestId: string): Promise<string>;
  // A record id the check refused (a uuid).
  recordId(): string;
  // Parks the change request (`blocked`), settling it for a settled-only claim. Absent where
  // another claimant shares the table and would take its rows (the e2e api's loop).
  park?(changeRequestId: string): Promise<void>;
  teardown?(): Promise<void>;
}

function found(changeRequestId: string, over: Partial<NewBaseConflict> = {}): NewBaseConflict {
  return {
    changeRequestId,
    source: 'check',
    redoRequestId: null,
    activityType: 'cr_reviewer',
    targetBranch: 'develop',
    targetSha: 't'.repeat(40),
    oursSha: 'o'.repeat(40),
    commits: [
      { sha: 'c2'.padEnd(40, '0'), subject: 'fix(web): the picker the other way' },
      { sha: 'c1'.padEnd(40, '0'), subject: 'chore: bump' },
    ],
    commitsTotal: 2,
    files: ['src/picker.ts', 'logo.png'],
    ...over,
  };
}

const TEXT: NewBaseConflictItem = {
  path: 'src/picker.ts',
  ordinal: 0,
  kind: 'text',
  why: null,
  leftPath: null,
  rightPath: null,
  left: 'const a = 2;\n',
  right: 'const a = 3;\n',
  base: 'const a = 1;\n',
  contextBefore: '// before\n',
  contextAfter: '// after\n',
  startLine: 12,
};
const SECOND: NewBaseConflictItem = {
  ...TEXT,
  ordinal: 1,
  startLine: 40,
  left: 'x\n',
  right: 'y\n',
};
const BINARY: NewBaseConflictItem = {
  ...TEXT,
  path: 'logo.png',
  ordinal: 2,
  kind: 'file',
  why: 'binary',
  left: null,
  right: null,
  base: null,
  contextBefore: '',
  contextAfter: '',
  startLine: null,
};
const ITEMS = [BINARY, TEXT, SECOND];

const WHY = ['Keeps both changes.', 'The target renamed it; this CR changed its value.'];

export function describeBaseConflictsContract(
  name: string,
  factory: () => Promise<BaseConflictsContractHarness>,
): void {
  describe(`IBaseConflicts contract — ${name}`, () => {
    let h: BaseConflictsContractHarness;

    beforeAll(async () => {
      h = await factory();
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it('writes a found merge conflict open, its proposal queued, its items in order', async () => {
      const cr = await h.seedChangeRequest();
      const record = h.recordId();
      const opened = await h.port.open(found(cr), ITEMS, record);
      expect(opened).toMatchObject({
        changeRequestId: cr,
        source: 'check',
        redoRequestId: null,
        activityType: 'cr_reviewer',
        targetBranch: 'develop',
        targetSha: 't'.repeat(40),
        oursSha: 'o'.repeat(40),
        commitsTotal: 2,
        files: ['src/picker.ts', 'logo.png'],
        recordIds: [record],
        status: 'open',
        proposalState: 'queued',
        proposalError: null,
        leaseHolder: null,
        leaseExpiresAt: null,
        proposedBy: null,
        resolvedBy: null,
        resolvedAt: null,
        mergeSha: null,
      });
      expect(opened.commits).toEqual(found(cr).commits);
      expect(opened.createdAt).toBeInstanceOf(Date);

      const got = await h.port.get(opened.id);
      expect(got?.items.map((i) => i.ordinal)).toEqual([0, 1, 2]);
      expect(got?.items[0]).toMatchObject({
        ...TEXT,
        baseConflictId: opened.id,
        proposal: null,
        decision: null,
      });
      expect(got?.items[2]).toMatchObject({ ...BINARY, proposal: null, decision: null });

      const current = await h.port.current(cr);
      expect(current?.id).toBe(opened.id);
      expect(current?.counts).toEqual({
        conflicts: 3,
        proposed: 0,
        decided: 0,
        files: [
          { path: 'src/picker.ts', conflicts: 2 },
          { path: 'logo.png', conflicts: 1 },
        ],
      });
      expect(await h.port.current(await h.seedChangeRequest())).toBeNull();
    });

    it('found again at the same head and target sha: kept, with its decisions, and gains the record', async () => {
      const cr = await h.seedChangeRequest();
      const [first, second] = [h.recordId(), h.recordId()];
      const opened = await h.port.open(found(cr), ITEMS, first);
      const item = (await h.port.get(opened.id))?.items[0];
      if (item === undefined) throw new Error('no item');
      await h.port.decide(item.id, { outcome: 'left', text: null }, 'auth0|ada');

      const again = await h.port.open(found(cr), [TEXT], second);
      const twice = await h.port.open(found(cr), [TEXT], second);

      expect(again.id).toBe(opened.id);
      expect(twice.recordIds).toEqual([first, second]);
      const got = await h.port.get(opened.id);
      expect(got?.items).toHaveLength(3);
      expect(got?.items[0]?.decision).toMatchObject({ outcome: 'left', by: 'auth0|ada' });
    });

    it('a new target sha or head supersedes the open one', async () => {
      const cr = await h.seedChangeRequest();
      const old = await h.port.open(found(cr), ITEMS, h.recordId());
      const moved = await h.port.open(
        found(cr, { targetSha: 'u'.repeat(40) }),
        [TEXT],
        h.recordId(),
      );
      expect(moved.id).not.toBe(old.id);
      expect((await h.port.get(old.id))?.status).toBe('superseded');
      expect((await h.port.current(cr))?.id).toBe(moved.id);

      const head = await h.port.open(
        found(cr, { targetSha: 'u'.repeat(40), oursSha: 'p'.repeat(40) }),
        [TEXT],
        h.recordId(),
      );
      expect(head.id).not.toBe(moved.id);
      expect((await h.port.get(moved.id))?.status).toBe('superseded');
    });

    it('a redo’s merge conflict is the same while its redo request is, whatever the shas', async () => {
      const cr = await h.seedChangeRequest();
      const redo = await h.seedRedoRequest(cr);
      const opened = await h.port.open(
        found(cr, { source: 'redo', redoRequestId: redo }),
        ITEMS,
        h.recordId(),
      );
      const again = await h.port.open(
        found(cr, { source: 'redo', redoRequestId: redo, targetSha: 'u'.repeat(40) }),
        ITEMS,
        h.recordId(),
      );
      expect(again.id).toBe(opened.id);
      expect(again).toMatchObject({ source: 'redo', redoRequestId: redo });
      expect(again.recordIds).toHaveLength(2);

      // A check at the same shas is another merge conflict.
      const check = await h.port.open(found(cr), ITEMS, h.recordId());
      expect(check.id).not.toBe(opened.id);
      expect((await h.port.get(opened.id))?.status).toBe('superseded');
    });

    it('claims the oldest queued proposal under a lease; another holder waits for it to expire', async () => {
      const now = new Date();
      // What earlier cases left queued is held elsewhere, for an hour.
      await drain(h.port, now);
      const [a, b] = [await h.seedChangeRequest(), await h.seedChangeRequest()];
      const first = await h.port.open(found(a), ITEMS, h.recordId());
      const second = await h.port.open(found(b), ITEMS, h.recordId());

      expect((await h.port.claimProposal('api-1', 60_000, { now }))?.id).toBe(first.id);
      expect((await h.port.claimProposal('api-1', 60_000, { now }))?.id).toBe(second.id);
      expect(await h.port.claimProposal('api-1', 60_000, { now })).toBeNull();
      const held = await h.port.get(first.id);
      expect(held).toMatchObject({ proposalState: 'running', leaseHolder: 'api-1' });
      expect(held?.leaseExpiresAt?.getTime()).toBe(now.getTime() + 60_000);
      expect(held?.items).toHaveLength(3);

      // Still leased: nobody else takes it.
      expect(
        await h.port.claimProposal('api-2', 60_000, { now: new Date(now.getTime() + 1000) }),
      ).toBeNull();

      // Past the lease: the next claim takes it again, the oldest first.
      const after = await h.port.claimProposal('api-2', 60_000, {
        now: new Date(now.getTime() + 61_000),
      });
      expect(after?.id).toBe(first.id);
      expect((await h.port.get(first.id))?.leaseHolder).toBe('api-2');
    });

    it('stores the proposals only while holding the lease', async () => {
      const cr = await h.seedChangeRequest();
      const opened = await h.port.open(found(cr), ITEMS, h.recordId());
      const items = (await h.port.get(opened.id))?.items ?? [];
      const proposals = items.map((item) => ({
        itemId: item.id,
        proposal:
          item.kind === 'file'
            ? { choice: 'right' as const, text: null, why: WHY }
            : { choice: 'merged' as const, text: 'const a = 4;\n', why: WHY },
      }));
      // Not claimed: nobody holds it.
      expect(await h.port.storeProposals(opened.id, 'api-1', proposals, null)).toBe(false);

      const holder = await claimThis(h.port, opened.id, 'api-1');
      expect(await h.port.storeProposals(opened.id, 'api-2', proposals, null)).toBe(false);
      expect(await h.port.storeProposals(opened.id, holder, proposals, 'agent-opus')).toBe(true);

      const got = await h.port.get(opened.id);
      expect(got).toMatchObject({
        proposalState: 'proposed',
        proposedBy: 'agent-opus',
        leaseHolder: null,
        leaseExpiresAt: null,
      });
      expect(got?.items[0]?.proposal).toEqual({
        choice: 'merged',
        text: 'const a = 4;\n',
        why: WHY,
      });
      expect(got?.items[2]?.proposal).toEqual({ choice: 'right', text: null, why: WHY });
      expect((await h.port.current(cr))?.counts.proposed).toBe(3);
      // Proposed: no claim takes it again.
      expect(await h.port.storeProposals(opened.id, holder, proposals, null)).toBe(false);
    });

    it('a failed proposal says why; a person queues it again, never a running one', async () => {
      const cr = await h.seedChangeRequest();
      const opened = await h.port.open(found(cr), ITEMS, h.recordId());
      expect(await h.port.requeueProposal(opened.id, null)).toBe(false);

      const holder = await claimThis(h.port, opened.id, 'api-1');
      expect(await h.port.requeueProposal(opened.id, null)).toBe(false);
      expect(await h.port.failProposal(opened.id, 'api-2', 'nope')).toBe(false);
      expect(await h.port.failProposal(opened.id, holder, 'the model ran out of turns')).toBe(true);
      expect(await h.port.get(opened.id)).toMatchObject({
        proposalState: 'failed',
        proposalError: 'the model ran out of turns',
        leaseHolder: null,
      });

      expect(await h.port.requeueProposal(opened.id, null)).toBe(true);
      expect(await h.port.get(opened.id)).toMatchObject({
        proposalState: 'queued',
        proposalError: null,
      });
    });

    it('the holder puts a running proposal back when no slot was free', async () => {
      const cr = await h.seedChangeRequest();
      const opened = await h.port.open(found(cr), ITEMS, h.recordId());
      const holder = await claimThis(h.port, opened.id, 'api-1');
      expect(await h.port.requeueProposal(opened.id, 'api-2')).toBe(false);
      expect(await h.port.requeueProposal(opened.id, holder)).toBe(true);
      expect(await h.port.get(opened.id)).toMatchObject({
        proposalState: 'queued',
        leaseHolder: null,
        leaseExpiresAt: null,
      });
    });

    it('a holder that starts again takes back what it still ran: queued at once, whatever the lease', async () => {
      const now = new Date();
      await drain(h.port, now);
      // A holder no other case uses: the e2e database keeps every run's rows.
      const holder = `api-restarted-${h.recordId()}`;
      const [a, b, c, d] = [
        await h.seedChangeRequest(),
        await h.seedChangeRequest(),
        await h.seedChangeRequest(),
        await h.seedChangeRequest(),
      ];
      const running = await h.port.open(found(a), ITEMS, h.recordId());
      const proposed = await h.port.open(found(b), ITEMS, h.recordId());
      const elsewhere = await h.port.open(found(c), ITEMS, h.recordId());
      const superseded = await h.port.open(found(d), ITEMS, h.recordId());
      const hour = 3_600_000;
      expect((await h.port.claimProposal(holder, hour, { now }))?.id).toBe(running.id);
      expect((await h.port.claimProposal(holder, hour, { now }))?.id).toBe(proposed.id);
      expect((await h.port.claimProposal('api-other', hour, { now }))?.id).toBe(elsewhere.id);
      expect((await h.port.claimProposal(holder, hour, { now }))?.id).toBe(superseded.id);
      expect(await h.port.storeProposals(proposed.id, holder, [], null)).toBe(true);
      await h.port.supersedeOpen(d);

      expect(await h.port.requeueHeldBy(holder)).toBe(1);
      expect(await h.port.get(running.id)).toMatchObject({
        proposalState: 'queued',
        proposalError: null,
        leaseHolder: null,
        leaseExpiresAt: null,
      });
      expect((await h.port.get(proposed.id))?.proposalState).toBe('proposed');
      expect(await h.port.get(elsewhere.id)).toMatchObject({
        proposalState: 'running',
        leaseHolder: 'api-other',
      });
      expect(await h.port.get(superseded.id)).toMatchObject({
        status: 'superseded',
        proposalState: 'running',
      });
      expect(await h.port.requeueHeldBy(holder)).toBe(0);
      // Claimable again now, not an hour from now.
      expect((await h.port.claimProposal('api-next', 60_000, { now }))?.id).toBe(running.id);
    });

    it('the holder renews its lease while it holds it; nobody else can, nor once it went', async () => {
      const cr = await h.seedChangeRequest();
      const opened = await h.port.open(found(cr), ITEMS, h.recordId());
      const holder = await claimThis(h.port, opened.id, 'api-1');
      // A holder no other case uses for the take-over: the e2e database keeps every run's rows.
      const next = `api-next-${h.recordId()}`;

      const now = new Date();
      expect(await h.port.renewProposal(opened.id, holder, 60_000, now)).toBe(true);
      const renewed = await h.port.get(opened.id);
      expect(renewed?.leaseExpiresAt?.getTime()).toBe(now.getTime() + 60_000);
      expect(renewed).toMatchObject({ proposalState: 'running', leaseHolder: holder });
      expect(await h.port.renewProposal(opened.id, next, 60_000, now)).toBe(false);

      // Past the renewed lease another holder takes it: the first one's renewal is refused.
      await claimThis(h.port, opened.id, next, { now: new Date(now.getTime() + 61_000) });
      expect(await h.port.renewProposal(opened.id, holder, 60_000)).toBe(false);
      expect((await h.port.get(opened.id))?.leaseHolder).toBe(next);

      // Proposed: nothing left to renew.
      expect(await h.port.storeProposals(opened.id, next, [], null)).toBe(true);
      expect(await h.port.renewProposal(opened.id, next, 60_000)).toBe(false);

      // Superseded while it runs: its holder's renewal is refused, so the run stops.
      const other = await h.seedChangeRequest();
      const running = await h.port.open(found(other), ITEMS, h.recordId());
      const runner = await claimThis(h.port, running.id, 'api-1');
      await h.port.supersedeOpen(other);
      expect(await h.port.renewProposal(running.id, runner, 60_000)).toBe(false);
    });

    it('a settled-only claim waits until the change request stops moving', async () => {
      const cr = await h.seedChangeRequest();
      const opened = await h.port.open(found(cr), ITEMS, h.recordId());
      // Mid-run: never taken by a settled-only claim, whatever else is claimable.
      for (let i = 0; i < 50; i++) {
        const claim = await h.port.claimProposal('api-1', 60_000, { settledOnly: true });
        if (claim === null) break;
        expect(claim.id).not.toBe(opened.id);
      }
      expect((await h.port.get(opened.id))?.proposalState).toBe('queued');
      if (h.park === undefined) return;

      await h.park(cr);
      expect(await claimThis(h.port, opened.id, 'api-1', { settledOnly: true })).toBe('api-1');
    });

    it('a superseded merge conflict is never claimed', async () => {
      const cr = await h.seedChangeRequest();
      const opened = await h.port.open(found(cr), ITEMS, h.recordId());
      expect(await h.port.supersedeOpen(cr)).toBe(1);
      expect(await h.port.supersedeOpen(cr)).toBe(0);
      expect(await h.port.current(cr)).toBeNull();
      for (let i = 0; i < 50; i++) {
        const claim = await h.port.claimProposal('api-1', 60_000);
        if (claim === null) break;
        expect(claim.id).not.toBe(opened.id);
      }
    });

    it('a decision lands while open, a later one replaces it; none once superseded', async () => {
      const cr = await h.seedChangeRequest();
      const opened = await h.port.open(found(cr), ITEMS, h.recordId());
      const [text] = (await h.port.get(opened.id))?.items ?? [];
      if (text === undefined) throw new Error('no item');

      const first = await h.port.decide(
        text.id,
        { outcome: 'approved', text: 'const a = 4;\n' },
        'auth0|ada',
      );
      expect(first?.decision).toMatchObject({
        outcome: 'approved',
        text: 'const a = 4;\n',
        by: 'auth0|ada',
      });
      expect(first?.decision?.at).toBeInstanceOf(Date);
      const second = await h.port.decide(
        text.id,
        { outcome: 'edited', text: 'const a = 5;\n' },
        'auth0|bo',
      );
      expect(second?.decision).toMatchObject({
        outcome: 'edited',
        text: 'const a = 5;\n',
        by: 'auth0|bo',
      });
      expect((await h.port.current(cr))?.counts.decided).toBe(1);

      expect(
        await h.port.decide(
          '00000000-0000-4000-8000-00000000dead',
          { outcome: 'left', text: null },
          'x',
        ),
      ).toBeNull();
      await h.port.supersedeOpen(cr);
      expect(
        await h.port.decide(text.id, { outcome: 'right', text: null }, 'auth0|ada'),
      ).toBeNull();
      expect((await h.port.get(opened.id))?.items[0]?.decision?.outcome).toBe('edited');
    });

    it('resolves only once every conflict is decided, and only while open', async () => {
      const cr = await h.seedChangeRequest();
      const opened = await h.port.open(found(cr), ITEMS, h.recordId());
      const items = (await h.port.get(opened.id))?.items ?? [];
      const [last, ...rest] = items.toReversed();
      for (const item of rest) {
        await h.port.decide(item.id, { outcome: 'left', text: null }, 'auth0|ada');
      }
      expect(await h.port.resolve(opened.id, 'm'.repeat(40), 'auth0|ada')).toBe(false);
      if (last === undefined) throw new Error('no item');
      await h.port.decide(last.id, { outcome: 'right', text: null }, 'auth0|ada');

      expect(await h.port.resolve(opened.id, 'm'.repeat(40), 'auth0|ada')).toBe(true);
      const got = await h.port.get(opened.id);
      expect(got).toMatchObject({
        status: 'resolved',
        mergeSha: 'm'.repeat(40),
        resolvedBy: 'auth0|ada',
      });
      expect(got?.resolvedAt).toBeInstanceOf(Date);
      expect(await h.port.resolve(opened.id, 'n'.repeat(40), 'auth0|bo')).toBe(false);
      expect(await h.port.current(cr)).toBeNull();
      // A resolved one is not open: a new finding is a new merge conflict.
      const next = await h.port.open(found(cr), ITEMS, h.recordId());
      expect(next.id).not.toBe(opened.id);
      expect((await h.port.get(opened.id))?.status).toBe('resolved');
    });
  });
}

// Every claimable proposal held by another process for an hour from `now`.
async function drain(port: IBaseConflicts, now: Date): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if ((await port.claimProposal('elsewhere', 3_600_000, { now })) === null) return;
  }
}

// Claims until `id` comes up (rows other cases left queued are claimed on the way); its holder.
async function claimThis(
  port: IBaseConflicts,
  id: string,
  holder: string,
  options: ClaimOptions = {},
): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const claim = await port.claimProposal(holder, 600_000, options);
    if (claim === null) break;
    if (claim.id === id) return holder;
  }
  throw new Error(`merge conflict ${id} was never claimed`);
}
