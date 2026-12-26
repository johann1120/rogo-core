import { expect, it } from 'vitest';
import {
  evaluateTrial,
  executorReport,
  observedRequestModel,
} from '../../../../src/run-insights/core/activity-replay/result.js';

const assignment = { model: 'fixture', effort: 'medium', harness: 'claude_code' };
const drive = { ...assignment, answered: 'fixture', usage: { totalTokens: 33 } };
const sample = executorReport.parse({
  status: 'success',
  requests: [{}],
  responses: [{}],
  documents: [],
  drives: [drive],
  cost: null,
  tokens: null,
});
it('requires one matching response and preserves missing prices', () => {
  expect(evaluateTrial(sample, assignment)).toEqual({
    verified: true,
    status: 'completed',
    tokens: 33,
    cost: null,
  });
  for (const patch of [
    { drives: [] },
    { drives: [drive, drive] },
    { responses: [] },
    { actual: 'fallback' },
    { harness: 'other' },
    { drives: [{ ...drive, effort: 'low' }] },
    { drives: [{ ...drive, answered: 'other' }] },
  ]) {
    expect(evaluateTrial({ ...sample, ...patch }, assignment).verified).toBe(false);
  }
});
it('keeps a failed activity failed and charges only observed usage', () => {
  expect(
    evaluateTrial({ ...sample, status: 'failed', cost: 0, tokens: 7 }, assignment),
  ).toMatchObject({ status: 'failed', cost: 0, tokens: 7 });
});

it('requires a consistent answering model across the entire Codex rollout', () => {
  const first = { model: 'actual' };
  expect(observedRequestModel([first, first])).toBe('actual');
  expect(observedRequestModel([{ ...first, answeredModel: 'different' }])).toBe('different');
  expect(observedRequestModel([])).toBeUndefined();
  expect(observedRequestModel([first, { model: null }])).toBeUndefined();
  expect(observedRequestModel([first, { model: 'fallback' }])).toBeUndefined();
});
