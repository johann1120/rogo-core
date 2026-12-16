// The IIntakeStore port CONTRACT (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e): the cases every intake store must keep, run once against the fake
// (in `pnpm check`, IntakeStore.fake.spec.ts) and once against the Prisma store
// on the e2e database (in `check:all`, test/e2e/change-requests/intake-store.contract.e2e.spec.ts).
//
// Work item and customer ids are fresh per case: intakes hold them as plain
// ids, so no work item rows are needed, and no case sees another's intakes.

import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  type IIntakeStore,
  IntakeNotFoundError,
  IntakeOpenError,
  IntakeQuestionNotFoundError,
  type NewIntake,
  type NewQuestion,
} from '../../src/change-requests/core/cr-intake/ports/IntakeStore.port.js';

export interface IntakeStoreContractHarness {
  port: IIntakeStore;
  // Removes every intake of these work items, and everything kept with them.
  reset(workItemIds: string[]): Promise<void>;
  teardown?(): Promise<void>;
}

// Past the millisecond the last write was made in, so an order by time is
// not a tie.
function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5));
}

const REPO_A = randomUUID();
const REPO_B = randomUUID();

function question(id: string, batch: number, callId = `call-${String(batch)}`): NewQuestion {
  return {
    id,
    batch,
    question: `What about ${id}?`,
    why: 'It decides the scope.',
    affects: ['C1.scope'],
    location: 'src/app.ts:12',
    options: [
      {
        id: 'a',
        label: 'Keep it',
        detail: 'Nothing changes',
        recommended: true,
        reason: 'Smallest',
      },
      { id: 'b', label: 'Change it', detail: 'The screen changes' },
    ],
    callId,
  };
}

function input(workItemId: string, overrides: Partial<NewIntake> = {}): NewIntake {
  return {
    customerId: randomUUID(),
    workItemId,
    workItemRef: 'RQ-22',
    kind: 'request',
    mode: 'auto_session',
    pinned: { [REPO_A]: 'a'.repeat(40) },
    doneWhen: [
      { id: 'DW1', text: 'It logs in' },
      { id: 'DW2', text: 'It is fast' },
    ],
    workItemVersion: new Date('2026-09-27T10:00:00.123Z'),
    workItemDigest: 'd'.repeat(64),
    createdBy: 'ops@example.com',
    ...overrides,
  };
}

export function describeIntakeStoreContract(
  name: string,
  factory: () => Promise<IntakeStoreContractHarness>,
): void {
  describe(`IIntakeStore contract — ${name}`, () => {
    let h: IntakeStoreContractHarness;
    let used: string[] = [];

    function workItem(): string {
      const id = randomUUID();
      used.push(id);
      return id;
    }

    beforeAll(async () => {
      h = await factory();
    });

    afterEach(async () => {
      await h.reset(used);
      used = [];
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it('creates an intake as it was given, reading, numbered 1', async () => {
      const w = workItem();
      const assignments = [{ activityType: 'cr_intake', agentId: randomUUID() }];
      const created = await h.port.create(input(w, { assignments }));
      expect(created).toMatchObject({
        workItemId: w,
        workItemRef: 'RQ-22',
        kind: 'request',
        number: 1,
        status: 'reading',
        mode: 'auto_session',
        sessionKey: null,
        pinned: { [REPO_A]: 'a'.repeat(40) },
        doneWhen: [
          { id: 'DW1', text: 'It logs in' },
          { id: 'DW2', text: 'It is fast' },
        ],
        workItemVersion: new Date('2026-09-27T10:00:00.123Z'),
        workItemDigest: 'd'.repeat(64),
        assignments,
        verdict: null,
        submittedVersion: null,
        createdBy: 'ops@example.com',
        approvedBy: null,
        approvedAt: null,
        failureReason: null,
      });
      await expect(h.port.get(created.id)).resolves.toEqual(created);
      await expect(h.port.get(randomUUID())).resolves.toBeNull();
    });

    it('keeps one open intake per work item, and starts another once it is approved', async () => {
      const w = workItem();
      const first = await h.port.create(input(w));

      const refused = await h.port.create(input(w)).catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(IntakeOpenError);
      expect(refused).toMatchObject({ code: 'INTAKE_OPEN', workItemId: w, open: { id: first.id } });
      await expect(h.port.openFor(w)).resolves.toMatchObject({ id: first.id });

      await h.port.setStatus(first.id, 'approved', { approvedBy: 'ops@example.com' });
      await expect(h.port.openFor(w)).resolves.toBeNull();
      const second = await h.port.create(input(w));
      expect(second).toMatchObject({ number: 2, status: 'reading' });
      await expect(h.port.openFor(w)).resolves.toMatchObject({ id: second.id });

      // The approved one is not opened again beside it.
      await expect(h.port.setStatus(first.id, 'drafting')).rejects.toBeInstanceOf(IntakeOpenError);
      await expect(h.port.get(first.id)).resolves.toMatchObject({ status: 'approved' });
    });

    it('lists every open intake, and no closed one', async () => {
      const open = await h.port.create(input(workItem()));
      const approved = await h.port.create(input(workItem()));
      await h.port.setStatus(approved.id, 'approved', { approvedBy: 'ops@example.com' });
      const ids = await h.port.openIds();
      expect(ids).toContain(open.id);
      expect(ids).not.toContain(approved.id);
    });

    it("lists a customer's open intakes, of every work item, in the order they were started", async () => {
      const customerId = randomUUID();
      const first = await h.port.create(input(workItem(), { customerId }));
      await tick();
      const asking = await h.port.create(input(workItem(), { customerId }));
      await h.port.setStatus(asking.id, 'asking');
      await tick();
      const closed = await h.port.create(input(workItem(), { customerId }));
      await h.port.setStatus(closed.id, 'closed');
      const elsewhere = await h.port.create(input(workItem()));

      const open = await h.port.openForCustomer(customerId);
      expect(open.map((i) => [i.id, i.status])).toEqual([
        [first.id, 'reading'],
        [asking.id, 'asking'],
      ]);
      expect(open[1]).toEqual(await h.port.get(asking.id));
      expect(open.map((i) => i.id)).not.toContain(elsewhere.id);
      await expect(h.port.openForCustomer(randomUUID())).resolves.toEqual([]);
    });

    it('refuses the second of two starts made at once', async () => {
      const w = workItem();
      const results = await Promise.allSettled([h.port.create(input(w)), h.port.create(input(w))]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const lost = results.find((r) => r.status === 'rejected');
      expect(lost?.reason).toBeInstanceOf(IntakeOpenError);
      await expect(h.port.forWorkItem(w)).resolves.toHaveLength(1);
    });

    it('numbers each work item on its own, and lists its intakes newest first', async () => {
      const w = workItem();
      const other = workItem();
      const ids: string[] = [];
      for (const status of ['cancelled', 'failed', 'closed'] as const) {
        const intake = await h.port.create(input(w));
        ids.push(intake.id);
        await h.port.setStatus(intake.id, status);
      }
      await expect(h.port.create(input(other))).resolves.toMatchObject({ number: 1 });

      const listed = await h.port.forWorkItem(w);
      expect(listed.map((i) => [i.number, i.status])).toEqual([
        [3, 'closed'],
        [2, 'failed'],
        [1, 'cancelled'],
      ]);
      expect(listed.map((i) => i.id)).toEqual(ids.toReversed());
    });

    it('moves the status only from the ones named, and stamps who approved', async () => {
      const w = workItem();
      const intake = await h.port.create(input(w));

      await expect(
        h.port.setStatus(intake.id, 'drafting', { from: ['submitted'] }),
      ).resolves.toBeNull();
      await expect(h.port.get(intake.id)).resolves.toMatchObject({ status: 'reading' });

      await expect(
        h.port.setStatus(intake.id, 'drafting', { from: ['reading', 'asking'] }),
      ).resolves.toMatchObject({ status: 'drafting', approvedAt: null });

      const approved = await h.port.setStatus(intake.id, 'approved', {
        approvedBy: 'lead@example.com',
      });
      expect(approved).toMatchObject({ status: 'approved', approvedBy: 'lead@example.com' });
      expect(approved?.approvedAt).toBeInstanceOf(Date);

      await expect(h.port.setStatus(randomUUID(), 'drafting')).rejects.toBeInstanceOf(
        IntakeNotFoundError,
      );
    });

    // failures-always-visible 1.3 — a failed intake keeps why, for the page.
    it('keeps why a failed intake failed', async () => {
      const intake = await h.port.create(input(workItem()));
      await h.port.setStatus(intake.id, 'failed', {
        from: ['reading'],
        failureReason: 'provider route unreachable',
      });
      await expect(h.port.get(intake.id)).resolves.toMatchObject({
        status: 'failed',
        failureReason: 'provider route unreachable',
      });
    });

    it('keeps every proposal version, with what changed', async () => {
      const w = workItem();
      const intake = await h.port.create(input(w));
      await expect(h.port.latestProposal(intake.id)).resolves.toBeNull();

      const v1 = await h.port.addProposal(intake.id, {
        proposal: { understood: ['It logs in'] },
        changed: [],
      });
      expect(v1).toMatchObject({ version: 1, submitted: false, changed: [] });
      const v2 = await h.port.addProposal(intake.id, {
        proposal: { understood: ['It logs in'], changeRequests: [{ key: 'C1', title: 'Log in' }] },
        changed: ['C1.requirements', 'C1.scope'],
      });
      expect(v2).toMatchObject({
        version: 2,
        submitted: false,
        changed: ['C1.requirements', 'C1.scope'],
      });

      await expect(h.port.latestProposal(intake.id)).resolves.toEqual(v2);
      await expect(h.port.proposalAt(intake.id, 1)).resolves.toEqual(v1);
      await expect(h.port.proposalAt(intake.id, 3)).resolves.toBeNull();
      // A draft sets no verdict.
      await expect(h.port.get(intake.id)).resolves.toMatchObject({
        status: 'reading',
        submittedVersion: null,
        verdict: null,
      });

      // Versions count per intake.
      const other = await h.port.create(input(workItem()));
      await expect(
        h.port.addProposal(other.id, { proposal: {}, changed: [] }),
      ).resolves.toMatchObject({ version: 1 });
    });

    it('marks a submitted version, with its verdict, and keeps it through later drafts', async () => {
      const w = workItem();
      const intake = await h.port.create(input(w));
      await h.port.addProposal(intake.id, { proposal: { understood: ['draft'] }, changed: [] });
      const submitted = await h.port.addProposal(intake.id, {
        proposal: { verdict: { outcome: 'proceed' } },
        changed: ['verdict'],
        submitted: true,
        verdict: 'proceed',
      });
      expect(submitted).toMatchObject({ version: 2, submitted: true });
      await expect(h.port.get(intake.id)).resolves.toMatchObject({
        status: 'submitted',
        submittedVersion: 2,
        verdict: 'proceed',
      });

      await h.port.setStatus(intake.id, 'drafting');
      await h.port.addProposal(intake.id, {
        proposal: { understood: ['revised'] },
        changed: ['understood'],
      });
      await expect(h.port.get(intake.id)).resolves.toMatchObject({
        status: 'drafting',
        submittedVersion: 2,
        verdict: 'proceed',
      });
      await expect(h.port.latestProposal(intake.id)).resolves.toMatchObject({
        version: 3,
        submitted: false,
      });
    });

    // _plans/intake-reruns-and-ask-about-intake.md, 5.2: a run that outlived its intake.
    it('keeps a submit that lands on a cancelled intake as a version, and moves nothing', async () => {
      const w = workItem();
      const intake = await h.port.create(input(w));
      await h.port.setStatus(intake.id, 'cancelled');
      await expect(
        h.port.addProposal(intake.id, {
          proposal: { verdict: { outcome: 'proceed' } },
          changed: ['verdict'],
          submitted: true,
          verdict: 'proceed',
        }),
      ).resolves.toMatchObject({ version: 1, submitted: true });
      await expect(h.port.get(intake.id)).resolves.toMatchObject({
        status: 'cancelled',
        submittedVersion: null,
        verdict: null,
      });
    });

    it('lets one approve claim the submitted version; a second is approving, an older one stale', async () => {
      const w = workItem();
      const intake = await h.port.create(input(w));
      await h.port.addProposal(intake.id, { proposal: {}, changed: [] });
      await h.port.addProposal(intake.id, {
        proposal: {},
        changed: [],
        submitted: true,
        verdict: 'proceed',
      });

      await expect(h.port.claimApproval(intake.id, 1)).resolves.toMatchObject({
        outcome: 'stale',
        intake: { status: 'submitted' },
      });
      const claimed = await h.port.claimApproval(intake.id, 2);
      expect(claimed).toMatchObject({ outcome: 'claimed', intake: { status: 'approving' } });
      await expect(h.port.claimApproval(intake.id, 2)).resolves.toMatchObject({
        outcome: 'approving',
      });
      await expect(h.port.claimApproval(intake.id, 1)).resolves.toMatchObject({ outcome: 'stale' });

      // Nothing submitted, nothing to claim.
      const drafting = await h.port.create(input(workItem()));
      await expect(h.port.claimApproval(drafting.id, 1)).resolves.toMatchObject({
        outcome: 'not_submitted',
      });
      await expect(h.port.claimApproval(randomUUID(), 1)).rejects.toBeInstanceOf(
        IntakeNotFoundError,
      );
    });

    it('gives the claim to exactly one of two approves made at once', async () => {
      const intake = await h.port.create(input(workItem()));
      await h.port.addProposal(intake.id, {
        proposal: {},
        changed: [],
        submitted: true,
        verdict: 'proceed',
      });
      const claims = await Promise.all([
        h.port.claimApproval(intake.id, 1),
        h.port.claimApproval(intake.id, 1),
      ]);
      expect(claims.map((c) => c.outcome).toSorted((a, b) => a.localeCompare(b))).toEqual([
        'approving',
        'claimed',
      ]);
    });

    it('keeps a batch of questions, in number order, and says which batch waits', async () => {
      const intake = await h.port.create(input(workItem()));
      await expect(h.port.waitingBatch(intake.id)).resolves.toBeNull();

      const batch = await h.port.upsertQuestions(intake.id, [question('Q2', 1), question('Q1', 1)]);
      expect(batch.map((q) => q.id)).toEqual(['Q1', 'Q2']);
      expect(batch[0]).toMatchObject({
        batch: 1,
        question: 'What about Q1?',
        why: 'It decides the scope.',
        affects: ['C1.scope'],
        location: 'src/app.ts:12',
        callId: 'call-1',
        answer: null,
        answeredBy: null,
        answeredAt: null,
        history: [],
      });
      expect(batch[0]?.options).toEqual(question('Q1', 1).options);
      expect(batch[0]?.askedAt).toBeInstanceOf(Date);
      await expect(h.port.waitingBatch(intake.id)).resolves.toEqual(batch);

      await h.port.answer(
        intake.id,
        [{ questionId: 'Q1', answer: { optionId: 'a' } }],
        'ops@example.com',
      );
      await expect(h.port.waitingBatch(intake.id)).resolves.toHaveLength(2);
      await h.port.answer(
        intake.id,
        [{ questionId: 'Q2', answer: { useRecommendation: true } }],
        null,
      );
      await expect(h.port.waitingBatch(intake.id)).resolves.toBeNull();

      await h.port.upsertQuestions(intake.id, [question('Q10', 2), question('Q3', 2)]);
      const all = await h.port.questions(intake.id);
      expect(all.map((q) => q.id)).toEqual(['Q1', 'Q2', 'Q3', 'Q10']);
      await expect(h.port.waitingBatch(intake.id)).resolves.toMatchObject([
        { id: 'Q3', batch: 2, callId: 'call-2' },
        { id: 'Q10', batch: 2 },
      ]);
    });

    it('records a question’s level and who set it; asking again keeps it', async () => {
      const intake = await h.port.create(input(workItem()));
      const [plain, product] = await h.port.upsertQuestions(intake.id, [
        question('Q1', 1),
        { ...question('Q2', 1), level: 'product', levelSetBy: 'analyst' },
      ]);
      expect(plain).toMatchObject({ id: 'Q1', level: 'technical', levelSetBy: null });
      expect(product).toMatchObject({ id: 'Q2', level: 'product', levelSetBy: 'analyst' });

      const set = await h.port.setQuestionLevel(intake.id, 'Q1', 'product', 'ops@example.com');
      expect(set).toMatchObject({ id: 'Q1', level: 'product', levelSetBy: 'ops@example.com' });
      await h.port.upsertQuestions(intake.id, [question('Q1', 1)]);
      await expect(h.port.questions(intake.id)).resolves.toMatchObject([
        { id: 'Q1', level: 'product', levelSetBy: 'ops@example.com' },
        { id: 'Q2', level: 'product', levelSetBy: 'analyst' },
      ]);
      await expect(
        h.port.setQuestionLevel(intake.id, 'Q9', 'product', 'ops@example.com'),
      ).rejects.toBeInstanceOf(IntakeQuestionNotFoundError);
    });

    it('keeps every answer: a changed one goes onto the history with who and when', async () => {
      const intake = await h.port.create(input(workItem()));
      await h.port.upsertQuestions(intake.id, [question('Q1', 1), question('Q2', 1)]);

      const [first] = await h.port.answer(
        intake.id,
        [{ questionId: 'Q1', answer: { optionId: 'a' } }],
        'ops@example.com',
      );
      expect(first).toMatchObject({
        id: 'Q1',
        answer: { optionId: 'a' },
        answeredBy: 'ops@example.com',
        history: [],
      });
      expect(first?.answeredAt).toBeInstanceOf(Date);

      await tick();
      const [changed] = await h.port.answer(
        intake.id,
        [{ questionId: 'Q1', answer: { text: 'Only on the login page' } }],
        'lead@example.com',
      );
      expect(changed).toMatchObject({
        answer: { text: 'Only on the login page' },
        answeredBy: 'lead@example.com',
        history: [
          {
            answer: { optionId: 'a' },
            answeredBy: 'ops@example.com',
            answeredAt: first?.answeredAt,
          },
        ],
      });
      expect(changed?.answeredAt?.getTime()).toBeGreaterThan(first?.answeredAt?.getTime() ?? 0);

      const stored = await h.port.questions(intake.id);
      expect(stored[0]).toEqual(changed);
      expect(stored[1]).toMatchObject({ id: 'Q2', answer: null, history: [] });

      // Asked again, a question keeps its answer and its history.
      await h.port.upsertQuestions(intake.id, [{ ...question('Q1', 1), why: 'Sharper now.' }]);
      await expect(h.port.questions(intake.id)).resolves.toMatchObject([
        {
          id: 'Q1',
          why: 'Sharper now.',
          answer: { text: 'Only on the login page' },
          history: [{}],
        },
        { id: 'Q2' },
      ]);
    });

    it('writes nothing of a batch that names a question never asked', async () => {
      const intake = await h.port.create(input(workItem()));
      await h.port.upsertQuestions(intake.id, [question('Q1', 1)]);
      const refused = await h.port
        .answer(
          intake.id,
          [
            { questionId: 'Q1', answer: { optionId: 'b' } },
            { questionId: 'Q9', answer: { optionId: 'a' } },
          ],
          'ops@example.com',
        )
        .catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(IntakeQuestionNotFoundError);
      expect(refused).toMatchObject({ questionId: 'Q9' });
      await expect(h.port.questions(intake.id)).resolves.toMatchObject([
        { id: 'Q1', answer: null },
      ]);
    });

    it('upserts decisions by id and reads them in number order', async () => {
      const intake = await h.port.create(input(workItem()));
      await h.port.upsertDecisions(intake.id, [
        {
          id: 'D1',
          decision: 'Where',
          chosen: 'The login page',
          reason: 'Asked',
          source: 'owner',
          questionId: 'Q1',
        },
        {
          id: 'D2',
          decision: 'How',
          chosen: 'A cache',
          reason: 'The code has one',
          source: 'code',
          location: 'src/cache.ts:3',
        },
      ]);
      const written = await h.port.upsertDecisions(intake.id, [
        { id: 'D10', decision: 'When', chosen: 'Now', reason: 'Nobody said', source: 'default' },
        {
          id: 'D1',
          decision: 'Where',
          chosen: 'Every page',
          reason: 'Changed',
          source: 'owner',
          questionId: 'Q1',
        },
      ]);
      expect(written.map((d) => d.id)).toEqual(['D1', 'D10']);

      await expect(h.port.decisions(intake.id)).resolves.toEqual([
        {
          intakeId: intake.id,
          id: 'D1',
          decision: 'Where',
          chosen: 'Every page',
          reason: 'Changed',
          source: 'owner',
          questionId: 'Q1',
          location: null,
          basedOnRevision: null,
        },
        {
          intakeId: intake.id,
          id: 'D2',
          decision: 'How',
          chosen: 'A cache',
          reason: 'The code has one',
          source: 'code',
          questionId: null,
          location: 'src/cache.ts:3',
          basedOnRevision: null,
        },
        {
          intakeId: intake.id,
          id: 'D10',
          decision: 'When',
          chosen: 'Now',
          reason: 'Nobody said',
          source: 'default',
          questionId: null,
          location: null,
          basedOnRevision: null,
        },
      ]);
    });

    it('keeps comments and messages in the order written', async () => {
      const intake = await h.port.create(input(workItem()));
      await expect(h.port.comments(intake.id)).resolves.toEqual([]);
      const written = [];
      for (const [anchor, text] of [
        ['C1.scope', 'Leave the admin page out'],
        ['message', 'Also, the mobile app'],
        ['decisions.D5', 'Not this one'],
      ] as const) {
        written.push(await h.port.addComment(intake.id, { anchor, text, by: 'ops@example.com' }));
        await tick();
      }
      const comments = await h.port.comments(intake.id);
      expect(comments).toEqual(written);
      expect(comments.map((c) => c.anchor)).toEqual(['C1.scope', 'message', 'decisions.D5']);
      expect(comments[0]).toMatchObject({ intakeId: intake.id, by: 'ops@example.com' });
    });

    it('records a created change request once per key, and finds the intake by it', async () => {
      const intake = await h.port.create(input(workItem(), { kind: 'epic', workItemRef: 'E-22' }));
      const c1 = randomUUID();
      const c2 = randomUUID();

      const first = await h.port.recordChangeRequest(intake.id, {
        key: 'C2',
        position: 2,
        repositoryId: REPO_B,
        title: 'The admin side',
        changeRequestId: c2,
        linked: true,
      });
      expect(first).toMatchObject({
        key: 'C2',
        changeRequestId: c2,
        linked: true,
        startedAt: null,
      });
      expect(first.createdAt).toBeInstanceOf(Date);
      await h.port.recordChangeRequest(intake.id, {
        key: 'C1',
        position: 1,
        repositoryId: REPO_A,
        title: 'The login side',
        changeRequestId: c1,
        linked: true,
      });

      // Recorded again when a retried approve starts it: one row, its first
      // `createdAt`, now started; and a record after that keeps the start.
      await tick();
      const startedAt = new Date('2026-09-28T09:00:00.000Z');
      const started = await h.port.recordChangeRequest(intake.id, {
        key: 'C2',
        position: 2,
        repositoryId: REPO_B,
        title: 'The admin side',
        changeRequestId: c2,
        linked: true,
        startedAt,
      });
      expect(started).toMatchObject({ startedAt, createdAt: first.createdAt });
      await h.port.recordChangeRequest(intake.id, {
        key: 'C2',
        position: 2,
        repositoryId: REPO_B,
        title: 'The admin side',
        changeRequestId: c2,
        linked: true,
      });

      const rows = await h.port.changeRequests(intake.id);
      expect(rows.map((r) => [r.key, r.position, r.changeRequestId])).toEqual([
        ['C1', 1, c1],
        ['C2', 2, c2],
      ]);
      expect(rows[1]).toMatchObject({ startedAt, createdAt: first.createdAt });

      await expect(h.port.byChangeRequest(c2)).resolves.toMatchObject({
        id: intake.id,
        kind: 'epic',
      });
      await expect(h.port.byChangeRequest(randomUUID())).resolves.toBeNull();
    });

    // Stage 4, 9b: a rework restates a draft another intake of its Epic created, and records it
    // as its own.
    it('moves a change request another intake recorded to the one that records it now', async () => {
      const epic = workItem();
      const first = await h.port.create(input(epic, { kind: 'epic', workItemRef: 'E-22' }));
      const c1 = randomUUID();
      const c2 = randomUUID();
      for (const [key, changeRequestId] of [
        ['C1', c1],
        ['C2', c2],
      ] as const) {
        await h.port.recordChangeRequest(first.id, {
          key,
          position: Number(key.slice(1)),
          repositoryId: REPO_A,
          title: `Part ${key}`,
          changeRequestId,
          linked: true,
          ...(key === 'C1' && { startedAt: new Date('2026-09-28T09:00:00.000Z') }),
        });
      }
      await h.port.setStatus(first.id, 'approved');
      const rework = await h.port.create(
        input(epic, { kind: 'epic', workItemRef: 'E-22', purpose: 'rework', reason: 'Why' }),
      );

      // Under another key of the rework: its place in the next plan.
      const moved = await h.port.recordChangeRequest(rework.id, {
        key: 'C3',
        position: 3,
        repositoryId: REPO_A,
        title: 'Part C2, restated',
        changeRequestId: c2,
        linked: true,
      });
      expect(moved).toMatchObject({ intakeId: rework.id, key: 'C3', changeRequestId: c2 });

      expect((await h.port.changeRequests(first.id)).map((r) => r.changeRequestId)).toEqual([c1]);
      expect(
        (await h.port.changeRequests(rework.id)).map((r) => [r.key, r.changeRequestId]),
      ).toEqual([['C3', c2]]);
      await expect(h.port.byChangeRequest(c2)).resolves.toMatchObject({ id: rework.id });
      await expect(h.port.byChangeRequest(c1)).resolves.toMatchObject({ id: first.id });

      // Recorded again by the same intake under the same key: one row still.
      await h.port.recordChangeRequest(rework.id, {
        key: 'C3',
        position: 3,
        repositoryId: REPO_A,
        title: 'Part C2, restated',
        changeRequestId: c2,
        linked: true,
      });
      expect(await h.port.changeRequests(rework.id)).toHaveLength(1);
      // The same intake under another key is still refused.
      await expect(
        h.port.recordChangeRequest(rework.id, {
          key: 'C4',
          position: 4,
          repositoryId: REPO_A,
          title: 'Twice',
          changeRequestId: c2,
          linked: true,
        }),
      ).rejects.toThrow();
    });

    it('keeps the session key, and the work item as read again', async () => {
      const intake = await h.port.create(input(workItem()));
      await expect(h.port.setSession(intake.id, `cr-intake:${intake.id}`)).resolves.toMatchObject({
        sessionKey: `cr-intake:${intake.id}`,
      });
      await expect(h.port.setSession(intake.id, null)).resolves.toMatchObject({ sessionKey: null });

      const reread = await h.port.rereadWorkItem(intake.id, {
        workItemRef: 'E-22',
        kind: 'epic',
        doneWhen: [{ id: 'DW1', text: 'It logs in everywhere' }],
        workItemVersion: new Date('2026-09-28T08:00:00.456Z'),
        workItemDigest: 'e'.repeat(64),
        pinned: { [REPO_A]: 'a'.repeat(40), [REPO_B]: 'b'.repeat(40) },
      });
      expect(reread).toMatchObject({
        number: 1,
        workItemRef: 'E-22',
        kind: 'epic',
        doneWhen: [{ id: 'DW1', text: 'It logs in everywhere' }],
        workItemVersion: new Date('2026-09-28T08:00:00.456Z'),
        workItemDigest: 'e'.repeat(64),
        pinned: { [REPO_A]: 'a'.repeat(40), [REPO_B]: 'b'.repeat(40) },
      });
      await expect(h.port.get(intake.id)).resolves.toEqual(reread);
    });

    it("keeps the engine's draft: none before the first merge, then merged key by key", async () => {
      const intake = await h.port.create(input(workItem()));
      await expect(h.port.readEngineDraft(intake.id)).resolves.toBeNull();

      await h.port.mergeEngineDraft(intake.id, {
        calls: [{ tool: 'update_proposal' }],
        nested: { a: 1 },
      });
      await h.port.mergeEngineDraft(intake.id, {
        nested: { b: 2 },
        submitted: { verdict: 'proceed' },
      });
      await expect(h.port.readEngineDraft(intake.id)).resolves.toEqual({
        calls: [{ tool: 'update_proposal' }],
        nested: { b: 2 },
        submitted: { verdict: 'proceed' },
      });
      // The draft is not part of the intake as read.
      await expect(h.port.get(intake.id)).resolves.not.toHaveProperty('engineDraft');

      await expect(h.port.mergeEngineDraft(randomUUID(), { a: 1 })).rejects.toBeInstanceOf(
        IntakeNotFoundError,
      );
    });

    it('refuses a write on an intake that does not exist', async () => {
      const missing = randomUUID();
      const refusals = [
        h.port.addProposal(missing, { proposal: {}, changed: [] }),
        h.port.upsertQuestions(missing, [question('Q1', 1)]),
        h.port.answer(missing, [{ questionId: 'Q1', answer: { optionId: 'a' } }], null),
        h.port.upsertDecisions(missing, [
          { id: 'D1', decision: 'd', chosen: 'c', reason: 'r', source: 'default' },
        ]),
        h.port.addComment(missing, { anchor: 'message', text: 'hello', by: null }),
        h.port.recordChangeRequest(missing, {
          key: 'C1',
          position: 1,
          repositoryId: REPO_A,
          title: 't',
          changeRequestId: randomUUID(),
          linked: false,
        }),
        h.port.setSession(missing, null),
      ];
      for (const refusal of await Promise.allSettled(refusals)) {
        expect(refusal.status).toBe('rejected');
        if (refusal.status === 'rejected')
          expect(refusal.reason).toBeInstanceOf(IntakeNotFoundError);
      }
      await expect(h.port.questions(missing)).resolves.toEqual([]);
      await expect(h.port.proposalAt(missing, 1)).resolves.toBeNull();
    });
  });
}
