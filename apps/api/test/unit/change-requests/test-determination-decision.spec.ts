import type { SubmitTestDeterminationInput, TestDecisionCase } from '@rogo/api-schemas';
import { submitTestDeterminationSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import type { SpecDeclarations } from '../../../src/change-requests/core/activities/test-determination/checks/decision.js';
import { testDeterminationConsolidateMode } from '../../../src/change-requests/core/activities/test-determination/consolidate.js';
import {
  caseIdentity,
  decisionCasesOf,
  decisionLinksOf,
  decisionSpecEditsOf,
} from '../../../src/change-requests/core/activities/test-determination/decision.js';
import {
  type TestDeterminationGateContext,
  testDeterminationGateFindings,
  testDeterminationGateReason,
} from '../../../src/change-requests/core/activities/test-determination/gate.js';
import { renderTestDecision } from '../../../src/change-requests/core/activities/test-determination/renderers.js';
import type {
  PanelMemberDelivery,
  PanelRunContext,
} from '../../../src/change-requests/core/domain/activity-panel.js';
import {
  consolidationOf,
  type DispositionEntry,
  dispositionRefusal,
} from '../../../src/change-requests/core/structured-contract/panel/disposition.js';

const COMPARE = 'test/e2e/compare.spec.ts';
const QUESTIONS = 'test/e2e/questions.spec.ts';
const KIOSK = 'test/unit/kiosk.spec.ts';
const RETURNS = 'returns to the selected product from comparison';
const RESUMES = 'resumes an unfinished question';

type Tree = Readonly<Record<string, readonly string[] | 'no_reader' | 'unread'>>;

function declarationsIn(declared: Tree[string] | undefined): SpecDeclarations {
  if (declared === undefined || declared === 'unread') return { state: 'unread' };
  if (declared === 'no_reader') return { state: 'no_reader' };
  return { state: 'read', declared: { tests: [...declared], suites: [], generated: 0 } };
}

function ctxOf(
  requirementIds: readonly string[] | null,
  tree: Tree | null,
): TestDeterminationGateContext {
  const files = new Map(Object.entries(tree ?? {}));
  return {
    requirementIds,
    pathExists: tree === null ? null : (rel) => files.has(rel),
    declarationsOf: (rel) => declarationsIn(files.get(rel)),
    previous: null,
    components: [],
  };
}

function decision(cases: TestDecisionCase[]): SubmitTestDeterminationInput {
  return submitTestDeterminationSchema.parse({ summary: ['The decision.'], cases });
}

const reuse = (id: string, requirementIds: string[], spec: string, title: string) =>
  ({ id, requirementIds, action: 'reuse', spec, title, expected: 'It holds.' }) as const;
const add = (id: string, requirementIds: string[], spec: string, title: string) =>
  ({
    id,
    requirementIds,
    action: 'add',
    spec,
    title,
    expected: 'It holds.',
    failure: 'The wrong result would pass.',
  }) as const;
const strengthen = (id: string, requirementIds: string[], spec: string, title: string) =>
  ({
    id,
    requirementIds,
    action: 'strengthen',
    spec,
    title,
    expected: 'The outgoing event names the selected product.',
    assertion: 'The outgoing selection event is emitted.',
  }) as const;
const inspect = (id: string, requirementIds: string[]) =>
  ({
    id,
    requirementIds,
    action: 'non_test',
    method: 'inspection',
    how: 'Read the copy on the page.',
    reason: 'Wording has no behaviour to assert.',
    expected: 'The label reads as approved.',
  }) as const;

interface Example {
  readonly name: string;
  readonly requirementIds: readonly string[];
  readonly tree: Tree;
  readonly cases: TestDecisionCase[];
  readonly links: ReturnType<typeof decisionLinksOf>;
  readonly edits: readonly { path: string; status: 'new' | 'existing'; titles: string[] }[];
}

const EXAMPLES: readonly Example[] = [
  {
    name: 'a change the existing tests cover adds nothing',
    requirementIds: ['R1', 'R2'],
    tree: { [KIOSK]: ['shows the product', 'shows the price'] },
    cases: [reuse('T1', ['R1'], KIOSK, 'shows the product'), inspect('T2', ['R2'])],
    links: [
      { requirementId: 'R1', specs: [KIOSK], cases: ['shows the product'] },
      { requirementId: 'R2', specs: [] },
    ],
    edits: [],
  },
  {
    name: 'an explicitly owed test is added',
    requirementIds: ['R1'],
    tree: {},
    cases: [add('T1', ['R1'], KIOSK, 'refuses an expired session')],
    links: [
      {
        requirementId: 'R1',
        specs: [KIOSK],
        cases: ['refuses an expired session'],
        edits: [KIOSK],
      },
    ],
    edits: [{ path: KIOSK, status: 'new', titles: ['refuses an expired session'] }],
  },
  {
    name: 'a distinct material failure gets its own test beside reused evidence',
    requirementIds: ['R1', 'D1'],
    tree: { [KIOSK]: ['shows the product'] },
    cases: [
      reuse('T1', ['R1'], KIOSK, 'shows the product'),
      add('T2', ['D1'], KIOSK, 'does not charge twice on a retried payment'),
    ],
    links: [
      { requirementId: 'R1', specs: [KIOSK], cases: ['shows the product'] },
      {
        requirementId: 'D1',
        specs: [KIOSK],
        cases: ['does not charge twice on a retried payment'],
        edits: [KIOSK],
      },
    ],
    edits: [{ path: KIOSK, status: 'new', titles: ['does not charge twice on a retried payment'] }],
  },
  {
    name: 'returning from comparison strengthens the existing journey; resuming a question is its own case',
    requirementIds: ['R1', 'R2', 'R3'],
    tree: { [COMPARE]: [RETURNS], [QUESTIONS]: ['asks the first question'] },
    cases: [
      strengthen('T1', ['R1', 'R2'], COMPARE, RETURNS),
      add('T2', ['R3'], QUESTIONS, RESUMES),
    ],
    links: [
      { requirementId: 'R1', specs: [COMPARE], cases: [RETURNS], edits: [COMPARE] },
      { requirementId: 'R2', specs: [COMPARE], cases: [RETURNS], edits: [COMPARE] },
      { requirementId: 'R3', specs: [QUESTIONS], cases: [RESUMES], edits: [QUESTIONS] },
    ],
    edits: [
      { path: COMPARE, status: 'existing', titles: [RETURNS] },
      { path: QUESTIONS, status: 'new', titles: [RESUMES] },
    ],
  },
];

describe('the test decision, by example', () => {
  it.each(EXAMPLES)('$name', (example) => {
    const payload = decision(example.cases);
    expect(testDeterminationGateReason(payload, ctxOf(example.requirementIds, example.tree))).toBe(
      null,
    );
    expect(decisionLinksOf(payload)).toEqual(example.links);
    expect(
      decisionSpecEditsOf(payload).map((edit) => ({
        path: edit.path,
        status: edit.status,
        titles: edit.cases.map((entry) => entry.title),
      })),
    ).toEqual(example.edits);
  });

  it('keeps a case shared by several requirements as one case, whole, in every projection', () => {
    const shared = strengthen('T1', ['R1', 'R2'], COMPARE, RETURNS);
    const payload = decision([shared]);
    expect(decisionCasesOf(payload)).toEqual([shared]);
    expect(decisionSpecEditsOf(payload)).toEqual([
      { path: COMPARE, status: 'existing', cases: [shared] },
    ]);
    expect(testDeterminationConsolidateMode.itemsOf(payload)).toHaveLength(1);
    const rendered = renderTestDecision({ crNumber: 8, crSlug: 'x', crTitle: 'X', payload });
    expect(rendered.match(/\*\*T1\*\*/g)).toHaveLength(1);
    expect(rendered).toContain(`\`${COMPARE}\` — "${RETURNS}"`);
    expect(rendered).toContain('(R1, R2)');
    expect(rendered).toContain('Missing assertion: The outgoing selection event is emitted.');
    expect(rendered).toContain('## New tests\n\nNone.');
  });

  it('reads a stored decision loosely: an unreadable one names no case', () => {
    expect(decisionCasesOf({ cases: 'none' })).toEqual([]);
    expect(decisionLinksOf(null)).toEqual([]);
  });
});

function lacking(entry: Record<string, unknown>): boolean {
  return submitTestDeterminationSchema.safeParse({ summary: ['x'], cases: [entry] }).success;
}

function without(entry: Record<string, unknown>, field: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(entry).filter(([key]) => key !== field));
}

interface Rejection {
  readonly name: string;
  readonly requirementIds: readonly string[] | null;
  readonly tree: Tree | null;
  readonly cases: TestDecisionCase[];
  readonly codes: string[];
}

const REJECTIONS: readonly Rejection[] = [
  {
    name: 'a requirement no case names',
    requirementIds: ['R1', 'R2'],
    tree: { [KIOSK]: ['shows the product'] },
    cases: [reuse('T1', ['R1'], KIOSK, 'shows the product')],
    codes: ['requirement_unaccounted'],
  },
  {
    name: 'a requirement the change does not have',
    requirementIds: ['R1'],
    tree: { [KIOSK]: ['shows the product'] },
    cases: [reuse('T1', ['R1', 'R9'], KIOSK, 'shows the product')],
    codes: ['requirement_unknown'],
  },
  {
    name: 'the same test listed twice',
    requirementIds: ['R1', 'R2'],
    tree: { [KIOSK]: ['shows the product'] },
    cases: [
      reuse('T1', ['R1'], KIOSK, 'shows the product'),
      reuse('T2', ['R2'], `./${KIOSK}`, 'shows the product'),
    ],
    codes: ['case_duplicate'],
  },
  {
    name: 'one case id on two cases',
    requirementIds: ['R1', 'R2'],
    tree: { [KIOSK]: ['shows the product', 'shows the price'] },
    cases: [
      reuse('T1', ['R1'], KIOSK, 'shows the product'),
      reuse('T1', ['R2'], KIOSK, 'shows the price'),
    ],
    codes: ['case_id_duplicate'],
  },
  {
    name: 'the same title in two files, one of them not in the tree',
    requirementIds: ['R1', 'R2'],
    tree: { [COMPARE]: [RETURNS] },
    cases: [reuse('T1', ['R1'], COMPARE, RETURNS), reuse('T2', ['R2'], QUESTIONS, RETURNS)],
    codes: ['evidence_spec_missing'],
  },
  {
    name: 'a reused title the spec does not declare',
    requirementIds: ['R1'],
    tree: { [KIOSK]: ['shows the price'] },
    cases: [reuse('T1', ['R1'], KIOSK, 'shows the product')],
    codes: ['evidence_title_missing'],
  },
  {
    name: 'a spec that could not be read',
    requirementIds: ['R1'],
    tree: { [KIOSK]: 'unread' },
    cases: [strengthen('T1', ['R1'], KIOSK, 'shows the product')],
    codes: ['evidence_unread'],
  },
  {
    name: 'an added test that exists already',
    requirementIds: ['R1'],
    tree: { [KIOSK]: ['shows the product'] },
    cases: [add('T1', ['R1'], KIOSK, 'shows the product')],
    codes: ['added_title_exists'],
  },
  {
    name: 'a spec outside the repository',
    requirementIds: ['R1'],
    tree: {},
    cases: [add('T1', ['R1'], '../other/kiosk.spec.ts', 'shows the product')],
    codes: ['spec_path_invalid'],
  },
  {
    name: 'requirements that could not be read',
    requirementIds: null,
    tree: { [KIOSK]: ['shows the product'] },
    cases: [],
    codes: ['requirements_unread'],
  },
  {
    name: 'a working tree that could not be read',
    requirementIds: ['R1'],
    tree: null,
    cases: [reuse('T1', ['R1'], KIOSK, 'shows the product')],
    codes: ['tree_unread'],
  },
];

describe('the test decision, refused mechanically', () => {
  it.each(REJECTIONS)('$name', (rejection) => {
    const findings = testDeterminationGateFindings(
      decision(rejection.cases),
      ctxOf(rejection.requirementIds, rejection.tree),
    );
    expect(findings.map((finding) => finding.code)).toEqual(rejection.codes);
  });

  it('accepts no cases only where nothing is required', () => {
    expect(testDeterminationGateReason(decision([]), ctxOf([], {}))).toBeNull();
    expect(testDeterminationGateReason(decision([]), ctxOf(['R1'], {}))).toContain('R1');
  });

  it('a spec with no title reader is accepted where it exists', () => {
    const payload = decision([reuse('T1', ['R1'], 'scripts/test-deploy.sh', 'deploys')]);
    expect(
      testDeterminationGateReason(
        payload,
        ctxOf(['R1'], { 'scripts/test-deploy.sh': 'no_reader' }),
      ),
    ).toBeNull();
  });

  it('refuses a case that lacks what its action owes', () => {
    expect(lacking(without(add('T1', ['R1'], KIOSK, 'a'), 'failure'))).toBe(false);
    expect(lacking(without(strengthen('T1', ['R1'], KIOSK, 'a'), 'assertion'))).toBe(false);
    expect(lacking(without(inspect('T1', ['R1']), 'reason'))).toBe(false);
    expect(lacking({ ...add('T1', [], KIOSK, 'a') })).toBe(false);
  });
});

function member(key: string, cases: TestDecisionCase[]): PanelMemberDelivery {
  return {
    key,
    agentId: `agent-${key}`,
    agentName: key,
    family: key === 'm1' ? 'claude' : 'gpt',
    ranOnFamily: null,
    recordId: `rec-${key}`,
    stepKey: `cr/step~${key}`,
    outputData: {
      shape: 'structured',
      contractId: 'test_determination@1',
      summary: 'Test decision',
      documents: [],
      payload: decision(cases),
    },
  };
}

describe('a panel of two proposals, consolidated', () => {
  const m1 = [
    strengthen('T1', ['R1', 'R2'], COMPARE, RETURNS),
    add('T2', ['R3'], QUESTIONS, RESUMES),
  ];
  const m2 = [
    add('T1', ['R1'], COMPARE, 'returns from comparison a second time'),
    add('T2', ['R2'], COMPARE, 'emits the selection event'),
    add('T3', ['R3'], QUESTIONS, RESUMES),
    add('T4', ['R3'], KIOSK, 'has a resume helper'),
  ];
  const members = [member('m1', m1), member('m2', m2)];
  const panel: PanelRunContext = { role: 'consolidator', members };
  const consolidation = consolidationOf(
    { id: 'test_determination@1', consolidate: testDeterminationConsolidateMode },
    panel,
  );
  if (consolidation === undefined) throw new Error('expected a consolidation');
  const consolidated = decision(m1);
  const [m1Returns, m1Resumes] = m1;
  const [m2Second, m2Event, m2Resumes, m2Helper] = m2;
  if (
    m1Returns === undefined ||
    m1Resumes === undefined ||
    m2Second === undefined ||
    m2Event === undefined ||
    m2Resumes === undefined ||
    m2Helper === undefined
  )
    throw new Error('fixture');
  const full: DispositionEntry[] = [
    {
      member: 'm1',
      itemId: caseIdentity(m1Returns),
      outcome: 'kept',
      into: caseIdentity(m1Returns),
    },
    {
      member: 'm1',
      itemId: caseIdentity(m1Resumes),
      outcome: 'kept',
      into: caseIdentity(m1Resumes),
    },
    {
      member: 'm2',
      itemId: caseIdentity(m2Second),
      outcome: 'dropped',
      reason: 'The existing journey already returns from comparison.',
    },
    {
      member: 'm2',
      itemId: caseIdentity(m2Event),
      outcome: 'merged',
      into: caseIdentity(m1Returns),
    },
    {
      member: 'm2',
      itemId: caseIdentity(m2Resumes),
      outcome: 'kept',
      into: caseIdentity(m1Resumes),
    },
    {
      member: 'm2',
      itemId: caseIdentity(m2Helper),
      outcome: 'dropped',
      reason: 'A helper existing is no outcome.',
    },
  ];

  it('selects fewer cases than the union and still accounts for every requirement', () => {
    const tree = { [COMPARE]: [RETURNS], [QUESTIONS]: ['asks the first question'] };
    expect(testDeterminationGateReason(consolidated, ctxOf(['R1', 'R2', 'R3'], tree))).toBeNull();
    expect(consolidated.cases).toHaveLength(2);
    expect(new Set([...m1, ...m2].map((entry) => caseIdentity(entry))).size).toBe(5);
    expect(
      dispositionRefusal(consolidation, { payload: consolidated, rejected: false }, full),
    ).toBe(null);
  });

  it('may select none of the proposed additions', () => {
    const none = decision([reuse('T1', ['R1', 'R2'], COMPARE, RETURNS), inspect('T2', ['R3'])]);
    const dropped: DispositionEntry[] = [
      ...m1.map((entry) => ['m1', entry] as const),
      ...m2.map((entry) => ['m2', entry] as const),
    ].map(([key, entry]) => ({
      member: key,
      itemId: caseIdentity(entry),
      outcome: 'dropped',
      reason: 'The existing journey already shows it.',
    }));
    expect(
      dispositionRefusal(consolidation, { payload: none, rejected: false }, dropped),
    ).toBeNull();
  });

  it('refuses a proposal left unaccounted, and one dropped without a reason', () => {
    const consolidatedRun = { payload: consolidated, rejected: false };
    expect(dispositionRefusal(consolidation, consolidatedRun, full.slice(0, 5))).toContain(
      `m2/${caseIdentity(m2Helper)}`,
    );
    const noReason = full.map((entry) =>
      entry.kind !== 'attestation' && entry.itemId === caseIdentity(m2Helper)
        ? { member: 'm2', itemId: caseIdentity(m2Helper), outcome: 'dropped' as const }
        : entry,
    );
    expect(dispositionRefusal(consolidation, consolidatedRun, noReason)).not.toBeNull();
  });

  it('shows each member its cases as lines, never as a payload dump', () => {
    const text = testDeterminationConsolidateMode.renderMembers(
      members.map((entry) => ({
        key: entry.key,
        family: entry.family,
        payload: entry.outputData['payload'],
        output: entry.outputData,
      })),
    );
    expect(text).toContain(`- \`${caseIdentity(m2Helper)}\` · minor — add for R3`);
    expect(text).not.toMatch(/\{\s*"/);
  });
});
