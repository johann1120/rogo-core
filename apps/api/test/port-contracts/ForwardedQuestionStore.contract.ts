import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IForwardedQuestionStore } from '../../src/work-tracking/core/work-items/ports/ForwardedQuestionStore.port.js';

interface Fixture {
  store: IForwardedQuestionStore;
  customerId: string;
  workItems: [string, string];
  teardown?: () => Promise<void>;
}

const CHOICES = [
  { id: 'a', label: 'Monthly', detail: 'One invoice a month' },
  { id: 'b', label: 'Weekly', detail: '' },
];

export function describeForwardedQuestionStore(
  name: string,
  setup: () => Fixture | Promise<Fixture>,
) {
  describe(`IForwardedQuestionStore — ${name}`, () => {
    let f: Fixture;
    beforeAll(async () => {
      f = await setup();
    });
    afterAll(async () => {
      await f.teardown?.();
    });
    const question = (text: string, workItemId = f.workItems[0], choices = CHOICES) => ({
      workItemId,
      customerId: f.customerId,
      text,
      why: '  It decides the export.  ',
      choices,
      forwardedBy: 'ops@example.com',
    });

    it('keeps a work item’s questions oldest first, trimmed, per work item and customer', async () => {
      const [mine, theirs] = f.workItems;
      const first = await f.store.add(question('  How often?  '));
      const second = await f.store.add({ ...question('In your words?'), choices: [], why: null });
      const elsewhere = await f.store.add(question('Elsewhere?', theirs));
      expect(first).toMatchObject({
        workItemId: mine,
        customerId: f.customerId,
        text: 'How often?',
        why: 'It decides the export.',
        choices: CHOICES,
        forwardedBy: 'ops@example.com',
        answer: null,
        answeredBy: null,
        answeredAt: null,
      });
      expect(first.forwardedAt).toBeInstanceOf(Date);
      expect(second).toMatchObject({ why: null, choices: [] });
      expect(await f.store.ofWorkItem(f.customerId, mine)).toEqual([first, second]);
      expect(await f.store.ofWorkItem(f.customerId, theirs)).toEqual([elsewhere]);
      expect(await f.store.ofWorkItem(randomUUID(), mine)).toEqual([]);
      expect(await f.store.openOf(f.customerId, [mine, theirs])).toEqual(
        expect.arrayContaining([first, second, elsewhere]),
      );
      expect(await f.store.openOf(f.customerId, [])).toEqual([]);
      expect(await f.store.openOf(randomUUID(), [mine])).toEqual([]);
    });

    it('keeps the first answer: a second or late one changes nothing', async () => {
      const [, theirs] = f.workItems;
      const asked = await f.store.add(question('Which one?', theirs));
      const first = await f.store.answer(f.customerId, asked.id, { choiceId: 'a' }, 'site:ada');
      expect(first.changed).toBe(true);
      expect(first.question).toMatchObject({ answer: { choiceId: 'a' }, answeredBy: 'site:ada' });
      expect(first.question.answeredAt).toBeInstanceOf(Date);
      const second = await f.store.answer(f.customerId, asked.id, { text: 'Other' }, 'site:bob');
      expect(second).toEqual({ question: first.question, changed: false });
      const open = await f.store.openOf(f.customerId, [theirs]);
      expect(open.map((row) => row.id)).not.toContain(asked.id);
      const all = await f.store.ofWorkItem(f.customerId, theirs);
      expect(all.find((row) => row.id === asked.id)).toEqual(first.question);
    });

    it('gives one of two answers at once the question', async () => {
      const asked = await f.store.add(question('At once?'));
      const both = await Promise.all([
        f.store.answer(f.customerId, asked.id, { choiceId: 'a' }, 'site:ada'),
        f.store.answer(f.customerId, asked.id, { choiceId: 'b' }, 'site:bob'),
      ]);
      expect(both.filter((answered) => answered.changed)).toHaveLength(1);
      const rows = await f.store.ofWorkItem(f.customerId, f.workItems[0]);
      const held = rows.find((row) => row.id === asked.id);
      const winner = both.find((answered) => answered.changed);
      expect(held?.answer).toEqual(winner?.question.answer);
    });

    it('takes an answer in the person’s words, trimmed', async () => {
      const asked = await f.store.add(question('Say it?'));
      const answered = await f.store.answer(f.customerId, asked.id, { text: '  Both  ' }, 'ada');
      expect(answered.question.answer).toEqual({ text: 'Both' });
    });

    it('refuses an invalid question, an unknown or foreign work item, and an invalid answer', async () => {
      for (const text of ['', '   ', 'x'.repeat(1001)])
        await expect(f.store.add(question(text))).rejects.toMatchObject({
          code: 'INVALID_QUESTION',
        });
      const [one] = CHOICES;
      if (!one) throw new Error('no choice');
      for (const choices of [[one], [one, one], [one, { id: 'c', label: ' ', detail: '' }]])
        await expect(
          f.store.add(question('Choices?', f.workItems[0], choices)),
        ).rejects.toMatchObject({ code: 'INVALID_QUESTION' });
      await expect(f.store.add(question('Nowhere?', randomUUID()))).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(
        f.store.add({ ...question('Foreign?'), customerId: randomUUID() }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      const asked = await f.store.add(question('Valid?'));
      await expect(
        f.store.answer(f.customerId, asked.id, { choiceId: 'z' }, 'ada'),
      ).rejects.toMatchObject({ code: 'INVALID_ANSWER' });
      await expect(
        f.store.answer(f.customerId, asked.id, { text: '  ' }, 'ada'),
      ).rejects.toMatchObject({ code: 'INVALID_ANSWER' });
      await expect(
        f.store.answer(randomUUID(), asked.id, { choiceId: 'a' }, 'ada'),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        f.store.answer(f.customerId, randomUUID(), { choiceId: 'a' }, 'ada'),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      const rows = await f.store.ofWorkItem(f.customerId, f.workItems[0]);
      const held = rows.find((row) => row.id === asked.id);
      expect(held?.answer).toBeNull();
    });
  });
}
