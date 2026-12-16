// Work items, chunk 1 (_plans/initiatives-and-epics/detailed-design-stage1.md):
// the kinds table, the input schema's required text, and `validateWorkItem`'s
// rules that span fields.

import { randomUUID } from 'node:crypto';

import { type WorkItemKind, workItemInputSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  displayNumber,
  KIND_RULES,
  kindRules,
  parseWorkItemNumber,
} from '../../../src/work-tracking/core/work-items/kinds.js';
import {
  readRuleInput,
  validateStatus,
  validateWorkItem,
} from '../../../src/work-tracking/core/work-items/validation.js';

const project = randomUUID();
const repo = randomUUID();

function fields(problems: { field: string }[]): string[] {
  return problems.map((p) => p.field);
}

describe('kinds', () => {
  it('has a row for every kind, each with its own prefix', () => {
    const prefixes = Object.values(KIND_RULES).map((r) => r.prefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    expect(Object.keys(KIND_RULES).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'bug',
      'epic',
      'initiative',
      'request',
      'tech_debt',
    ]);
  });

  it('displays a number with its kind prefix', () => {
    expect(displayNumber('initiative', 1)).toBe('I-1');
    expect(displayNumber('epic', 2)).toBe('E-2');
    expect(displayNumber('request', 3)).toBe('RQ-3');
    expect(displayNumber('bug', 4)).toBe('B-4');
    expect(displayNumber('tech_debt', 5)).toBe('TD-5');
  });

  it.each([
    ['B-17', 17],
    ['b-17', 17],
    ['RQ-3', 3],
    ['#17', 17],
    ['17', 17],
    [' 17 ', 17],
  ])('reads %s as number %d', (text, number) => {
    expect(parseWorkItemNumber(text)).toBe(number);
  });

  it.each([
    '',
    'login',
    'X-17',
    'B-',
    '#',
    '0',
    '-3',
    'B-1a',
    '1234567890',
  ])('reads %j as no number', (text) => {
    expect(parseWorkItemNumber(text)).toBeNull();
  });
});

const base = {
  clientId: randomUUID(),
  customerId: randomUUID(),
  title: 'Login fails',
  description: 'It 500s',
  projectIds: [project],
};

// Every message the schema gives a kind with no description.
function blankDescriptionMessages(kind: WorkItemKind): string[] {
  return (
    workItemInputSchema
      .safeParse({ ...base, kind, description: '' })
      .error?.issues.map((i) => i.message) ?? []
  );
}

describe('workItemInputSchema', () => {
  it('defaults status to To Do and a Bug to Medium', () => {
    const parsed = workItemInputSchema.parse({ ...base, kind: 'bug', expected: 'It logs in' });
    expect(parsed.status).toBe('todo');
    expect(parsed.kind === 'bug' && parsed.severity).toBe('medium');
  });

  it('says what to do for each missing required text', () => {
    const result = workItemInputSchema.safeParse({
      ...base,
      kind: 'bug',
      title: '  ',
      description: '',
      expected: ' ',
    });
    expect(result.success).toBe(false);
    const messages = result.error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    expect(messages).toEqual(
      expect.arrayContaining([
        'title: Give it a title.',
        'description: Say what happened.',
        'expected: Say what should happen.',
      ]),
    );
  });

  it("requires Tech debt's cost and labels each kind's description", () => {
    const messages = blankDescriptionMessages;
    expect(messages('initiative')).toContain('Say what is true when it is done.');
    expect(messages('epic')).toContain('Say what it delivers.');
    expect(messages('request')).toContain("Say what's needed.");
    expect(messages('tech_debt')).toEqual(
      expect.arrayContaining(['Say what it is.', 'Say what carrying it costs.']),
    );
  });

  it('turns blank optional text into null', () => {
    const parsed = workItemInputSchema.parse({
      ...base,
      kind: 'request',
      why: '   ',
      reporter: '',
    });
    expect(parsed.kind === 'request' && parsed.why).toBeNull();
    expect(parsed.reporter).toBeNull();
  });

  it('refuses a functional area id that is not kebab-case', () => {
    const result = workItemInputSchema.safeParse({
      ...base,
      kind: 'request',
      functionalAreas: [{ repositoryId: repo, functionalAreaId: 'Not Kebab' }],
    });
    expect(result.success).toBe(false);
  });
});

describe('validateWorkItem', () => {
  it('passes a well-formed work item of every kind', () => {
    expect(validateWorkItem({}, kindRules('initiative'))).toEqual([]);
    expect(validateWorkItem({ projectIds: [project, randomUUID()] }, kindRules('epic'))).toEqual(
      [],
    );
    for (const kind of ['request', 'bug', 'tech_debt'] as const) {
      expect(
        validateWorkItem(
          {
            projectIds: [project],
            functionalAreas: [{ repositoryId: repo, functionalAreaId: 'login' }],
            acceptanceCriteria: 'It logs in',
          },
          kindRules(kind),
        ),
      ).toEqual([]);
    }
  });

  it('gives only an Epic an Initiative', () => {
    expect(
      validateWorkItem({ projectIds: [project], initiativeId: randomUUID() }, kindRules('epic')),
    ).toEqual([]);
    for (const kind of ['initiative', 'request', 'bug', 'tech_debt'] as const) {
      expect(
        fields(
          validateWorkItem({ projectIds: [project], initiativeId: randomUUID() }, kindRules(kind)),
        ),
      ).toContain('initiativeId');
    }
  });

  it('refuses "Done when", projects and functional areas on an Initiative', () => {
    const problems = validateWorkItem(
      {
        acceptanceCriteria: 'Everyone is happy',
        projectIds: [project],
        functionalAreas: [{ repositoryId: repo, functionalAreaId: 'login' }],
      },
      kindRules('initiative'),
    );
    expect(fields(problems)).toEqual(['acceptanceCriteria', 'projectIds', 'functionalAreas']);
    expect(problems[0]?.message).toBe(
      'An Initiative has no "Done when": its success measure is its test.',
    );
  });

  it('takes a proposed approach on a Request, a Bug or Tech debt only, as the kinds table says', () => {
    for (const kind of ['request', 'bug', 'tech_debt'] as const) {
      expect(kindRules(kind).hasGuidance).toBe(true);
      expect(
        validateWorkItem({ projectIds: [project], guidance: '1. Do this' }, kindRules(kind)),
      ).toEqual([]);
    }
    expect(
      validateWorkItem({ projectIds: [project], guidance: '1. Do this' }, kindRules('epic')),
    ).toEqual([
      {
        field: 'guidance',
        message:
          'An Epic takes no proposed approach: the work items its change requests come from carry it.',
      },
    ]);
    expect(fields(validateWorkItem({ guidance: '1. Do this' }, kindRules('initiative')))).toEqual([
      'guidance',
    ]);
    // Blank is not given.
    expect(validateWorkItem({ projectIds: [project], guidance: '  ' }, kindRules('epic'))).toEqual(
      [],
    );
    expect(readRuleInput({ guidance: 'x' })).toEqual({ guidance: 'x' });
  });

  it('counts projects per kind', () => {
    expect(validateWorkItem({ projectIds: [] }, kindRules('epic'))).toEqual([
      { field: 'projectIds', message: 'Pick at least one project.' },
    ]);
    expect(validateWorkItem({ projectIds: [] }, kindRules('bug'))).toEqual([
      { field: 'projectIds', message: 'Pick the project.' },
    ]);
    expect(validateWorkItem({ projectIds: [project, randomUUID()] }, kindRules('request'))).toEqual(
      [{ field: 'projectIds', message: 'A Request names exactly one project.' }],
    );
    expect(fields(validateWorkItem({ projectIds: [project, project] }, kindRules('epic')))).toEqual(
      ['projectIds'],
    );
  });

  it('refuses a functional area named twice, at its position', () => {
    const area = { repositoryId: repo, functionalAreaId: 'login' };
    expect(
      validateWorkItem({ projectIds: [project], functionalAreas: [area, area] }, kindRules('bug')),
    ).toEqual([{ field: 'functionalAreas.1', message: 'Named twice.' }]);
  });

  it('returns every problem at once', () => {
    const problems = validateWorkItem(
      { projectIds: [], status: 'canceled', initiativeId: randomUUID() },
      kindRules('bug'),
    );
    expect(fields(problems)).toEqual(['initiativeId', 'projectIds', 'cancelReason']);
  });
});

describe('validateStatus', () => {
  it('needs a reason exactly when canceled', () => {
    expect(validateStatus({ status: 'canceled' }, kindRules('request'))).toEqual([
      { field: 'cancelReason', message: 'Say why it is canceled.' },
    ]);
    expect(
      fields(validateStatus({ status: 'done', cancelReason: 'wont_do' }, kindRules('request'))),
    ).toEqual(['cancelReason']);
    expect(
      validateStatus({ status: 'canceled', cancelReason: 'wont_do' }, kindRules('request')),
    ).toEqual([]);
  });

  it("allows Can't reproduce on a Bug only", () => {
    const input = { status: 'canceled', cancelReason: 'cannot_reproduce' } as const;
    expect(validateStatus(input, kindRules('bug'))).toEqual([]);
    expect(validateStatus(input, kindRules('request'))).toEqual([
      {
        field: 'cancelReason',
        message: "Can't reproduce is not a reason a Request can be canceled for.",
      },
    ]);
    expect(validateStatus(input, kindRules('initiative'))[0]?.message).toBe(
      "Can't reproduce is not a reason an Initiative can be canceled for.",
    );
  });

  it('names the work item a duplicate duplicates, and only then', () => {
    const other = randomUUID();
    expect(
      fields(validateStatus({ status: 'canceled', cancelReason: 'duplicate' }, kindRules('bug'))),
    ).toEqual(['duplicateOfId']);
    expect(
      validateStatus(
        { status: 'canceled', cancelReason: 'duplicate', duplicateOfId: other },
        kindRules('bug'),
      ),
    ).toEqual([]);
    expect(
      fields(
        validateStatus(
          { status: 'canceled', cancelReason: 'wont_do', duplicateOfId: other },
          kindRules('bug'),
        ),
      ),
    ).toEqual(['duplicateOfId']);
  });

  it('refuses a work item named as its own duplicate', () => {
    const self = randomUUID();
    expect(
      validateStatus(
        { status: 'canceled', cancelReason: 'duplicate', duplicateOfId: self },
        kindRules('bug'),
        self,
      ),
    ).toEqual([{ field: 'duplicateOfId', message: 'A work item cannot duplicate itself.' }]);
  });
});

describe('readRuleInput', () => {
  it('keeps what is well typed and drops the rest', () => {
    expect(
      readRuleInput({
        status: 'canceled',
        cancelReason: 'nonsense',
        projectIds: [project, 7],
        functionalAreas: [{ repositoryId: repo, functionalAreaId: 'login' }, null, 'x'],
        initiativeId: 12,
      }),
    ).toEqual({
      status: 'canceled',
      projectIds: [project],
      functionalAreas: [{ repositoryId: repo, functionalAreaId: 'login' }],
    });
    expect(readRuleInput(null)).toEqual({});
  });
});
