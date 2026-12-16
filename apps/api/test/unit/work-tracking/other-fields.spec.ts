// A field its kind does not take, kept (_plans/work-item-kind-fields.md, 1.2/1.3): `withOtherFields`
// moves every named field outside `kindFields(kind)` — another kind's or no kind's — out of the args
// and into the description under "## Other fields", one `<field>: <value>` line each. The kind and
// the routing args are not fields; nothing to fold leaves the args as they were; over the
// description's limit it refuses on `description`, never cuts.

import { describe, expect, it } from 'vitest';

import {
  DESCRIPTION_MAX,
  OTHER_FIELDS_HEADING,
  OtherFieldsTooLongError,
  withOtherFields,
} from '../../../src/work-tracking/core/domain/other-fields.js';
import { WorkItemProblemsError } from '../../../src/work-tracking/core/work-items/errors.js';

const kept = (description: string, lines: string[]): string =>
  `${description}\n\n${OTHER_FIELDS_HEADING}\n\n${lines.join('\n')}`;

// A Request whose two other fields take its description over the limit.
const overTheLimit = () =>
  withOtherFields('request', {
    title: 'T',
    description: 'x'.repeat(DESCRIPTION_MAX - 10),
    reporter: 'ada',
    foundIn: 'CR-1',
  });

describe('withOtherFields', () => {
  it('leaves a call with only its kind’s fields as it is — the same object', () => {
    const args = {
      kind: 'bug',
      title: 'The list is empty',
      description: 'It shows nothing.',
      acceptanceCriteria: 'It lists',
      expected: 'The list loads.',
      severity: 'high',
      steps: '1. Open it.',
      environment: 'Safari',
      evidence: 'A screenshot',
      changeRequestId: 'cr-1',
      projectIds: ['p-1'],
      customerId: 'c-1',
    };
    expect(withOtherFields('bug', args)).toBe(args);
  });

  it.each([
    { kind: 'bug', field: 'foundIn', value: 'CR-7' },
    { kind: 'request', field: 'severity', value: 'high' },
    { kind: 'tech_debt', field: 'expected', value: 'It builds in a minute.' },
    { kind: 'request', field: 'reporter', value: 'ada@example.com' },
    { kind: 'epic', field: 'proposed_fix', value: 'Rename it' },
  ] as const)('a $kind’s $field moves under "Other fields"', ({ kind, field, value }) => {
    const folded = withOtherFields(kind, {
      kind,
      title: 'T',
      description: 'What it is.',
      [field]: value,
    });
    expect(folded).toEqual({
      kind,
      title: 'T',
      description: kept('What it is.', [`${field}: ${value}`]),
    });
    expect(folded).not.toHaveProperty(field);
  });

  it('keeps the routing args and the kind out of the fold', () => {
    const folded = withOtherFields('request', {
      kind: 'request',
      title: 'T',
      description: 'D',
      changeRequestId: 'cr-1',
      projectIds: ['p-1'],
      customerId: 'c-1',
      reporter: 'ada',
    });
    expect(folded).toEqual({
      kind: 'request',
      title: 'T',
      description: kept('D', ['reporter: ada']),
      changeRequestId: 'cr-1',
      projectIds: ['p-1'],
      customerId: 'c-1',
    });
  });

  it('one line per field in the order named; a value that is not a string as JSON', () => {
    const folded = withOtherFields('bug', {
      kind: 'bug',
      title: 'T',
      description: 'D',
      expected: 'E',
      foundIn: 'CR-1',
      attempts: 3,
      urgent: true,
      tags: ['a', 'b'],
      meta: { by: 'ops' },
    });
    expect(folded.description).toBe(
      kept('D', [
        'foundIn: CR-1',
        'attempts: 3',
        'urgent: true',
        'tags: ["a","b"]',
        'meta: {"by":"ops"}',
      ]),
    );
    expect(folded).toEqual({
      kind: 'bug',
      title: 'T',
      description: folded.description,
      expected: 'E',
    });
  });

  it('folds no field left unset: a null or undefined one stays where it is', () => {
    const args = {
      kind: 'request',
      title: 'T',
      description: 'D',
      foundIn: null,
      severity: undefined,
    };
    expect(withOtherFields('request', args)).toBe(args);
  });

  it('appends after the description’s trailing whitespace', () => {
    const folded = withOtherFields('request', {
      title: 'T',
      description: 'D\n\n  ',
      reporter: 'ada',
    });
    expect(folded.description).toBe(kept('D', ['reporter: ada']));
  });

  it('leaves the call as it is when there is no description to keep them in', () => {
    const none = { kind: 'request', title: 'T', reporter: 'ada' };
    expect(withOtherFields('request', none)).toBe(none);
    const blank = { kind: 'request', title: 'T', description: '  ', reporter: 'ada' };
    expect(withOtherFields('request', blank)).toBe(blank);
  });

  it('takes a description right at its limit', () => {
    const suffix = `\n\n${OTHER_FIELDS_HEADING}\n\nreporter: ada`;
    const description = 'x'.repeat(DESCRIPTION_MAX - suffix.length);
    const folded = withOtherFields('request', { title: 'T', description, reporter: 'ada' });
    expect(folded.description).toHaveLength(DESCRIPTION_MAX);
  });

  it('refuses a description its other fields take over the limit, on `description`, naming them', () => {
    expect(overTheLimit).toThrow(OtherFieldsTooLongError);
    try {
      overTheLimit();
    } catch (error) {
      expect(error).toBeInstanceOf(WorkItemProblemsError);
      const problems = (error as WorkItemProblemsError).problems;
      expect(problems).toEqual([
        { field: 'description', message: expect.stringContaining('reporter, foundIn') },
      ]);
    }
  });
});
