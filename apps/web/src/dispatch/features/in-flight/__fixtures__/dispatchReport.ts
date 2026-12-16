// `DispatchReport` fixtures for the Dispatcher's specs (_plans/initiatives-and-epics/
// detailed-design-stage4.md, 7c and 8), on the same customer and work as `inFlightView.ts`:
//
// - Next: CR-52, a draft of B-17 whose turn has come, and B-30, a Bug To Do with nothing before
//   it and no intake;
// - Out of date: CR-41 (started), under which CR-40 landed and two commits outside Rogo, judged
//   to affect its plan; CR-42 (a draft that waits on CR-41), not judged until its turn comes; and
//   CR-44, judged unaffected (folded);
// - Overlaps: CR-41 and CR-43 in Workflow, both started (only Dismiss); CR-48 and CR-52 in Change
//   requests, declared only (Order them);
// - its log: a switch off, a refused start, a start, a switch on.
//
// Held (_plans/functional-areas/functional-area-hierarchy.md, Phase 5), in `heldReport`: CR-52
// held because it meets CR-48 (started) in Change requests, with Allow together and, switched off,
// Start; CR-43, the later-started of CR-41 and CR-43, to pause until CR-41 lands; one live
// permission (`permissionRows`), CR-44 running beside CR-41.
//
// What each finding offers (`offers`, by its key) is built the way the api builds it from what the
// finding proposes (`findingOffers`; _plans/next-actions.md 8.1): its only buttons.
//
// Builders take overrides, so a spec says only what it is about.

import type {
  Acted,
  ActionOffer,
  DispatchChangeRequestRef,
  DispatchJudgement,
  DispatchPermission,
  DispatchPermissionAsk,
  DispatchProposal,
  DispatchReport,
  DispatchWorkItemRef,
  NextItem,
  OutOfDate,
  Overlap,
} from '@rogo/api-schemas';

import { CR, CUSTOMER, minutesAgo, NOW, REPO_ADMIN, REPO_MVP, uid, WI } from './inFlightView';

/** A draft of B-17 whose turn has come, and a Bug with no intake: not on the line's fixture. */
export const DRAFT_52 = uid(252);
export const WI_B30 = uid(130);

export function crRef(
  over: Partial<DispatchChangeRequestRef> & Pick<DispatchChangeRequestRef, 'id' | 'displayNumber'>,
): DispatchChangeRequestRef {
  return {
    kind: 'change_request',
    title: `Change request ${over.displayNumber}`,
    repositoryId: REPO_MVP,
    repositoryName: over.repositoryId === REPO_ADMIN ? 'rogo-admin' : 'rogo-mvp',
    workItemId: null,
    station: 'design',
    state: 'moving',
    started: true,
    ...over,
  };
}

export const REFS = {
  41: crRef({
    id: CR[41],
    displayNumber: 'CR-41',
    title: 'Emit an event at every step boundary',
    workItemId: WI.E7,
    station: 'build',
  }),
  42: crRef({
    id: CR[42],
    displayNumber: 'CR-42',
    title: 'Land each evidence event exactly once',
    repositoryId: REPO_ADMIN,
    workItemId: WI.E7,
    station: 'queued',
    state: 'queued',
    started: false,
  }),
  43: crRef({
    id: CR[43],
    displayNumber: 'CR-43',
    title: 'Keep facts when the worker restarts',
    workItemId: WI.B17,
    station: 'design_review',
    state: 'stuck',
  }),
  44: crRef({
    id: CR[44],
    displayNumber: 'CR-44',
    title: 'Projections over the evidence ledger',
    repositoryId: REPO_ADMIN,
    workItemId: WI.E8,
    station: 'plan_review',
  }),
  48: crRef({
    id: CR[48],
    displayNumber: 'CR-48',
    title: 'Dashboard of work in flight',
    workItemId: WI.E21,
  }),
  52: crRef({
    id: DRAFT_52,
    displayNumber: 'CR-52',
    title: 'Retry a failed evidence write',
    workItemId: WI.B17,
    station: 'queued',
    state: 'queued',
    started: false,
  }),
} as const;

export const B30: DispatchWorkItemRef = {
  kind: 'work_item',
  id: WI_B30,
  displayNumber: 'B-30',
  title: 'Retry does nothing on a failed step',
  workItemKind: 'bug',
};

export function judgement(over: Partial<DispatchJudgement> = {}): DispatchJudgement {
  return {
    id: uid(900),
    status: 'affects',
    reason: 'CR-40 moved the step boundary CR-41’s plan emits its events at.',
    redo: 'plan',
    note: 'Emit at the boundary CR-40 moved.',
    at: minutesAgo(20),
    ...over,
  };
}

/** A draft's Start, as Next proposes it (its work item: through the chain). */
function startProposal(changeRequestId: string, workItemId: string | null = WI.B17) {
  return { kind: 'start' as const, changeRequestId, workItemId };
}

export function nextItems(): NextItem[] {
  return [
    {
      kind: 'ready',
      changeRequest: REFS[52],
      since: minutesAgo(40),
      held: 'switched_off',
      waitsFor: [],
      proposes: startProposal(DRAFT_52),
    },
    {
      kind: 'start_intake',
      workItem: B30,
      since: new Date(NOW).toISOString(),
      proposes: { kind: 'start_intake', workItemDisplay: 'B-30' },
    },
  ];
}

export function outOfDateFindings(): OutOfDate[] {
  return [
    {
      kind: 'landed',
      key: 'landed:cr41:c3',
      changeRequest: REFS[41],
      basis: { kind: 'base', sha: 'b'.repeat(40), at: minutesAgo(190) },
      landed: [
        {
          repositoryId: REPO_MVP,
          sha: 'c1',
          at: minutesAgo(125),
          subject: 'Merge CR-40: Show the audit record on the change request page',
          changeRequest: { id: CR[40], displayNumber: 'CR-40' },
          functionalAreas: [{ functionalAreaId: 'orchestration', files: 3 }],
        },
        {
          repositoryId: REPO_MVP,
          sha: 'c2',
          at: minutesAgo(90),
          subject: 'Rename the workflow signal',
          changeRequest: null,
          functionalAreas: [{ functionalAreaId: 'workflow', files: 1 }],
        },
        {
          repositoryId: REPO_MVP,
          sha: 'c3',
          at: minutesAgo(60),
          subject: 'Log the signal name',
          changeRequest: null,
          functionalAreas: [{ functionalAreaId: 'workflow', files: 1 }],
        },
      ],
      judgement: judgement(),
      proposes: {
        kind: 'redo',
        changeRequestId: CR[41],
        step: 'plan',
        from: uid(900),
        note: null,
      },
    },
    {
      kind: 'landed',
      key: 'landed:cr42:d1',
      changeRequest: REFS[42],
      basis: { kind: 'time', sha: null, at: minutesAgo(190) },
      landed: [
        {
          repositoryId: REPO_ADMIN,
          sha: 'd1',
          at: minutesAgo(70),
          subject: 'Index events by change request',
          changeRequest: null,
          functionalAreas: [{ functionalAreaId: 'projections', files: 2 }],
        },
      ],
      judgement: judgement({
        id: null,
        status: 'waits',
        reason: null,
        redo: null,
        note: null,
        at: null,
      }),
      proposes: { kind: 'edit_brief', changeRequestId: CR[42] },
    },
    {
      kind: 'landed',
      key: 'landed:cr44:e1',
      changeRequest: REFS[44],
      basis: { kind: 'base', sha: 'f'.repeat(40), at: minutesAgo(100) },
      landed: [
        {
          repositoryId: REPO_ADMIN,
          sha: 'e1',
          at: minutesAgo(30),
          subject: 'Bump the Grafana image',
          changeRequest: null,
          functionalAreas: [{ functionalAreaId: 'projections', files: 1 }],
        },
      ],
      judgement: judgement({
        id: uid(901),
        status: 'unaffected',
        reason: 'The image bump changes no projection.',
        redo: null,
        note: null,
      }),
      proposes: {
        kind: 'redo',
        changeRequestId: CR[44],
        step: null,
        from: uid(901),
        note: null,
      },
    },
  ];
}

export function overlapFindings(): Overlap[] {
  return [
    {
      key: `overlap:${CR[41]}:${CR[43]}:workflow~workflow`,
      a: REFS[41],
      b: REFS[43],
      repositoryId: REPO_MVP,
      repositoryName: 'rogo-mvp',
      functionalAreas: [{ a: 'workflow', b: 'workflow' }],
      capability: null,
      strength: 'one_changed',
      proposes: null,
      permission: null,
    },
    {
      key: `overlap:${CR[48]}:${DRAFT_52}:change-requests~change-requests`,
      a: REFS[48],
      b: REFS[52],
      repositoryId: REPO_MVP,
      repositoryName: 'rogo-mvp',
      functionalAreas: [{ a: 'change-requests', b: 'change-requests' }],
      capability: null,
      strength: 'declared',
      proposes: {
        kind: 'order',
        workItemDisplay: 'B-17',
        laterChangeRequestId: DRAFT_52,
        earlierChangeRequestId: CR[48],
      },
      permission: null,
    },
  ];
}

export function actedRows(): Acted[] {
  return [
    {
      id: uid(801),
      kind: 'switched_off',
      changeRequest: null,
      outcome: 'done',
      reason: null,
      by: 'jana@ledgerly',
      at: minutesAgo(9),
    },
    {
      id: uid(803),
      kind: 'start',
      changeRequest: { id: CR[48], displayNumber: 'CR-48' },
      outcome: 'done',
      reason: null,
      by: 'system:dispatcher',
      at: minutesAgo(20),
    },
    {
      id: uid(802),
      kind: 'start',
      changeRequest: { id: CR[46], displayNumber: 'CR-46' },
      outcome: 'refused',
      reason: 'CR-46 was started by someone else first.',
      by: 'system:dispatcher',
      at: minutesAgo(45),
    },
    {
      id: uid(804),
      kind: 'switched_on',
      changeRequest: null,
      outcome: 'done',
      reason: null,
      by: 'jana@ledgerly',
      at: minutesAgo(60),
    },
  ];
}

// ── offers (8.1) ────────────────────────────────────────────────────────────

type Proposed = DispatchProposal | { kind: 'allow_together'; permissions: DispatchPermissionAsk[] };

const q = encodeURIComponent;

function hrefOf(proposal: Proposed): string | null {
  switch (proposal.kind) {
    case 'order': {
      return `/work-items?item=${q(proposal.workItemDisplay)}&act=order&cr=${proposal.laterChangeRequestId}&after=${proposal.earlierChangeRequestId}`;
    }
    case 'redo': {
      const query = new URLSearchParams({ act: 'redo' });
      if (proposal.step !== null) query.set('step', proposal.step);
      if (proposal.from !== null) query.set('from', proposal.from);
      if (proposal.note !== null) query.set('note', proposal.note);
      return `/change-requests/${proposal.changeRequestId}?${query.toString()}`;
    }
    case 'rework_plan': {
      return `/work-items?item=${q(proposal.epicDisplay)}&act=rework`;
    }
    case 'edit_brief': {
      return `/change-requests/${proposal.changeRequestId}?act=edit`;
    }
    case 'edit_functional_areas': {
      return `/change-requests/${proposal.changeRequestId}?act=functional-areas`;
    }
    case 'start_intake': {
      return `/work-items?item=${q(proposal.workItemDisplay)}&act=intake`;
    }
    default: {
      return null;
    }
  }
}

const LABELS: Record<Proposed['kind'], string> = {
  start: 'Start',
  release: 'Release',
  pause: 'Pause it',
  order: 'Order them',
  redo: 'Choose a step to redo',
  rework_plan: 'Rework the plan',
  edit_brief: 'Edit the brief',
  edit_functional_areas: 'Edit its functional areas',
  start_intake: 'Start intake',
  allow_together: 'Allow together',
};

const REDO_LABELS: Record<string, string> = {
  plan: 'Redo the release plan',
  detailed_design: 'Redo the detailed design',
  high_level_design: 'Redo the high-level design',
};

// The api's words (`dispatch/core/next-actions/finding.ts`): the redo names its step, the pause
// the one it pauses until the other lands.
function labelOf(proposal: Proposed, overlap: Overlap | null): string {
  if (proposal.kind === 'redo' && proposal.step !== null)
    return REDO_LABELS[proposal.step] ?? LABELS.redo;
  if (proposal.kind === 'pause' && overlap !== null) {
    const paused = [overlap.a, overlap.b].find((ref) => ref.id === proposal.changeRequestId);
    const other = paused === overlap.a ? overlap.b : overlap.a;
    if (paused !== undefined)
      return `Pause ${paused.displayNumber} until ${other.displayNumber} lands`;
  }
  return LABELS[proposal.kind];
}

/** One finding offer, as the api's finding subject words it. */
export function findingOffer(
  key: string,
  kind: string,
  label: string,
  href: string | null = null,
): ActionOffer {
  const base = {
    subject: { type: 'finding', id: `${CUSTOMER}:${key}`, version: 'v1' },
    kind,
    label,
    meaning: label,
    consequence: { keeps: 'Keeps the work as it is.', drops: null },
    primary: kind !== 'dismiss',
  };
  return href === null
    ? { ...base, mode: 'command' }
    : { ...base, mode: 'navigate', href, external: false };
}

function proposalsOf(
  proposals: readonly (DispatchProposal | null)[],
  permissions: readonly DispatchPermissionAsk[],
): Proposed[] {
  return [
    ...proposals.filter((p): p is DispatchProposal => p !== null),
    ...(permissions.length === 0
      ? []
      : [{ kind: 'allow_together' as const, permissions: [...permissions] }]),
  ];
}

function nextProposals(item: NextItem): Proposed[] {
  switch (item.kind) {
    case 'ready': {
      return proposalsOf(
        [item.proposes],
        item.waitsFor.map((wait) => wait.permission),
      );
    }
    case 'ready_out_of_date': {
      return proposalsOf([item.proposes, item.advice], []);
    }
    case 'ready_to_build': {
      return proposalsOf([item.proposes, item.redo], []);
    }
    case 'ready_overlaps': {
      return proposalsOf([item.proposes], []);
    }
    case 'start_intake': {
      return proposalsOf([item.proposes], []);
    }
  }
}

/** Every finding's offers, by its key: what it proposes, then Not now (but on Next). */
function findingOffers(
  report: Pick<DispatchReport, 'next' | 'outOfDate' | 'overlaps'>,
): Record<string, ActionOffer[]> {
  // [key, what it proposes, its overlap, whether it may be dismissed: Next never is].
  type Row = [string, Proposed[], Overlap | null, boolean];
  const findings: Row[] = [
    ...report.next.map(
      (item): Row => [
        `next:${item.kind === 'start_intake' ? item.workItem.id : item.changeRequest.id}`,
        nextProposals(item),
        null,
        false,
      ],
    ),
    ...report.outOfDate.map(
      (item): Row => [item.key, proposalsOf([item.proposes], []), null, true],
    ),
    ...report.overlaps.map(
      (item): Row => [
        item.key,
        proposalsOf([item.proposes], item.permission === null ? [] : [item.permission]),
        item,
        true,
      ],
    ),
  ];
  return Object.fromEntries(
    findings.map(([key, proposed, overlap, dismissable]) => [
      key,
      [
        ...proposed.map((p) => findingOffer(key, p.kind, labelOf(p, overlap), hrefOf(p))),
        ...(dismissable ? [findingOffer(key, 'dismiss', 'Not now')] : []),
      ],
    ]),
  );
}

export function dispatchReport(over: Partial<DispatchReport> = {}): DispatchReport {
  const report: DispatchReport = {
    customerId: CUSTOMER,
    acts: false,
    evaluatedAt: new Date(NOW).toISOString(),
    next: nextItems(),
    outOfDate: outOfDateFindings(),
    overlaps: overlapFindings(),
    dismissed: 0,
    acted: actedRows(),
    judged: { today: 2, max: 50 },
    ...over,
  };
  return { ...report, offers: over.offers ?? findingOffers(report) };
}

/** Nothing found, nothing done. */
export function emptyReport(over: Partial<DispatchReport> = {}): DispatchReport {
  return dispatchReport({ next: [], outOfDate: [], overlaps: [], acted: [], ...over });
}

// ── held (Phase 5) ──────────────────────────────────────────────────────────

/** Let `later` run beside `earlier`: the permission a finding names. */
function allowPermission(
  earlier: string,
  later: string,
  declared: readonly string[] = ['change-requests'],
): DispatchPermissionAsk {
  return { earlierChangeRequestId: earlier, laterChangeRequestId: later, declared: [...declared] };
}

/** CR-52, its turn come, held: it meets CR-48, started, in Change requests. Off: Start too. */
export function heldNextItem(over: Partial<Extract<NextItem, { kind: 'ready' }>> = {}): NextItem {
  return {
    kind: 'ready',
    changeRequest: REFS[52],
    since: minutesAgo(40),
    held: 'overlap',
    waitsFor: [
      {
        changeRequestId: CR[48],
        ref: REFS[48],
        functionalAreas: ['change-requests'],
        permission: allowPermission(CR[48], DRAFT_52),
      },
    ],
    proposes: startProposal(DRAFT_52),
    ...over,
  };
}

/** The overlaps of `heldReport`: CR-43 to pause until CR-41 lands; CR-52 held by CR-48. */
export function heldOverlaps(): Overlap[] {
  const [started, declared] = overlapFindings();
  if (started === undefined || declared === undefined) throw new Error('fixture');
  return [
    {
      ...started,
      proposes: { kind: 'pause', changeRequestId: CR[43] },
      permission: allowPermission(CR[41], CR[43], ['workflow']),
    },
    { ...declared, permission: allowPermission(CR[48], DRAFT_52) },
  ];
}

/** Switched off: CR-52 held by CR-48 (Start, Allow together); CR-43 to pause. */
export function heldReport(over: Partial<DispatchReport> = {}): DispatchReport {
  const [, intake] = nextItems();
  return dispatchReport({
    next: intake === undefined ? [heldNextItem()] : [heldNextItem(), intake],
    outOfDate: [],
    overlaps: heldOverlaps(),
    ...over,
  });
}

/** One live permission: CR-44 runs beside CR-41. */
export function permissionRows(): DispatchPermission[] {
  return [
    {
      id: uid(701),
      customerId: CUSTOMER,
      repositoryId: REPO_ADMIN,
      earlierChangeRequestId: CR[41],
      laterChangeRequestId: CR[44],
      declaredAtGrant: ['projections'],
      grantedBy: 'jana@ledgerly',
      grantedAt: minutesAgo(30),
    },
  ];
}
