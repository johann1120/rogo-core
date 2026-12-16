// The `system_one` wire (_plans/jev/jev-pilots-implementation.md 1.1, 1.7): Decide's questions
// mapped one to one onto the request body, and the response checked against what was asked —
// with the shapes of https://docs.typesafe.ai/api's own examples, and OpenRouter's additions
// (_plans/jev/jev-openrouter-and-fallback.md 1.3): `id`, `provider` and `usage.cost`.

import { describe, expect, it } from 'vitest';

import {
  type ChoiceQuestion,
  type DecisionQuestion,
  type NoulQuestion,
  questionProblems,
  type ScoreQuestion,
  statisticOf,
  statisticValue,
  withUnknownOption,
} from '../../../../src/change-requests/core/decide/types.js';
import {
  parseWireResponse,
  toWireRequest,
} from '../../../../src/change-requests/core/decide/wire.js';

const ROUTE: ChoiceQuestion = {
  id: 'route',
  kind: 'choice',
  instructions: 'Which team should handle this ticket?',
  options: [
    { key: 'billing', criterion: 'Payments, invoices, refunds.' },
    { key: 'technical', criterion: 'Bugs, outages, errors.' },
    { key: 'sales', criterion: 'Pricing and plans.' },
  ],
};
const ANGER: ScoreQuestion = {
  id: 'anger',
  kind: 'score',
  instructions: 'How angry is the customer?',
  levels: ['Calm', 'Frustrated', 'Very angry'],
};
const URGENT: NoulQuestion = {
  id: 'urgent',
  kind: 'noul',
  instructions: 'Is this urgent?',
  criteria: { yes: 'Explicitly time-sensitive', no: 'No urgency expressed' },
};
const BARE: NoulQuestion = { id: 'bare', kind: 'noul', instructions: 'Is it a question?' };
const QUESTIONS: DecisionQuestion[] = [ROUTE, ANGER, URGENT, BARE];

// The API reference's response shapes.
function response(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    model: 'jev-1.13.0',
    answers: {
      route: {
        type: 'choice',
        choice: 'billing',
        probabilities: { billing: 0.88, technical: 0.12, sales: 0 },
        confidence: 0.81,
      },
      anger: {
        type: 'score',
        score: 1.05,
        legend: { '0': 'Calm', '1': 'Frustrated', '2': 'Very angry' },
        probabilities: { '0': 0, '1': 0.95, '2': 0.05 },
        confidence: 0.92,
      },
      urgent: { type: 'noul', noul: 0.95 },
      bare: { type: 'noul', noul: 0.1 },
      ...overrides,
    },
    usage: { input_tokens: 296, output_tokens: 20 },
  };
}

// The response with one answer left out.
function without(id: string): Record<string, unknown> {
  const body = response();
  const answers = new Map(Object.entries(body['answers'] as Record<string, unknown>));
  answers.delete(id);
  return { ...body, answers: Object.fromEntries(answers) };
}

describe('the request', () => {
  it('maps each question kind onto the wire, Choice criteria in the order given', () => {
    const body = toWireRequest('jev-1.13.0', { ticket: 'Refund me now!' }, QUESTIONS);
    expect(body).toEqual({
      model: 'jev-1.13.0',
      state: { ticket: 'Refund me now!' },
      questions: {
        route: {
          type: 'choice',
          instructions: 'Which team should handle this ticket?',
          criteria: {
            billing: 'Payments, invoices, refunds.',
            technical: 'Bugs, outages, errors.',
            sales: 'Pricing and plans.',
          },
        },
        anger: {
          type: 'score',
          instructions: 'How angry is the customer?',
          criteria: ['Calm', 'Frustrated', 'Very angry'],
        },
        urgent: {
          type: 'noul',
          instructions: 'Is this urgent?',
          criteria: { true: 'Explicitly time-sensitive', false: 'No urgency expressed' },
        },
        // A Noul's criteria are optional, and so is its no.
        bare: { type: 'noul', instructions: 'Is it a question?' },
      },
    });
    expect(Object.keys(body.questions['route']?.criteria ?? {})).toEqual([
      'billing',
      'technical',
      'sales',
    ]);
    const yesOnly = toWireRequest('m', {}, [{ ...URGENT, criteria: { yes: 'Soon' } }]);
    expect(yesOnly.questions['urgent']).toEqual({
      type: 'noul',
      instructions: 'Is this urgent?',
      criteria: { true: 'Soon' },
    });
  });
});

describe('the response', () => {
  it('reads every answer: Choice probabilities and confidence, Score per level and legend, Noul P(yes)', () => {
    expect(parseWireResponse(QUESTIONS, response())).toEqual({
      ok: true,
      model: 'jev-1.13.0',
      answers: {
        route: {
          kind: 'choice',
          choice: 'billing',
          probabilities: { billing: 0.88, technical: 0.12, sales: 0 },
          confidence: 0.81,
        },
        anger: {
          kind: 'score',
          score: 1.05,
          probabilities: [0, 0.95, 0.05],
          legend: ['Calm', 'Frustrated', 'Very angry'],
          confidence: 0.92,
        },
        urgent: { kind: 'noul', pYes: 0.95 },
        bare: { kind: 'noul', pYes: 0.1 },
      },
      inputTokens: 296,
      outputTokens: 20,
      cost: null,
    });
  });

  it("reads OpenRouter's answer: `usage.cost` as the cost, `id` and `provider` dropped", () => {
    const body = {
      ...response(),
      id: 'gen-dec-1789738314-X5e5eKGQdvR9rblyX250',
      model: 'typesafe/jev-1.13-20260917',
      provider: 'TypeSafe',
      usage: { input_tokens: 275, output_tokens: 20, cost: 0.000_03 },
    };
    expect(parseWireResponse(QUESTIONS, body)).toEqual({
      ok: true,
      model: 'typesafe/jev-1.13-20260917',
      answers: expect.any(Object) as unknown,
      inputTokens: 275,
      outputTokens: 20,
      cost: 0.000_03,
    });
    // A free model bills 0: read as free, never as unpriced.
    expect(
      parseWireResponse(QUESTIONS, { ...body, usage: { ...body.usage, cost: 0 } }),
    ).toMatchObject({ ok: true, cost: 0 });
  });

  const refusals: [string, unknown, RegExp][] = [
    ['not an object', 'Internal Server Error', /^malformed response/],
    ['no model', { ...response(), model: '' }, /^malformed response: model/],
    [
      'a question not asked',
      response({ extra: { type: 'noul', noul: 0.5 } }),
      /other than those asked/,
    ],
    ['a question left out', without('bare'), /other than those asked/],
    [
      'the wrong type',
      response({ urgent: { type: 'choice', choice: 'x', probabilities: { x: 1 }, confidence: 1 } }),
      /is a choice, the question a noul/,
    ],
    [
      'an option not offered',
      response({
        route: {
          type: 'choice',
          choice: 'legal',
          probabilities: { billing: 0.5, technical: 0.5, sales: 0 },
          confidence: 0,
        },
      }),
      /chose "legal", which was not offered/,
    ],
    [
      'probabilities over other options',
      response({
        route: {
          type: 'choice',
          choice: 'billing',
          probabilities: { billing: 1, legal: 0, sales: 0 },
          confidence: 1,
        },
      }),
      /names options other than those asked/,
    ],
    [
      'probabilities that do not sum to 1',
      response({
        route: {
          type: 'choice',
          choice: 'billing',
          probabilities: { billing: 0.5, technical: 0.1, sales: 0.1 },
          confidence: 0,
        },
      }),
      /do not sum to 1/,
    ],
    [
      'a level not asked',
      response({
        anger: {
          type: 'score',
          score: 1,
          legend: {},
          probabilities: { '0': 0.5, '1': 0.5, '3': 0 },
          confidence: 0,
        },
      }),
      /names levels other than those asked/,
    ],
    [
      'a probability over 1',
      response({ urgent: { type: 'noul', noul: 1.5 } }),
      /^malformed response/,
    ],
    [
      'a negative probability',
      response({ urgent: { type: 'noul', noul: -0.1 } }),
      /^malformed response/,
    ],
    [
      'a probability that is not a number',
      response({ urgent: { type: 'noul', noul: '0.9' } }),
      /^malformed response/,
    ],
    [
      'a negative cost',
      { ...response(), usage: { input_tokens: 1, output_tokens: 1, cost: -0.1 } },
      /^malformed response: usage.cost/,
    ],
    [
      'a cost that is not a number',
      { ...response(), usage: { input_tokens: 1, output_tokens: 1, cost: '0.1' } },
      /^malformed response: usage.cost/,
    ],
  ];
  for (const [what, body, error] of refusals) {
    it(`refuses ${what}`, () => {
      const parsed = parseWireResponse(QUESTIONS, body);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.error).toMatch(error);
    });
  }

  it('reads a missing usage as no tokens and no cost', () => {
    const body = new Map(Object.entries(response()));
    body.delete('usage');
    expect(parseWireResponse(QUESTIONS, Object.fromEntries(body))).toMatchObject({
      ok: true,
      inputTokens: 0,
      outputTokens: 0,
      cost: null,
    });
  });
});

describe('questions', () => {
  it('adds `unknown` last to a Choice that leaves it out, and only then', () => {
    expect(withUnknownOption(ROUTE).options.map((o) => o.key)).toEqual([
      'billing',
      'technical',
      'sales',
      'unknown',
    ]);
    const own = withUnknownOption(ROUTE);
    expect(withUnknownOption(own)).toBe(own);
  });

  it('says what is wrong with a set of questions', () => {
    expect(questionProblems(QUESTIONS)).toEqual([]);
    expect(questionProblems([])).toEqual(['no questions']);
    expect(
      questionProblems([
        { ...URGENT, instructions: ' ' },
        { ...URGENT },
        { ...ANGER, levels: ['one'] },
        { ...ANGER, id: 'eleven', levels: Array.from({ length: 11 }, (_, i) => String(i)) },
        {
          ...ROUTE,
          options: [
            ROUTE.options[0] ?? { key: 'a', criterion: 'a' },
            { key: 'billing', criterion: 'again' },
          ],
        },
        {
          ...ROUTE,
          id: 'indexed',
          options: [
            { key: '2', criterion: 'two' },
            { key: 'x', criterion: 'x' },
          ],
        },
        {
          ...ROUTE,
          id: 'wide',
          options: Array.from({ length: 256 }, (_, i) => ({
            key: `o${String(i)}`,
            criterion: 'c',
          })),
        },
      ]),
    ).toEqual([
      'question "urgent" has no instructions',
      'question id "urgent" is used twice',
      'question "anger" has 1 levels, not 2–10',
      'question "eleven" has 11 levels, not 2–10',
      'question "route" repeats an option key',
      'question "indexed" has the integer-like option key "2"',
      'question "wide" has 256 options, over 255',
    ]);
  });

  it('names the statistic each question is read by, and its value on an answer', () => {
    expect(QUESTIONS.map((q) => statisticOf(q))).toEqual(['top_p', 'top_p', 'p_yes', 'p_yes']);
    const parsed = parseWireResponse(QUESTIONS, response());
    if (!parsed.ok) throw new Error(parsed.error);
    expect(
      QUESTIONS.map((q) =>
        statisticValue(parsed.answers[q.id] ?? { kind: 'abstained', reason: 'failed' }),
      ),
    ).toEqual([0.88, 0.95, 0.95, 0.1]);
    // An abstention has no statistic: it can never fall into a band.
    expect(statisticValue({ kind: 'abstained', reason: 'timeout' })).toBeUndefined();
  });
});
