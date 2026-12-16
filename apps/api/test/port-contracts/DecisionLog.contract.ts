// The IDecisionLog port CONTRACT (_plans/jev/jev-pilots-implementation.md 2.3, 2.9): a row is
// claimed once per (purpose, subject) and a second claim gets that row; a completion fills it,
// the questions, answers and attempts reading back as written; labels are kept per question and
// source, and a person's is never replaced; `unlabelled` and `forReport` read what a person labels
// and what a report fits. Run against the fake in `pnpm check` (DecisionLog.fake.spec.ts) and
// against Prisma on the e2e database (test/e2e/change-requests/decision-log.contract.e2e.spec.ts).
//
// Every case runs under a purpose of its own (`harness.purpose()`), so rows other runs left in a
// shared table are never read.

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type {
  DecisionAttempt,
  DecisionClaim,
  DecisionCompletion,
  DecisionLabel,
  IDecisionLog,
  LabelSource,
} from '../../src/change-requests/core/decide/ports/DecisionLog.port.js';

export interface DecisionLogContractHarness {
  log: IDecisionLog;
  // A purpose no other case or run uses.
  purpose(): string;
  teardown?(): Promise<void>;
}

const at = (minute: number): Date => new Date(Date.UTC(2026, 9, 8, 10, minute));

function claim(purpose: string, key: string, over: Partial<DecisionClaim> = {}): DecisionClaim {
  return {
    id: randomUUID(),
    purpose,
    questionVersion: 1,
    mode: 'advise',
    subject: { kind: 'park', key },
    clientId: null,
    customerId: randomUUID(),
    repositoryId: null,
    changeRequestId: randomUUID(),
    correlationId: 'corr-1',
    questions: [
      {
        id: 'cause',
        kind: 'choice',
        instructions: 'What caused it?',
        options: [
          { key: 'environment', criterion: 'The box.' },
          { key: 'unknown', criterion: 'Cannot tell.' },
          { key: 'provider', criterion: 'The provider.' },
        ],
      },
      { id: 'resume', kind: 'noul', instructions: 'Would Resume pass?', criteria: { yes: 'Yes.' } },
    ],
    stateSummary: 'reason: post-run: push failed',
    state: null,
    createdAt: at(0),
    ...over,
  };
}

const ATTEMPT: DecisionAttempt = {
  model: 'typesafe/jev-1.13.0',
  modelEntryId: '00000000-0000-4000-8000-0000000000e1',
  outcome: 'ok',
  durationMs: 81,
  inputTokens: 296,
  outputTokens: 0,
  costUsd: 0.000_012_432,
  modelVersion: 'jev-1.13.0',
  detail: null,
};

const COMPLETED: DecisionCompletion = {
  outcome: 'ok',
  model: 'typesafe/jev-1.13.0',
  provider: 'typesafe',
  modelEntryId: null,
  modelVersion: 'jev-1.13.0',
  attempts: [ATTEMPT],
  answers: {
    cause: {
      kind: 'choice',
      choice: 'provider',
      probabilities: { environment: 0.1, unknown: 0.05, provider: 0.85 },
      confidence: 0.775,
    },
    resume: { kind: 'noul', pYes: 0.7 },
  },
  tokensInput: 296,
  durationMs: 90,
  costUsd: 0.000_012_432,
  completedAt: at(1),
};

function label(decisionId: string, source: LabelSource, value: unknown, questionId = 'resume') {
  return {
    decisionId,
    questionId,
    source,
    value,
    labelledBy: source === 'person' ? 'auth0|ada' : `${source}:rule`,
    labelledAt: at(5),
  } satisfies DecisionLabel;
}

const sorted = (labels: readonly DecisionLabel[]) =>
  labels
    .map((l) => [l.questionId, l.source, l.value])
    .toSorted((a, b) =>
      `${String(a[0])}${String(a[1])}`.localeCompare(`${String(b[0])}${String(b[1])}`),
    );

export function describeDecisionLogContract(
  name: string,
  makeHarness: () => Promise<DecisionLogContractHarness>,
): void {
  describe(`IDecisionLog contract — ${name}`, () => {
    let h: DecisionLogContractHarness;

    beforeAll(async () => {
      h = await makeHarness();
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    it('claims a subject once: a second claim gets the first row, pending', async () => {
      const purpose = h.purpose();
      const first = claim(purpose, 'e1');
      const won = await h.log.claim(first);
      expect(won.claimed).toBe(true);
      expect(won.row).toMatchObject({
        id: first.id,
        purpose,
        outcome: 'pending',
        subject: { kind: 'park', key: 'e1' },
        model: null,
        answers: null,
        attempts: [],
        tokensInput: 0,
        costUsd: null,
        completedAt: null,
      });
      const again = await h.log.claim(claim(purpose, 'e1'));
      expect(again).toMatchObject({ claimed: false, row: { id: first.id, outcome: 'pending' } });
      // Another subject kind, or another purpose, is another subject.
      expect(
        (await h.log.claim(claim(purpose, 'e1', { subject: { kind: 'tool', key: 'e1' } }))).claimed,
      ).toBe(true);
      expect((await h.log.claim(claim(h.purpose(), 'e1'))).claimed).toBe(true);
    });

    it('reads a claimed row back by its subject, the questions in the order they were sent', async () => {
      const purpose = h.purpose();
      const sent = claim(purpose, 'e2', { state: '{"reason":"x"}', clientId: randomUUID() });
      await h.log.claim(sent);
      const row = await h.log.bySubject(purpose, { kind: 'park', key: 'e2' });
      expect(row).toEqual({
        ...sent,
        outcome: 'pending',
        model: null,
        provider: null,
        modelEntryId: null,
        modelVersion: null,
        attempts: [],
        answers: null,
        tokensInput: 0,
        durationMs: null,
        costUsd: null,
        completedAt: null,
      });
      expect(
        row?.questions[0]?.kind === 'choice' && row.questions[0].options.map((o) => o.key),
      ).toEqual(['environment', 'unknown', 'provider']);
      expect(await h.log.bySubject(purpose, { kind: 'park', key: 'none' })).toBeNull();
    });

    it('completes a row: the answers, attempts and cost read back as written', async () => {
      const purpose = h.purpose();
      const sent = claim(purpose, 'e3');
      await h.log.claim(sent);
      await h.log.complete(sent.id, COMPLETED);
      expect(await h.log.bySubject(purpose, sent.subject)).toEqual({ ...sent, ...COMPLETED });
    });

    it('completes a failed row with no answers', async () => {
      const purpose = h.purpose();
      const sent = claim(purpose, 'e4');
      await h.log.claim(sent);
      const failed: DecisionCompletion = {
        ...COMPLETED,
        outcome: 'timeout',
        modelVersion: null,
        answers: null,
        costUsd: null,
        attempts: [
          {
            ...ATTEMPT,
            outcome: 'timeout',
            costUsd: null,
            modelVersion: null,
            detail: 'no answer in time',
          },
        ],
      };
      await h.log.complete(sent.id, failed);
      expect(await h.log.bySubject(purpose, sent.subject)).toMatchObject({
        outcome: 'timeout',
        answers: null,
        costUsd: null,
        modelVersion: null,
      });
    });

    it('keeps labels per question and source, and never replaces a person', async () => {
      const purpose = h.purpose();
      const sent = claim(purpose, 'e5');
      await h.log.claim(sent);
      expect(await h.log.label(label(sent.id, 'outcome', false))).toEqual({ written: true });
      // Another outcome replaces its own.
      expect(await h.log.label(label(sent.id, 'outcome', true))).toEqual({ written: true });
      expect(await h.log.label(label(sent.id, 'person', true))).toEqual({ written: true });
      expect(await h.log.label(label(sent.id, 'person', false))).toEqual({ written: false });
      expect(await h.log.label(label(sent.id, 'weak', true))).toEqual({ written: true });
      expect(await h.log.label(label(sent.id, 'person', 'redo:design', 'next_action'))).toEqual({
        written: true,
      });
      const [report] = await h.log.forReport(purpose, {});
      expect(sorted(report?.labels ?? [])).toEqual([
        ['next_action', 'person', 'redo:design'],
        ['resume', 'outcome', true],
        ['resume', 'person', true],
        ['resume', 'weak', true],
      ]);
    });

    it('lists the answered rows no person labelled, newest first', async () => {
      const purpose = h.purpose();
      const rows = [1, 2, 3, 4].map((n) => claim(purpose, `u${String(n)}`, { createdAt: at(n) }));
      for (const row of rows) await h.log.claim(row);
      const [one, two, three, four] = rows;
      if (!one || !two || !three || !four) throw new Error('rows');
      for (const row of [one, two, three]) await h.log.complete(row.id, COMPLETED);
      await h.log.label(label(one.id, 'person', true));
      // An outcome or weak label leaves it for a person.
      await h.log.label(label(two.id, 'outcome', true));
      // A failed row, newest of all, has no answers to label.
      const failed = claim(purpose, 'u9', { createdAt: at(9) });
      await h.log.claim(failed);
      await h.log.complete(failed.id, { ...COMPLETED, outcome: 'failed', answers: null });
      // `four` is still pending: nothing to label.
      expect((await h.log.unlabelled(purpose, { limit: 10 })).map((r) => r.id)).toEqual([
        three.id,
        two.id,
      ]);
      expect((await h.log.unlabelled(purpose, { limit: 1 })).map((r) => r.id)).toEqual([three.id]);
      // A subject kind left out (`decide:try`'s rows, 3.2).
      const tried = claim(purpose, 'u5', { subject: { kind: 'try', key: 'u5' }, createdAt: at(5) });
      await h.log.claim(tried);
      await h.log.complete(tried.id, COMPLETED);
      expect((await h.log.unlabelled(purpose, { limit: 10 })).map((r) => r.id)).toEqual([
        tried.id,
        three.id,
        two.id,
      ]);
      expect(
        (await h.log.unlabelled(purpose, { limit: 10, exceptSubjectKinds: ['try'] })).map(
          (r) => r.id,
        ),
      ).toEqual([three.id, two.id]);
    });

    it('reports every row with its labels, oldest first, from `since`', async () => {
      const purpose = h.purpose();
      const rows = [10, 11, 12].map((n) => claim(purpose, `r${String(n)}`, { createdAt: at(n) }));
      for (const row of rows.toReversed()) await h.log.claim(row);
      const [a, b, c] = rows;
      if (!a || !b || !c) throw new Error('rows');
      await h.log.label(label(b.id, 'outcome', false));
      expect((await h.log.forReport(purpose, {})).map((r) => r.row.id)).toEqual([a.id, b.id, c.id]);
      const since = await h.log.forReport(purpose, { since: at(11) });
      expect(since.map((r) => [r.row.id, r.labels.length])).toEqual([
        [b.id, 1],
        [c.id, 0],
      ]);
    });

    it('refuses a label on a decision that does not exist', async () => {
      await expect(h.log.label(label(randomUUID(), 'outcome', true))).rejects.toThrow();
    });
  });
}
