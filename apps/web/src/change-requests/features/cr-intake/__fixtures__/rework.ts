// A rework of E-3's plan, as the stage 4 prototype tells it (screen 5): plan v1 of intake 1 with
// CR-5 running, CR-6 failed and CR-7, CR-8 and CR-10 drafts; intake 2's proposal restates CR-7,
// keeps CR-8, drops CR-10, adds two change requests and tells CR-5 what changes. Shared by the
// rework's specs, with what intake's view reads before its room (`viewRead`).

import type {
  ChangeRequestSummary,
  ChoicesResponse,
  ConversationViewWire,
  CreatedChangeRequestView,
  IntakeDetail,
  IntakeView,
  Proposal,
  WorkItem,
  WorkItemChangeRequestsView,
} from '@rogo/api-schemas';

export const CLIENT = '00000000-0000-4000-8000-000000000001';
export const CUSTOMER = '00000000-0000-4000-8000-000000000002';
export const PRODUCT = '00000000-0000-4000-8000-0000000000d1';
export const PROJECT = '00000000-0000-4000-8000-0000000000a1';
export const REPO = '00000000-0000-4000-8000-0000000000b1';
export const E3 = '00000000-0000-4000-8000-0000000000e3';
export const INTAKE_1 = '00000000-0000-4000-8000-00000000a001';
export const INTAKE_2 = '00000000-0000-4000-8000-00000000a002';
export const T0 = '2026-09-28T09:00:00.000Z';
export const T1 = '2026-09-29T10:47:00.000Z';

export const EPIC_ITEM: WorkItem = {
  id: E3,
  clientId: CLIENT,
  customerId: CUSTOMER,
  number: 3,
  displayNumber: 'E-3',
  title: 'Partial refunds',
  description: 'Merchants refund part of a payment.',
  acceptanceCriteria: null,
  guidance: null,
  status: 'in_progress',
  cancelReason: null,
  duplicateOfId: null,
  reporter: null,
  projectIds: [PROJECT],
  functionalAreas: [],
  createdBy: null,
  createdAt: '2026-09-28T09:00:00.000Z',
  updatedAt: '2026-09-28T09:00:00.000Z',
  kind: 'epic',
  initiativeId: null,
  outOfScope: null,
};

export const CR = {
  5: '00000000-0000-4000-8000-000000000c05',
  6: '00000000-0000-4000-8000-000000000c06',
  7: '00000000-0000-4000-8000-000000000c07',
  8: '00000000-0000-4000-8000-000000000c08',
  10: '00000000-0000-4000-8000-000000000c10',
  17: '00000000-0000-4000-8000-000000000c17',
  18: '00000000-0000-4000-8000-000000000c18',
} as const;

export const REASON =
  'Since the plan was written, CR-9 landed in Payments: captured amounts are stored in minor units, and the plan still uses decimals.';

export function summary(
  n: keyof typeof CR,
  title: string,
  over: Partial<ChangeRequestSummary> = {},
): ChangeRequestSummary {
  return {
    // eslint-disable-next-line security/detect-object-injection -- a key of the literal map
    id: CR[n],
    number: n,
    displayNumber: `CR-${String(n)}`,
    repositoryId: REPO,
    repositoryName: 'ledgerly-api',
    title,
    status: 'draft',
    state: 'queued',
    waitingForYou: false,
    prUrl: null,
    completedAt: null,
    projection: { generation: 0, seq: 1, updatedAt: T0 },
    unreadable: null,
    updatedAt: T0,
    ...over,
  };
}

type Entry = Proposal['changeRequests'][number];

export function entry(key: string, title: string, over: Partial<Entry> = {}): Entry {
  return {
    key,
    repositoryId: REPO,
    title,
    covers: [],
    after: [],
    requirements: [
      {
        id: 'R1',
        title: `${title}, done`,
        type: 'functional',
        statement: [`${title}.`],
        acceptanceCriteria: [{ id: 'R1-AC1', criterion: 'It works.', shape: 'example' }],
      },
    ],
    scope: { in: ['The change'], out: [] },
    areas: [{ area: 'payments', role: 'primary', reason: 'Where refunds are' }],
    constraints: [],
    openQuestions: [],
    smells: [],
    ...over,
  };
}

function requirement(title: string): Entry['requirements'][number] {
  return {
    id: 'R1',
    title,
    type: 'functional',
    statement: [title],
    acceptanceCriteria: [{ id: 'R1-AC1', criterion: 'It works.', shape: 'example' }],
  };
}

// ── The Epic as it stands: plan v1 ──────────────────────────────────────────

const PLAN_V1 = {
  waves: [
    { changeRequests: [CR[5], CR[6]], why: 'The API and the ledger first.' },
    { changeRequests: [CR[7], CR[8], CR[10]], why: 'Then the screens and the jobs.' },
  ],
  designDecisions: [
    {
      key: 'ED1',
      decision: 'Refund amounts',
      chosen: 'Decimals with two places',
      alternatives: [],
      concerns: [],
    },
    {
      key: 'ED2',
      decision: 'Partial refunds',
      chosen: 'Never more than captured',
      alternatives: [],
      concerns: [],
    },
    {
      key: 'ED4',
      decision: 'Statements',
      chosen: 'Read refunds from the payments table',
      alternatives: [],
      concerns: [],
    },
  ],
  contracts: [
    { key: 'T1', between: ['K1', 'K2'], what: 'POST /refunds takes amount', honouredBy: [] },
  ],
};

function link(
  s: ChangeRequestSummary,
  position: number,
  after: string[] = [],
): WorkItemChangeRequestsView['changeRequests'][number] {
  return {
    changeRequestId: s.id,
    repositoryId: REPO,
    position,
    covers: [],
    after,
    source: { feature: 'cr-intake', id: INTAKE_1 },
    createdAt: T0,
    summary: s,
    readiness: { kind: 'ready', since: T0 },
  };
}

export const EPIC_BEFORE: WorkItemChangeRequestsView = {
  changeRequests: [
    link(
      summary(5, 'Partial refunds in the refund API', {
        status: 'implementation',
        state: 'yours',
        waitingForYou: true,
      }),
      1,
    ),
    link(summary(6, 'Refund postings in the ledger', { status: 'failed', state: null }), 2),
    link(summary(7, 'Refund dialog on the payment page'), 3, [CR[5]]),
    link(summary(8, 'Refund events to merchant webhooks'), 4, [CR[5]]),
    link(summary(10, 'Refunds on the monthly statement'), 5, [CR[6], CR[8]]),
  ],
  doneWhen: [
    { id: 'DW1', text: 'A merchant refunds part of a payment' },
    { id: 'DW2', text: 'Merchants hear of refunds' },
    { id: 'DW3', text: 'Statements show refunds' },
  ],
  uncovered: [],
  plan: {
    version: 1,
    plan: PLAN_V1,
    source: { feature: 'cr-intake', id: INTAKE_1 },
    createdAt: T0,
  },
  readyToClose: false,
};

// After approving: v2 recorded by intake 2, CR-10 cancelled, CR-17 and CR-18 created.
export const EPIC_AFTER: WorkItemChangeRequestsView = {
  ...EPIC_BEFORE,
  changeRequests: [
    ...EPIC_BEFORE.changeRequests.map((l) =>
      l.summary.id === CR[10]
        ? { ...l, summary: { ...l.summary, status: 'cancelled' as const, state: null } }
        : l,
    ),
    link(
      summary(17, 'Refund postings through the one ledger writer', {
        status: 'design',
        state: 'moving',
      }),
      6,
      [CR[5]],
    ),
    link(summary(18, 'Refunds on the monthly statement, read from the ledger'), 7),
  ],
  plan: {
    version: 2,
    plan: { waves: [{ changeRequests: [CR[5]], why: 'w' }] },
    source: { feature: 'cr-intake', id: INTAKE_2 },
    createdAt: T1,
  },
};

// ── Intake 1: what wrote CR-7's brief as it stands ──────────────────────────

export const INTAKE_1_ENTRIES: Entry[] = [
  entry('C1', 'Partial refunds in the refund API'),
  entry('C2', 'Refund postings in the ledger'),
  entry('C3', 'Refund dialog on the payment page', {
    requirements: [requirement('The dialog sends the amount the merchant types')],
  }),
  entry('C4', 'Refund events to merchant webhooks'),
  entry('C5', 'Refunds on the monthly statement'),
];

export const INTAKE_1_RECORDS: CreatedChangeRequestView[] = (
  [
    ['C1', CR[5]],
    ['C2', CR[6]],
    ['C3', CR[7]],
    ['C4', CR[8]],
    ['C5', CR[10]],
  ] as const
).map(([key, id], index) => ({
  intakeId: INTAKE_1,
  key,
  position: index + 1,
  repositoryId: REPO,
  title: key,
  changeRequestId: id,
  linked: true,
  startedAt: null,
  createdAt: T0,
}));

// ── Intake 2: the rework's proposal ─────────────────────────────────────────

export const REWORK_PROPOSAL: Proposal = {
  verdict: { outcome: 'proceed', reason: ['The plan moves to minor units.'] },
  understood: ['Refunds move to minor units.'],
  changeRequests: [
    entry('C1', 'Partial refunds in the refund API', {
      existing: { changeRequestId: CR[5], action: 'keep' },
    }),
    entry('C2', 'Refund dialog on the payment page', {
      existing: { changeRequestId: CR[7], action: 'restate' },
      after: ['C1'],
      requirements: [requirement('The dialog sends amount_minor')],
    }),
    entry('C3', 'Refund events to merchant webhooks', {
      existing: { changeRequestId: CR[8], action: 'keep' },
      after: ['C1'],
    }),
    entry('C4', 'Refund postings through the one ledger writer', { after: ['C1'] }),
    entry('C5', 'Refunds on the monthly statement, read from the ledger', {
      after: ['C4'],
      covers: ['DW3'],
    }),
  ],
  decisions: [],
  notes: {},
  epicPlan: {
    goals: ['Partial refunds in minor units'],
    nonGoals: [],
    entities: [],
    contracts: [
      {
        key: 'T1',
        between: ['K1', 'K2'],
        what: 'POST /refunds takes amount_minor',
        honouredBy: ['C1'],
      },
    ],
    designDecisions: [
      {
        key: 'ED1',
        decision: 'Refund amounts',
        chosen: 'Minor units, as CR-9 stores captures',
        alternatives: [{ option: 'Decimals', whyNot: 'Captures are minor units now' }],
        concerns: ['C1'],
      },
      {
        key: 'ED2',
        decision: 'Partial refunds',
        chosen: 'Never more than captured',
        alternatives: [{ option: 'Any amount', whyNot: 'Money leaves twice' }],
        concerns: ['C1'],
      },
      {
        key: 'ED3',
        decision: 'Ledger postings',
        chosen: 'Through the one writer CR-12 adds',
        alternatives: [{ option: 'Direct writes', whyNot: 'Two writers disagree' }],
        concerns: ['C4'],
      },
    ],
    quality: { security: [], operations: [], cost: [] },
    risks: [],
    rollout: [],
    components: [
      {
        key: 'K1',
        name: 'Refund API',
        role: 'Takes refunds',
        repositoryId: REPO,
        change: 'changed',
        implementedBy: ['C1'],
        kind: 'api',
      },
    ],
    relations: [],
    waves: [
      { changeRequests: ['C1'], why: 'The API first.' },
      { changeRequests: ['C2', 'C3', 'C4'], why: 'Then what reads it.' },
      { changeRequests: ['C5'], why: 'Then the statement.' },
    ],
    // A new or reworked plan carries its high-level design (_plans/high-level-design/plan.md, 5.1).
    highLevel: {
      profile: { shape: 'system', scale: 'medium' },
      headline: 'Partial refunds move to minor units, as CR-9 stores captures.',
      views: [
        {
          kind: 'change_map',
          title: 'What the rework changes',
          why: 'The refund API is the one part whose contract changes.',
          components: [{ key: 'K1', change: 'changed' }],
          links: [],
        },
      ],
    },
  },
  rework: {
    drop: [{ changeRequestId: CR[10], why: 'It comes after CR-6, which failed.' }],
    affected: [{ changeRequestId: CR[5], what: 'Refund amounts are in minor units.' }],
  },
};

// What approving intake 2 recorded: CR-7 restated, CR-17 (started) and CR-18 created.
export const INTAKE_2_RECORDS: CreatedChangeRequestView[] = [
  { key: 'C2', id: CR[7], started: null },
  { key: 'C4', id: CR[17], started: T1 },
  { key: 'C5', id: CR[18], started: null },
].map((row, index) => ({
  intakeId: INTAKE_2,
  key: row.key,
  position: index + 2,
  repositoryId: REPO,
  title: row.key,
  changeRequestId: row.id,
  linked: true,
  startedAt: row.started,
  createdAt: T1,
}));

export function intakeView(over: Partial<IntakeView> = {}): IntakeView {
  return {
    id: INTAKE_2,
    customerId: CUSTOMER,
    workItemId: E3,
    workItemRef: 'E-3',
    kind: 'epic',
    purpose: 'rework',
    reason: REASON,
    failureReason: null,
    number: 2,
    status: 'submitted',
    mode: 'headless',
    sessionKey: null,
    pinned: { [REPO]: '3e9f0a6c1d' },
    doneWhen: EPIC_BEFORE.doneWhen,
    workItemVersion: T0,
    workItemDigest: 'd',
    assignments: null,
    verdict: 'proceed',
    submittedVersion: 4,
    createdBy: 'ops@example.com',
    approvedBy: null,
    createdAt: T1,
    updatedAt: T1,
    approvedAt: null,
    ...over,
  };
}

export function reworkDetail(
  over: Partial<IntakeDetail> = {},
  intake: Partial<IntakeView> = {},
): IntakeDetail {
  return {
    intake: intakeView(intake),
    proposal: {
      intakeId: INTAKE_2,
      version: 4,
      proposal: REWORK_PROPOSAL,
      changed: [],
      submitted: true,
      createdAt: T1,
    },
    questions: [],
    decisions: [],
    comments: [],
    changeRequests: [],
    ...over,
  };
}

export const INTAKE_1_VIEW: IntakeView = intakeView({
  id: INTAKE_1,
  purpose: 'shape',
  reason: null,
  failureReason: null,
  number: 1,
  status: 'approved',
  approvedAt: T0,
  createdAt: T0,
});

export const INTAKE_1_DETAIL: IntakeDetail = {
  intake: INTAKE_1_VIEW,
  proposal: {
    intakeId: INTAKE_1,
    version: 2,
    proposal: {
      verdict: REWORK_PROPOSAL.verdict,
      understood: REWORK_PROPOSAL.understood,
      changeRequests: INTAKE_1_ENTRIES,
      decisions: [],
      notes: {},
    },
    changed: [],
    submitted: true,
    createdAt: T0,
  },
  questions: [],
  decisions: [],
  comments: [],
  changeRequests: INTAKE_1_RECORDS,
};

// ── What intake's view reads before its room (conversation-windows 3.4) ─────

// The intake's conversation, as `GET /api/conversations/:id` reads it: its id is the intake's,
// and it names the customer and the work item.
export function intakeConversation(
  id: string = INTAKE_2,
  workItemId: string = E3,
): ConversationViewWire {
  return {
    id,
    purpose: 'cr_intake',
    type: 'work_item',
    ref: { workItemId },
    customerId: CUSTOMER,
    openedBy: 'ops@example.com',
    state: 'open',
    sessionKey: `cr-intake:${id}`,
    live: false,
  };
}

// The customer's repositories, as `GET /api/work-items/choices` reads them.
export const CHOICES: ChoicesResponse = {
  products: [
    {
      id: PRODUCT,
      name: 'Ledgerly',
      projects: [
        { id: PROJECT, name: 'Payments', repositories: [{ id: REPO, name: 'ledgerly-api' }] },
      ],
    },
  ],
  initiatives: [],
};

// The view's own reads for a url — the conversation, the work item, the repositories — or
// undefined for any other.
export function viewRead(
  url: string,
  workItem: WorkItem,
  conversation: ConversationViewWire = intakeConversation(),
): unknown {
  if (url.endsWith(`/api/conversations/${conversation.id}`)) return conversation;
  if (url.includes(`/api/work-items/${workItem.id}?`)) return workItem;
  if (url.includes('/api/work-items/choices?')) return CHOICES;
  return undefined;
}
