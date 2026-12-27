// The ask judge's prompt and the reading of its answer (_plans/mvp-rework/05-asking-the-person.md,
// "The judges"): every item in the prompt, the answer parsed, an answer out of shape said why.

import type { PersonAskItem } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  type AskJudgeAnswer,
  askJudgeAnswerSchema,
  askJudgePromptOf,
  askVerdictsOf,
} from '../../../src/change-requests/core/human-loop/asks/judge-prompt.js';
import { type ReplyRead, readJsonReply } from '../../../src/shared/core/domain/model-reply.js';

// The answer read as the adapter reads it (run-logging 2.1): `readJsonReply` on the schema.
function askJudgeAnswerOf(text: string): ReplyRead<AskJudgeAnswer> {
  return readJsonReply(text, askJudgeAnswerSchema, { mode: 'first_object' });
}

it('shows the judge deferred checks without excluding genuine decisions', () => {
  const prompt = askJudgePromptOf({
    activityType: 'detailed_design_review_l3',
    items: ITEMS,
    openQuestions: [
      {
        requirementId: 'D5',
        blocking: false,
        question: 'Confirm downstream behavior before release',
      },
    ],
  });
  expect(prompt).toContain('"blocking":false');
  expect(prompt).toContain('Confirm downstream behavior before release');
  expect(prompt).toContain('Ask when a material choice is needed now');
});

function answerOf(read: ReplyRead<AskJudgeAnswer>): AskJudgeAnswer {
  return read.ok ? read.value : { verdicts: [] };
}

const ITEMS: PersonAskItem[] = [
  {
    kind: 'question',
    id: 'q1',
    question: 'Which retry policy?',
    why: 'None given.',
    affects: ['design.retries'],
    location: 'src/write.ts:40',
    options: [
      { id: 'a', label: 'Exponential', detail: 'Back off', recommended: true, reason: 'Safer' },
      { id: 'b', label: 'Fixed', detail: 'Every second' },
    ],
  },
  {
    kind: 'task',
    id: 't1',
    task: 'Rotate the staging key',
    purpose: 'The test needs it.',
    steps: ['op item get staging-key'],
    expect: 'Say done.',
  },
];

describe('askJudgePromptOf', () => {
  it('holds the step and every item, each quoted between its markers', () => {
    const prompt = askJudgePromptOf({ activityType: 'solution_architect', items: ITEMS });
    expect(prompt).toContain('The step that asks: solution_architect');
    expect(prompt).toContain('## Item 1 of 2 (question)');
    expect(prompt).toContain('question: Which retry policy?');
    expect(prompt).toContain('- Exponential (recommended): Back off — because Safer');
    expect(prompt).toContain('where: src/write.ts:40');
    expect(prompt).toContain('## Item 2 of 2 (task)');
    expect(prompt).toContain('1. op item get staging-key');
    expect(prompt.match(/<<<ITEM/g)).toHaveLength(2);
    expect(prompt).toContain('`decide`');
  });

  it('never lets a missing Playwright browser through as a person’s task (browser provisioner 3.2)', () => {
    const prompt = askJudgePromptOf({ activityType: 'developer', items: ITEMS });
    expect(prompt).toMatch(/missing Playwright browser .* is never a person’s task/);
    expect(prompt).toMatch(/asking a person to install one is `decide`/);
  });
});

describe('askJudgeAnswerOf / askVerdictsOf', () => {
  it('reads the JSON object, bare or fenced, one verdict per item asked', () => {
    const text = [
      'Here it is:',
      '```json',
      JSON.stringify({
        verdicts: [
          { itemId: 'q1', reason: 'A real choice.', verdict: 'ask' },
          { itemId: 't1', reason: 'It can read the key itself.', verdict: 'decide' },
          { itemId: 'zz', reason: 'not asked', verdict: 'ask' },
          { itemId: 'q1', reason: 'second', verdict: 'decide' },
        ],
      }),
      '```',
    ].join('\n');
    const answer = askJudgeAnswerOf(text);
    expect(answer.ok).toBe(true);
    expect(askVerdictsOf(ITEMS, answerOf(answer))).toEqual([
      { itemId: 'q1', verdict: 'ask', reason: 'A real choice.' },
      { itemId: 't1', verdict: 'decide', reason: 'It can read the key itself.' },
    ]);
  });

  it('an item the model left out is not there; a long reason is clipped', () => {
    const answer = askJudgeAnswerOf(
      JSON.stringify({ verdicts: [{ itemId: 't1', reason: 'x'.repeat(400), verdict: 'unclear' }] }),
    );
    const verdicts = askVerdictsOf(ITEMS, answerOf(answer));
    expect(verdicts.map((v) => v.itemId)).toEqual(['t1']);
    expect(verdicts[0]?.reason.length).toBe(300);
  });

  it('says why for no JSON, broken JSON, or a shape it did not ask for — with the reply', () => {
    expect(askJudgeAnswerOf('I think both are fine.')).toMatchObject({
      ok: false,
      kind: 'no_json',
      excerpt: 'I think both are fine.',
    });
    expect(askJudgeAnswerOf('{ "verdicts": [ }')).toMatchObject({ ok: false, kind: 'not_json' });
    const wrong = askJudgeAnswerOf(
      JSON.stringify({ verdicts: [{ itemId: 'q1', reason: 'r', verdict: 'yes' }] }),
    );
    expect(wrong).toMatchObject({ ok: false, kind: 'schema' });
    expect(wrong.ok ? '' : wrong.detail).toContain('verdicts.0.verdict');
    expect(askJudgeAnswerOf(JSON.stringify({ calls: [] }))).toMatchObject({
      ok: false,
      kind: 'schema',
    });
    expect(askJudgeAnswerOf('')).toMatchObject({ ok: false, kind: 'empty' });
  });
});
