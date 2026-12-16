// `InFlightView` fixtures for the Dashboard's specs: one customer's work in
// flight, as the prototype's tour shows it
// (_plans/initiatives-and-epics/detailed-design-stage3-ui.html) — an Epic
// with a change request building and one queued after it, a stuck review, a
// quiet step, two waits on a person in their editor and in a session, three
// intakes, and finished work when Done is asked for. Builders take overrides,
// so a spec says only what it is about.

import type {
  ActionOffer,
  AreaChangeRequestRef,
  AreaTouch,
  AreaWorkItemRef,
  InFlightAreaAnswer,
  InFlightAreaRow,
  InFlightAreas,
  InFlightChangeRequestItem,
  InFlightIntakeItem,
  InFlightLiveView as InFlightView,
  InFlightWorkItemHeader,
  RepositoryFunctionalAreas,
} from '@rogo/api-schemas';

/** The clock every spec runs at. */
export const NOW = Date.parse('2026-09-28T12:00:00.000Z');

export function minutesAgo(minutes: number): string {
  return new Date(NOW - minutes * 60_000).toISOString();
}

/** A uuid the schemas accept, from a small number. */
export function uid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

export const CUSTOMER = uid(1);
export const OTHER_CUSTOMER = uid(2);
export const REPO_MVP = uid(10);
export const REPO_ADMIN = uid(11);
/** A repository with no code map. */
export const REPO_SITE = uid(12);
export const PROJECT_MVP = uid(20);
export const PROJECT_ADMIN = uid(21);

export const WI = {
  E7: uid(100),
  E8: uid(101),
  B17: uid(102),
  B23: uid(103),
  RQ20: uid(104),
  E21: uid(105),
  TD15: uid(106),
  E19: uid(107),
  RQ16: uid(108),
  RQ22: uid(109),
  RQ11: uid(110),
} as const;

export const CR = {
  41: uid(241),
  42: uid(242),
  43: uid(243),
  44: uid(244),
  45: uid(245),
  46: uid(246),
  47: uid(247),
  48: uid(248),
  50: uid(250),
  40: uid(240),
} as const;

export const INTAKE = {
  E19: uid(319),
  RQ16: uid(316),
  RQ22: uid(322),
} as const;

export function header(
  over: Partial<InFlightWorkItemHeader> & Pick<InFlightWorkItemHeader, 'id' | 'displayNumber'>,
): InFlightWorkItemHeader {
  return {
    kind: 'request',
    title: `Work item ${over.displayNumber}`,
    status: 'in_progress',
    severity: null,
    projectIds: [],
    targets: [],
    plan: null,
    ...over,
  };
}

export function cr(
  over: Partial<InFlightChangeRequestItem> & Pick<InFlightChangeRequestItem, 'id' | 'number'>,
): InFlightChangeRequestItem {
  const base: InFlightChangeRequestItem = {
    type: 'change_request',
    displayNumber: `CR-${String(over.number)}`,
    repositoryId: REPO_MVP,
    title: `Change request ${String(over.number)}`,
    status: 'design',
    projection: { generation: 0, seq: 1, updatedAt: minutesAgo(5) },
    station: 'design',
    step: { activityType: 'solution_architect', label: 'Solution design' },
    state: 'moving',
    attention: null,
    since: minutesAgo(5),
    enteredAt: minutesAgo(30),
    lastProgressAt: null,
    slow: null,
    stationSteps: [],
    history: [{ station: 'design', ms: 5 * 60_000 }],
    holder: { kind: 'agent', label: 'dsh, qwen3.8' },
    costUsd: 0.5,
    done: null,
    areas: { declared: [], changed: [], unclaimed: 0 },
    basis: { briefSha: null, baseSha: null, createdAt: minutesAgo(60), startedAt: minutesAgo(30) },
    workItemId: null,
    position: null,
    after: [],
    waitsOn: [],
    ...over,
  };
  if (over.stationSteps !== undefined) return base;
  // Queued and Done have no steps; elsewhere the step it is on stands for its station's.
  const now = {
    label: base.step.label,
    activityType: base.step.activityType,
    state: 'now' as const,
  };
  return { ...base, stationSteps: base.state === 'queued' || base.state === 'done' ? [] : [now] };
}

export function intake(
  over: Partial<InFlightIntakeItem> & Pick<InFlightIntakeItem, 'id' | 'workItemId'>,
): InFlightIntakeItem {
  return {
    type: 'intake',
    number: 1,
    station: 'intake',
    state: 'moving',
    status: 'reading',
    since: minutesAgo(2),
    enteredAt: minutesAgo(2),
    questionsWaiting: 0,
    proposes: null,
    href: `/work-items/X/intake/1`,
    ...over,
  };
}

/**
 * What an item's subject offers, as the api sends them (`offers`, _plans/next-actions.md 8.1):
 * `[kind, label, href]` — a page to open when it has an href, else a command sent through `act`.
 * The first is the primary one.
 */
export function offers(
  subject: { type: string; id: string },
  ...list: [string, string, string?][]
): ActionOffer[] {
  return list.map(([kind, label, href], index) => {
    const base = {
      subject: { ...subject, version: 'v1' },
      kind,
      label,
      meaning: `${label}.`,
      consequence: { keeps: 'Keeps the work so far.', drops: null },
      primary: index === 0,
    };
    return href === undefined
      ? { ...base, mode: 'command' as const }
      : { ...base, mode: 'navigate' as const, href, external: !href.startsWith('/') };
  });
}

export const HEADERS: Record<string, InFlightWorkItemHeader> = {
  [WI.E7]: header({
    id: WI.E7,
    displayNumber: 'E-7',
    kind: 'epic',
    title: 'Evidence events from the pipeline',
    plan: { waves: 2, changeRequests: 2 },
    projectIds: [PROJECT_MVP, PROJECT_ADMIN],
    targets: [{ repositoryId: REPO_MVP, functionalAreaId: 'orchestration' }],
  }),
  [WI.E8]: header({
    id: WI.E8,
    displayNumber: 'E-8',
    kind: 'epic',
    title: 'Landing and projections',
    plan: { waves: 2, changeRequests: 2 },
  }),
  [WI.B17]: header({
    id: WI.B17,
    displayNumber: 'B-17',
    kind: 'bug',
    title: 'Facts are lost when the worker restarts',
    severity: 'high',
  }),
  [WI.B23]: header({
    id: WI.B23,
    displayNumber: 'B-23',
    kind: 'bug',
    title: 'Deploy guard counts canceled change requests as in flight',
    severity: 'critical',
  }),
  [WI.RQ20]: header({
    id: WI.RQ20,
    displayNumber: 'RQ-20',
    title: 'Show which model ran each step',
  }),
  [WI.E21]: header({ id: WI.E21, displayNumber: 'E-21', kind: 'epic', title: 'Work Items' }),
  [WI.TD15]: header({
    id: WI.TD15,
    displayNumber: 'TD-15',
    kind: 'tech_debt',
    title: 'Session service reads the change request in 40 places',
  }),
  [WI.E19]: header({
    id: WI.E19,
    displayNumber: 'E-19',
    kind: 'epic',
    title: 'Price every model request',
    status: 'todo',
    projectIds: [PROJECT_MVP],
    targets: [{ repositoryId: REPO_MVP, functionalAreaId: 'observability' }],
  }),
  [WI.RQ16]: header({
    id: WI.RQ16,
    displayNumber: 'RQ-16',
    title: 'Export the audit record as CSV',
    status: 'todo',
    projectIds: [PROJECT_ADMIN],
    targets: [{ repositoryId: REPO_ADMIN, functionalAreaId: 'projections' }],
  }),
  [WI.RQ22]: header({
    id: WI.RQ22,
    displayNumber: 'RQ-22',
    title: 'Let an operator reopen a closed change request',
    status: 'todo',
    projectIds: [PROJECT_MVP],
  }),
  [WI.RQ11]: header({
    id: WI.RQ11,
    displayNumber: 'RQ-11',
    title: 'Show the audit record on the change request page',
  }),
};

/** The work in flight, open only. */
export function openItems(): InFlightView['items'] {
  return [
    cr({
      id: CR[41],
      number: 41,
      title: 'Emit an event at every step boundary',
      workItemId: WI.E7,
      position: 1,
      status: 'implementation',
      station: 'build',
      step: {
        activityType: 'code_review_l1',
        label: 'Code review',
        phase: { number: 2, of: 3 },
        cycle: { number: 1, of: 3 },
      },
      since: minutesAgo(14),
      enteredAt: minutesAgo(192),
      lastProgressAt: minutesAgo(1),
      stationSteps: [
        { label: 'Phase plan', activityType: 'phase_planner', state: 'done' },
        { label: 'Develop', activityType: 'developer', state: 'done' },
        { label: 'Code review', activityType: 'code_review_l1', state: 'now' },
        { label: 'CI', activityType: 'remote_ci', state: 'ahead' },
        { label: 'Commit', activityType: 'phase_committer', state: 'ahead' },
        { label: 'Close phase', activityType: 'phase_closer', state: 'ahead' },
      ],
      history: [
        { station: 'design', ms: 18 * 60_000 },
        { station: 'design_review', ms: 24 * 60_000 },
        { station: 'plan', ms: 9 * 60_000 },
        { station: 'plan_review', ms: 11 * 60_000 },
        { station: 'build', ms: 130 * 60_000 },
      ],
      costUsd: 2.41,
      areas: {
        declared: ['orchestration', 'workflow'],
        changed: [
          { areaId: 'orchestration', files: 12, undeclared: false },
          { areaId: 'workflow', files: 4, undeclared: false },
          { areaId: 'change-requests', files: 2, undeclared: true },
        ],
        unclaimed: 0,
      },
    }),
    cr({
      id: CR[42],
      number: 42,
      repositoryId: REPO_ADMIN,
      title: 'Land each evidence event exactly once',
      workItemId: WI.E7,
      position: 2,
      status: 'draft',
      station: 'queued',
      step: { activityType: null, label: 'Waiting its turn' },
      state: 'queued',
      since: minutesAgo(190),
      enteredAt: minutesAgo(190),
      holder: null,
      costUsd: null,
      after: [CR[41]],
      waitsOn: [
        { kind: 'change_request', id: CR[41], displayNumber: 'CR-41', status: 'implementation' },
      ],
    }),
    cr({
      id: CR[44],
      number: 44,
      repositoryId: REPO_ADMIN,
      title: 'Projections over the evidence ledger',
      workItemId: WI.E8,
      position: 1,
      status: 'plan_review',
      station: 'plan_review',
      step: {
        activityType: 'plan_review_l1',
        label: 'Plan review',
        cycle: { number: 2, of: 3 },
      },
      since: minutesAgo(38),
      enteredAt: minutesAgo(104),
      slow: { typicalMs: 20 * 60_000 },
    }),
    cr({
      id: CR[47],
      number: 47,
      repositoryId: REPO_ADMIN,
      title: 'Grafana folder per customer',
      workItemId: WI.E8,
      position: 2,
      status: 'draft',
      station: 'queued',
      step: { activityType: null, label: 'Waiting its turn' },
      state: 'queued',
      since: minutesAgo(190),
      enteredAt: minutesAgo(190),
      after: [CR[44]],
      waitsOn: [{ kind: 'change_request', id: CR[44], displayNumber: 'CR-44', status: 'design' }],
    }),
    cr({
      id: CR[43],
      number: 43,
      title: 'Keep facts when the worker restarts',
      workItemId: WI.B17,
      position: 1,
      status: 'blocked',
      station: 'design_review',
      step: {
        activityType: 'design_review_l3',
        label: 'Design review',
        cycle: { number: 3, of: 3 },
      },
      state: 'stuck',
      attention: {
        kind: 'gate_parked',
        reason: 'one must-fix still open',
        gateLabel: 'Design review',
        producer: 'solution_architect',
      },
      offers: offers(
        { type: 'park', id: CR[43] },
        ['override', 'Override the review'],
        ['redo', 'Redo'],
      ),
      since: minutesAgo(65),
      enteredAt: minutesAgo(91),
      areas: { declared: ['workflow'], changed: [], unclaimed: 0 },
    }),
    cr({
      id: CR[45],
      number: 45,
      title: 'Count only running change requests in the deploy guard',
      workItemId: WI.B23,
      position: 1,
      status: 'implementation',
      station: 'build',
      step: { activityType: 'developer', label: 'Develop', phase: { number: 2, of: 2 } },
      state: 'stuck',
      attention: {
        kind: 'quiet',
        quietForMs: 22 * 60_000,
        correlationId: 'corr-45',
      },
      offers: offers({ type: 'change_request', id: CR[45] }, [
        'open',
        'Open',
        `/change-requests/${CR[45]}?step=developer`,
      ]),
      since: minutesAgo(22),
      enteredAt: minutesAgo(92),
      areas: {
        declared: ['deploy'],
        changed: [{ areaId: 'deploy', files: 3, undeclared: false }],
        unclaimed: 0,
      },
    }),
    cr({
      id: CR[46],
      number: 46,
      title: 'Show which model ran each step',
      workItemId: WI.RQ20,
      position: 1,
      status: 'blocked',
      station: 'design_review',
      step: {
        activityType: 'design_review_l3',
        label: 'Design review',
        cycle: { number: 1, of: 3 },
      },
      state: 'yours',
      attention: {
        kind: 'ticket_editor',
        ticketId: uid(446),
        activityType: 'design_review_l3',
        href: `/change-requests/${CR[46]}?step=design_review_l3`,
        editorHref: 'vscode://vscode-remote/ssh-remote+box/brief.md',
      },
      offers: offers({ type: 'ticket', id: uid(446) }, [
        'open',
        'Open',
        `/change-requests/${CR[46]}?step=design_review_l3`,
      ]),
      since: minutesAgo(12),
      enteredAt: minutesAgo(43),
    }),
    cr({
      id: CR[48],
      number: 48,
      title: 'Dashboard of work in flight',
      workItemId: WI.E21,
      position: 1,
      since: minutesAgo(6),
      enteredAt: minutesAgo(9),
    }),
    cr({
      id: CR[50],
      number: 50,
      title: 'Read the change request once per session',
      workItemId: WI.TD15,
      position: 1,
      status: 'blocked',
      station: 'plan',
      step: { activityType: 'release_planner', label: 'Release plan' },
      state: 'yours',
      attention: {
        kind: 'ticket_session',
        ticketId: uid(450),
        activityType: 'release_planner',
        href: `/change-requests/${CR[50]}?step=release_planner`,
        editorHref: null,
      },
      offers: offers({ type: 'ticket', id: uid(450) }, [
        'open_session',
        'Open session',
        `/change-requests/${CR[50]}?step=release_planner`,
      ]),
      since: minutesAgo(3),
      enteredAt: minutesAgo(41),
    }),
    intake({
      id: INTAKE.E19,
      workItemId: WI.E19,
      status: 'asking',
      state: 'yours',
      questionsWaiting: 3,
      since: minutesAgo(4),
      enteredAt: minutesAgo(20),
      href: '/work-items/E-19/intake/1',
    }),
    intake({
      id: INTAKE.RQ16,
      workItemId: WI.RQ16,
      status: 'submitted',
      state: 'yours',
      proposes: 1,
      since: minutesAgo(35),
      enteredAt: minutesAgo(60),
      href: '/work-items/RQ-16/intake/1',
    }),
    intake({
      id: INTAKE.RQ22,
      workItemId: WI.RQ22,
      since: minutesAgo(2),
      enteredAt: minutesAgo(2),
      href: '/work-items/RQ-22/intake/1',
    }),
  ];
}

/** Finished work, as `done=today` adds it. */
export function doneItems(): InFlightView['items'] {
  return [
    cr({
      id: CR[40],
      number: 40,
      title: 'Show the audit record on the change request page',
      workItemId: WI.RQ11,
      position: 1,
      status: 'completed',
      station: 'done',
      step: { activityType: 'cr_closer', label: 'Close' },
      state: 'done',
      since: minutesAgo(128),
      enteredAt: minutesAgo(300),
      done: {
        merged: true,
        prUrl: 'https://github.com/x/y/pull/40',
        mergeSha: 'a'.repeat(40),
        at: minutesAgo(128),
      },
      areas: {
        declared: ['change-requests'],
        changed: [{ areaId: 'change-requests', files: 9, undeclared: false }],
        unclaimed: 0,
      },
    }),
  ];
}

export function inFlightView(over: Partial<InFlightView> = {}): InFlightView {
  return {
    customerId: CUSTOMER,
    generatedAt: new Date(NOW).toISOString(),
    done: null,
    outage: null,
    unreadable: [],
    items: openItems(),
    workItems: HEADERS,
    repositories: {
      [REPO_MVP]: { id: REPO_MVP, name: 'rogo-mvp', projectId: PROJECT_MVP, hasCodeMap: true },
      [REPO_ADMIN]: {
        id: REPO_ADMIN,
        name: 'rogo-admin',
        projectId: PROJECT_ADMIN,
        hasCodeMap: true,
      },
    },
    projects: {
      [PROJECT_MVP]: { id: PROJECT_MVP, name: 'rogo-mvp' },
      [PROJECT_ADMIN]: { id: PROJECT_ADMIN, name: 'rogo-admin' },
    },
    typical: { code_review_l1: 20 * 60_000 },
    thresholds: { waitLateMs: 24 * 3_600_000, waitOverdueMs: 72 * 3_600_000 },
    ...over,
  };
}

function area(
  id: string,
  name: string,
  parent: string | null = null,
): RepositoryFunctionalAreas['areas'][number] {
  return {
    id,
    name,
    purpose: '',
    features: [],
    // Plan step 2.2 (functional-area-hierarchy): every folder naming it, and its former ids.
    dirs: [id],
    parent,
    depth: parent === null ? 0 : 1,
    crossCutting: false,
    formerly: [],
  };
}

/** The code maps: Orchestration with Workflow under it, and siblings. */
export const TREES: RepositoryFunctionalAreas[] = [
  {
    repositoryId: REPO_MVP,
    repositoryName: 'rogo-mvp',
    hasCodeMap: true,
    areas: [
      area('orchestration', 'Orchestration'),
      area('workflow', 'Workflow', 'orchestration'),
      area('change-requests', 'Change requests'),
      area('deploy', 'Deploy'),
      area('observability', 'Observability'),
    ],
    warnings: [],
    refreshedAt: minutesAgo(10),
  },
  {
    repositoryId: REPO_ADMIN,
    repositoryName: 'rogo-admin',
    hasCodeMap: true,
    areas: [area('landing', 'Landing'), area('projections', 'Projections')],
    warnings: [],
    refreshedAt: minutesAgo(10),
  },
];

// ── The Functional areas view's reads ───────────────────────────────────────

function workItemRef(id: string): AreaWorkItemRef {
  const header = new Map(Object.entries(HEADERS)).get(id);
  if (header === undefined) throw new Error(`no header ${id}`);
  const { displayNumber, kind, title, status } = header;
  return { id, displayNumber, kind, title, status };
}

/** The change requests in flight as the areas answers name them. */
export function changeRequestRefs(): Record<string, AreaChangeRequestRef> {
  return Object.fromEntries(
    openItems().flatMap((item) => {
      if (item.type !== 'change_request') return [];
      const { id, displayNumber, repositoryId, title, state, workItemId } = item;
      const ref: AreaChangeRequestRef = {
        id,
        displayNumber,
        repositoryId,
        title,
        state,
        workItemId,
      };
      return [[id, ref] as const];
    }),
  );
}

const targets = (id: string): AreaTouch => ({ kind: 'work_item', id, how: 'targets' });
const declared = (id: string): AreaTouch => ({ kind: 'change_request', id, how: 'declared' });
const changed = (id: string, files: number, undeclared = false): AreaTouch => ({
  kind: 'change_request',
  id,
  how: 'changed',
  files,
  undeclared,
});

function row(
  id: string,
  name: string,
  touches: AreaTouch[],
  count: number,
  over: Partial<InFlightAreaRow> = {},
): InFlightAreaRow {
  return { id, name, parent: null, depth: 0, crossCutting: false, touches, count, ...over };
}

/**
 * rogo-mvp's code map with the work in flight on it: E-7 targets Orchestration
 * and CR-41 changed it and Workflow under it (and Change requests, not
 * declared); CR-43 declared Workflow; CR-45 changed Deploy; E-19 targets
 * Observability (cross-cutting); CR-48 changed files no area claims.
 */
export function inFlightAreas(over: Partial<InFlightAreas> = {}): InFlightAreas {
  return {
    capabilities: [],
    repositories: [
      { id: REPO_MVP, name: 'rogo-mvp', hasCodeMap: true, count: 7 },
      { id: REPO_ADMIN, name: 'rogo-admin', hasCodeMap: true, count: 1 },
      { id: REPO_SITE, name: 'rogo-site', hasCodeMap: false, count: 0 },
    ],
    repositoryId: REPO_MVP,
    hasCodeMap: true,
    refreshedAt: minutesAgo(10),
    areas: [
      row('orchestration', 'Orchestration', [targets(WI.E7), changed(CR[41], 12)], 3),
      row('workflow', 'Workflow', [changed(CR[41], 4), declared(CR[43])], 2, {
        parent: 'orchestration',
        depth: 1,
      }),
      row('change-requests', 'Change requests', [changed(CR[41], 2, true)], 1),
      row('deploy', 'Deploy', [changed(CR[45], 3)], 1),
      row('observability', 'Observability', [targets(WI.E19)], 1, { crossCutting: true }),
    ],
    unclaimed: [changed(CR[48], 2)],
    workItems: { [WI.E7]: workItemRef(WI.E7), [WI.E19]: workItemRef(WI.E19) },
    changeRequests: changeRequestRefs(),
    ...over,
  };
}

/** What touches Orchestration and Workflow under it. */
export function orchestrationAnswer(over: Partial<InFlightAreaAnswer> = {}): InFlightAreaAnswer {
  return {
    repositoryId: REPO_MVP,
    repositoryName: 'rogo-mvp',
    area: { id: 'orchestration', name: 'Orchestration' },
    path: [{ id: 'orchestration', name: 'Orchestration' }],
    under: [{ id: 'workflow', name: 'Workflow' }],
    targets: [{ id: WI.E7, through: ['orchestration'] }],
    changed: [
      {
        id: CR[41],
        files: [
          { areaId: 'orchestration', files: 12, undeclared: false },
          { areaId: 'workflow', files: 4, undeclared: false },
        ],
      },
    ],
    declared: [{ id: CR[43], through: ['workflow'] }],
    unclaimed: [],
    workItems: { [WI.E7]: workItemRef(WI.E7) },
    changeRequests: changeRequestRefs(),
    ...over,
  };
}

/** What touches the whole of rogo-mvp, files no area claims included. */
export function repositoryAnswer(): InFlightAreaAnswer {
  return orchestrationAnswer({
    area: null,
    path: [],
    under: [],
    targets: [
      { id: WI.E7, through: ['orchestration'] },
      { id: WI.E19, through: ['observability'] },
    ],
    changed: [
      {
        id: CR[41],
        files: [
          { areaId: 'orchestration', files: 12, undeclared: false },
          { areaId: 'workflow', files: 4, undeclared: false },
          { areaId: 'change-requests', files: 2, undeclared: true },
        ],
      },
      { id: CR[45], files: [{ areaId: 'deploy', files: 3, undeclared: false }] },
    ],
    unclaimed: [{ id: CR[48], files: 2 }],
    workItems: { [WI.E7]: workItemRef(WI.E7), [WI.E19]: workItemRef(WI.E19) },
  });
}
