// The ask rules (_plans/mvp-rework/05-asking-the-person.md, "The judges"): rules first, no model —
// a whole call refused naming every problem at once, and nothing the person answered in this step
// asked again.

import type { PersonAskItem } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  blank,
  isGrounded,
  normalise,
  recommendationProblem,
} from '../../../src/change-requests/core/human-loop/asks/ask-rules.js';
import { askProblems, itemText } from '../../../src/change-requests/core/human-loop/asks/rules.js';

function question(over: Partial<Extract<PersonAskItem, { kind: 'question' }>> = {}): PersonAskItem {
  return {
    kind: 'question',
    id: 'q1',
    question: 'Which retry policy should the write path use?',
    why: 'The brief names none, and the two choices change the failure mode.',
    affects: ['design.retries'],
    context: 'The brief says "add a retry" with no policy.',
    options: [
      { id: 'a', label: 'Exponential', detail: 'Back off', recommended: true, reason: 'Safer' },
      { id: 'b', label: 'Fixed', detail: 'Every second' },
    ],
    ...over,
  };
}

function task(over: Partial<Extract<PersonAskItem, { kind: 'task' }>> = {}): PersonAskItem {
  return {
    kind: 'task',
    id: 't1',
    task: 'Rotate the staging API key',
    purpose: 'The integration test needs a live key.',
    steps: ['op item get staging-key', 'export STAGING_KEY=…'],
    expect: 'Say done once it is exported.',
    ...over,
  };
}

describe('the shared helpers', () => {
  it('normalise ignores case, spacing and punctuation; blank sees only whitespace', () => {
    expect(normalise('  Which Retry-Policy?? ')).toBe('which retry policy');
    expect(blank('  ')).toBe(true);
    expect(blank(['x'].at(1))).toBe(true);
    expect(blank('x')).toBe(false);
  });

  it('exactly one recommended option, with its reason; grounded by a location or a context', () => {
    expect(recommendationProblem([{ recommended: true, reason: 'r' }, {}])).toBeNull();
    expect(recommendationProblem([{}, {}])).toMatch(/exactly one option recommended \(it has 0\)/);
    expect(recommendationProblem([{ recommended: true }, { recommended: true }])).toMatch(
      /it has 2/,
    );
    expect(recommendationProblem([{ recommended: true, reason: ' ' }])).toMatch(/its reason/);
    expect(isGrounded({ location: 'a.ts:1' })).toBe(true);
    expect(isGrounded({ context: 'c' })).toBe(true);
    expect(isGrounded({})).toBe(false);
  });
});

describe('askProblems', () => {
  it('lets an honest question and a well-formed task through', () => {
    expect(askProblems([question(), task()], [])).toBeNull();
  });

  it('refuses each rule, every problem of every item named at once', () => {
    const refused = askProblems(
      [
        question({
          why: ' ',
          affects: [' '],
          context: undefined,
          options: [
            { id: 'a', label: 'A', detail: '' },
            { id: 'b', label: 'B', detail: '' },
          ],
        }),
        task({ purpose: '', steps: [' '], expect: '' }),
      ],
      [],
    );
    expect(refused).not.toBeNull();
    const text = refused ?? '';
    expect(text).toMatch(/^Nothing was asked\./);
    expect(text).toContain('Item 1');
    expect(text).toContain('say why it matters (why)');
    expect(text).toContain('name what the answer changes (affects)');
    expect(text).toContain('mark exactly one option recommended (it has 0)');
    expect(text).toContain('a location (path:line) or a context');
    expect(text).toContain('Item 2');
    expect(text).toContain('say what it is for (purpose)');
    expect(text).toContain('give the exact steps or commands (steps)');
    expect(text).toContain('say what the person should tell back (expect)');
    expect(text).toMatch(/call ask_person again\.$/);
  });

  it('refuses what the person answered already in this step, and the same item twice', () => {
    const answered = askProblems(
      [question()],
      [{ text: 'which retry policy should the WRITE path use' }],
    );
    expect(answered).toContain('the person answered it already in this change request');
    const twice = askProblems([question(), question({ id: 'q2' })], []);
    expect(twice).toContain('it is in this call twice');
    const sameId = askProblems([question(), task({ id: 'q1' })], []);
    expect(sameId).toContain('its id q1 is used twice');
  });

  it('knows an item by its question or its task', () => {
    expect(itemText(question())).toBe('Which retry policy should the write path use?');
    expect(itemText(task())).toBe('Rotate the staging API key');
  });
});
