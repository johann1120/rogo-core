import { expect, it } from 'vitest';
import {
  describeAttempt,
  inventory,
  type Source,
  selectAttempt,
  unique,
} from '../../../../src/run-insights/core/activity-replay/manifest.js';
import type { Attempt } from '../../../../src/run-insights/core/domain/replay-attempt.js';

it('refuses ambiguous sources and resolves retries by both keys', () => {
  const rows = [
    { id: 'a', attempt: 1 },
    { id: 'a', attempt: 2 },
  ];
  expect(() => unique(rows, 'CR')).toThrow('found 2');
  expect(selectAttempt(rows, 'a', 2)).toBe(rows[1]);
  expect(() => selectAttempt(rows, 'a', 3)).toThrow('found 0');
});
it('separates the reviewed tree from the same head and the future verdict', () => {
  const id = 'e4b893c3-cb8f-4142-b5fa-e0bfed843bd6';
  const first = {
    id,
    head: 'a'.repeat(40),
    output: { delivered: { deliveredTree: 'b'.repeat(40) } },
  } as unknown as Attempt;
  const next = {
    ...first,
    id: 'review',
    input: { reviewed: { recordId: id } },
    output: { decision: 'pass' },
  };
  const source = { attempts: [first, next] } as Source;
  expect(describeAttempt(source, first, []).tree).toBeUndefined();
  const review = describeAttempt(source, next, []);
  expect(review.tree).toBe('b'.repeat(40));
  expect(review.inputs.history.state).toBe('missing');
  expect(describeAttempt(source, { ...next, output: {} }, []).inputs).toEqual(review.inputs);
  expect(inventory('aa', 'prompt').digest).not.toBe(inventory('ab', 'prompt').digest);
});
