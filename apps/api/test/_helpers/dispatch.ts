// Builders for the Dispatcher's specs (_plans/initiatives-and-epics/detailed-design-stage4.md, 7c
// and 8): hand-built `DispatchFacts` for the rules, which are pure functions of them, and a rig
// that runs the real `DispatchService` over fakes for the judgement, acting and the loop — a
// customer's work as `WorkInFlight` answers it, what landed from a FakeBaseMoves over a compiled
// code map, and the Dispatcher's own FakeDispatchStore.

import type {
  CompiledAreaIndex,
  InFlightChangeRequestItem,
  StationId,
  SystemStatusReport,
  WorkItemKind,
  WorkItemStatus,
} from '@rogo/api-schemas';
import type { LandedCommit } from '../../src/change-requests/core/ports/BaseMoves.port.js';
import {
  type DispatchDeps,
  DispatchService,
  type DispatchSettings,
} from '../../src/dispatch/core/DispatchService.js';
import {
  basisOf,
  type DispatchChangeRequest,
  type DispatchFacts,
  type DispatchWorkItem,
  type Landed,
  progressOf,
  type Readiness,
} from '../../src/dispatch/core/facts/facts.js';
import { areaIndex } from '../../src/dispatch/core/in-flight/area-index.js';
import { FakeDispatchStore } from '../../src/dispatch/core/ports/__fakes__/FakeDispatchStore.js';
import type { CapabilityMapEntry } from '../../src/dispatch/core/ports/CapabilityMap.port.js';
import type {
  StoredJudgement,
  StoredVerdict,
} from '../../src/dispatch/core/ports/DispatchStore.port.js';
import type {
  CustomerWork,
  WorkInFlight,
} from '../../src/dispatch/core/ports/WorkInFlight.port.js';
import { compileAreaIndexFromFiles } from '../../src/governance/core/code-map-driven-governance/area-map.js';
import {
  type AreaTree,
  areaTreeOf,
  type IFunctionalAreaStore,
  type RepositoryAreaMap,
} from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { compileDocumentIndexFromFiles } from '../../src/governance/core/document-driven-governance/compile.js';
import { FakeBaseMoves } from '../../src/shared/core/ports/__fakes__/FakeBaseMoves.js';
import { FakeChangeRequestGateway } from '../../src/shared/core/ports/__fakes__/FakeChangeRequestGateway.js';
import { FakeOrgDirectory } from '../../src/shared/core/ports/__fakes__/FakeOrgDirectory.js';
import { FakeWorkSignal } from '../../src/shared/core/ports/__fakes__/FakeWorkSignal.js';
import type {
  ChangeRequestLinkInFlight,
  OpenTargets,
} from '../../src/work-tracking/core/ports/WorkItemsInFlight.port.js';
import { workItemsWaitedOn } from '../../src/work-tracking/core/work-items/readiness.js';
import { EVERYONE } from './tool-call.js';

export const NOW = new Date('2026-09-29T12:00:00.000Z');
export const CLIENT = '00000000-0000-4000-8000-00000000c000';
export const CUSTOMER = '00000000-0000-4000-8000-00000000c001';
export const OTHER_CUSTOMER = '00000000-0000-4000-8000-00000000c002';
export const PROJECT = '00000000-0000-4000-8000-00000000f001';
export const REPO = '00000000-0000-4000-8000-00000000e001';
// A second repository of the customer, for what a capability joins across two (chunk 10).
export const REPO_B = '00000000-0000-4000-8000-00000000e002';

export const crId = (n: number): string =>
  `00000000-0000-4000-8000-000000001${String(n).padStart(3, '0')}`;
export const wiId = (n: number): string =>
  `00000000-0000-4000-8000-000000002${String(n).padStart(3, '0')}`;
export const sha = (n: number): string => `c0ffee${n.toString(16).padStart(34, '0')}`;

// ── pure facts ──────────────────────────────────────────────────────────────

interface AreaSpec {
  id: string;
  parent?: string;
  crossCutting?: boolean;
  // Ids it was known by (the central list's `formerly`).
  formerly?: string[];
}

export function areaTree(
  areas: AreaSpec[],
  hasCodeMap = true,
  over: Partial<Pick<AreaTree, 'invalid' | 'hubs'>> = {},
): AreaTree {
  return {
    areas: areas.map((area) => ({
      id: area.id,
      name: area.id,
      parent: area.parent ?? null,
      depth: area.parent === undefined ? 0 : 1,
      crossCutting: area.crossCutting ?? false,
      formerly: area.formerly ?? [],
    })),
    hasCodeMap,
    invalid: over.invalid ?? false,
    hubs: over.hubs ?? [],
    refreshedAt: NOW.toISOString(),
  };
}

// `payments` with `refunds` under it; `ledger` and `catalog` beside it; `shared` cut across.
export const TREE = areaTree([
  { id: 'payments' },
  { id: 'refunds', parent: 'payments' },
  { id: 'ledger' },
  { id: 'catalog' },
  { id: 'shared', crossCutting: true },
]);

export interface CrSpec {
  started?: boolean;
  // A draft its start has claimed: started work, not running (Phase 5, 1.13).
  claimed?: boolean;
  // Changed functional areas every file of which is on the hub list.
  viaHubsOnly?: string[];
  station?: StationId;
  readiness?: Readiness;
  readySince?: string;
  workItemId?: string | null;
  repositoryId?: string;
  declared?: string[];
  // Where its detailed design lands (10, "Designed areas").
  designed?: string[];
  // The files its work touches (_plans/dispatcher-keeps-work-moving.md, 6.2): null (the default)
  // for unknown.
  files?: DispatchChangeRequest['files'];
  changed?: Record<string, number>;
  predecessors?: string[];
  // Earlier work items with no change request yet that it waits on.
  waitsOnWorkItems?: string[];
  basis?: Partial<DispatchChangeRequest['basis']>;
  planMoved?: { version: number; what: string }[];
  // Frozen before the design split (07): its design is one step.
  preDesignSplit?: boolean;
  // Its triage's depth skips the detailed design (design-levels-adoption 9.4).
  detailedDesignSkipped?: boolean;
  // Its stop point (10): null (the default) for none.
  stop?: DispatchChangeRequest['stop'];
}

// A change request as the rules read it: a draft whose turn has come unless told otherwise.
export function dcr(n: number, spec: CrSpec = {}): DispatchChangeRequest {
  const claimed = spec.claimed ?? false;
  const started = (spec.started ?? false) || claimed;
  const running = started && !claimed;
  const station = spec.station ?? (running ? 'build' : 'queued');
  return {
    ref: {
      kind: 'change_request',
      id: crId(n),
      displayNumber: `CR-${String(n)}`,
      title: `Change ${String(n)}`,
      repositoryId: spec.repositoryId ?? REPO,
      repositoryName: 'shop',
      workItemId: spec.workItemId ?? null,
      station,
      state: running ? 'moving' : 'queued',
      started,
    },
    claimed,
    preDesignSplit: spec.preDesignSplit ?? false,
    detailedDesignSkipped: spec.detailedDesignSkipped ?? false,
    stop: spec.stop ?? null,
    readiness: started ? null : (spec.readiness ?? 'ready'),
    readySince: started ? null : (spec.readySince ?? '2026-09-29T10:00:00.000Z'),
    declared: spec.declared ?? [],
    designed: spec.designed ?? [],
    files: spec.files ?? null,
    changed: Object.entries(spec.changed ?? {}).map(([functionalAreaId, files]) => ({
      functionalAreaId,
      files,
      viaHubsOnly: spec.viaHubsOnly?.includes(functionalAreaId) ?? false,
    })),
    predecessors: spec.predecessors ?? [],
    waitsOnWorkItems: spec.waitsOnWorkItems ?? [],
    basis: {
      briefSha: null,
      baseSha: null,
      createdAt: '2026-09-29T08:00:00.000Z',
      startedAt: null,
      ...spec.basis,
    },
    planMoved: spec.planMoved ?? [],
    progress: progressOf(station),
  };
}

export interface WorkItemSpec {
  kind?: WorkItemKind;
  number?: number;
  status?: WorkItemStatus;
  targets?: string[];
  after?: string[];
  hasOpenChangeRequest?: boolean;
  hasIntake?: boolean;
}

const PREFIX: ReadonlyMap<WorkItemKind, string> = new Map([
  ['initiative', 'I'],
  ['epic', 'E'],
  ['request', 'RQ'],
  ['bug', 'B'],
  ['tech_debt', 'TD'],
]);

export function dwi(n: number, spec: WorkItemSpec = {}): DispatchWorkItem {
  const kind = spec.kind ?? 'request';
  const displayNumber = `${PREFIX.get(kind) ?? ''}-${String(spec.number ?? n)}`;
  return {
    ref: {
      kind: 'work_item',
      id: wiId(n),
      displayNumber,
      title: `Item ${String(n)}`,
      workItemKind: kind,
    },
    target: {
      workItemId: wiId(n),
      displayNumber,
      kind,
      title: `Item ${String(n)}`,
      status: spec.status ?? 'todo',
      targets: (spec.targets ?? []).map((functionalAreaId) => ({
        repositoryId: REPO,
        functionalAreaId,
      })),
      after: spec.after ?? [],
    },
    hasOpenChangeRequest: spec.hasOpenChangeRequest ?? false,
    hasIntake: spec.hasIntake ?? false,
  };
}

// What open work touches each functional area, through the functional area index the in-flight
// view builds it with.
export function touchesOf(
  crs: readonly DispatchChangeRequest[],
  items: readonly DispatchWorkItem[] = [],
): DispatchFacts['touches'] {
  return areaIndex(
    items.map((item) => item.target),
    crs.map((cr) => ({
      id: cr.ref.id,
      repositoryId: cr.ref.repositoryId,
      areas: {
        declared: cr.declared,
        changed: cr.changed.map((c) => ({
          areaId: c.functionalAreaId,
          files: c.files,
          undeclared: false,
        })),
        unclaimed: 0,
      },
    })),
  ).touches;
}

export function landedCommit(
  n: number,
  areas: Record<string, number>,
  options: { changeRequestId?: string | null; at?: string; subject?: string } = {},
): LandedCommit {
  return {
    sha: sha(n),
    at: options.at ?? `2026-09-29T09:${String(n).padStart(2, '0')}:00.000Z`,
    subject: options.subject ?? `commit ${String(n)}`,
    author: { name: 'Seed', email: 'seed@example.com' },
    changeRequestId: options.changeRequestId ?? null,
    functionalAreas: Object.entries(areas).map(([functionalAreaId, files]) => ({
      functionalAreaId,
      files,
    })),
    unclaimed: 0,
    paths: [],
  };
}

export function landedSince(cr: DispatchChangeRequest, commits: LandedCommit[]): Landed {
  return { basis: basisOf(cr), result: { head: commits.at(-1)?.sha ?? sha(0), commits } };
}

export function stored(
  cr: DispatchChangeRequest,
  headSha: string,
  verdict: StoredVerdict,
  sinceKey: string,
  over: Partial<StoredJudgement> = {},
): StoredJudgement {
  return {
    id: '00000000-0000-4000-8000-00000000d001',
    customerId: CUSTOMER,
    changeRequestId: cr.ref.id,
    sinceKey,
    headSha,
    verdict,
    reason: `Judged ${verdict}.`,
    redo: verdict === 'affects' ? 'detailed_design' : null,
    note: null,
    askId: null,
    attempts: 1,
    createdAt: NOW,
    ...over,
  };
}

export function dispatchFacts(over: Partial<DispatchFacts> = {}): DispatchFacts {
  const changeRequests = over.changeRequests ?? [];
  const workItems = over.workItems ?? [];
  return {
    now: NOW,
    customerId: CUSTOMER,
    changeRequests,
    unmerged: [],
    permissions: [],
    workItems,
    touches: touchesOf(changeRequests, workItems),
    trees: new Map([[REPO, TREE]]),
    landed: new Map(),
    judgements: new Map(),
    dismissed: new Set(),
    judged: { today: 0, max: 50 },
    names: new Map(),
    capabilities: [],
    repositorySettings: new Map(
      [
        ...new Set([...changeRequests, ...(over.unmerged ?? [])].map((cr) => cr.ref.repositoryId)),
      ].map((id) => [
        id,
        { decision: 'hold' as const, stopAfter: 'none' as const, maxImplementing: 1 },
      ]),
    ),
    ...over,
  };
}

// ── a compiled code map ─────────────────────────────────────────────────────

function doc(id: string, extra: string): string {
  return `---\nid: ${id}\ntitle: ${id}\ndescription: A document.\nkind: reference\nstatus: active\nconcerns: [correctness]\n${extra}\n---\nBody.\n`;
}

// `payments` with `refunds` under it, and `ledger` beside it; a root file is no area's. Its
// `_rogo/` documents instruct the Dispatcher's judgement (`change_impact`) per area.
export const CODE_MAP: ReadonlyMap<string, string> = new Map([
  ['payments/_rogo/policy.yaml', 'functionalArea: payments\nname: Payments\npurpose: Money in.\n'],
  [
    'payments/refunds/_rogo/policy.yaml',
    'functionalArea: refunds\nname: Refunds\npurpose: Money back.\nparent: payments\n',
  ],
  ['ledger/_rogo/policy.yaml', 'functionalArea: ledger\nname: Ledger\npurpose: The books.\n'],
  [
    '_rogo/payments-impact.md',
    doc(
      'payments-impact',
      'activities:\n  change_impact: A change to refund rules affects every open payments change.\nfunctionalAreas: [payments]',
    ),
  ],
  [
    '_rogo/ledger-impact.md',
    doc(
      'ledger-impact',
      'activities:\n  change_impact: Ledger postings never affect payments.\nfunctionalAreas: [ledger]',
    ),
  ],
  ['_rogo/aids.md', doc('aids', 'activities:\n  similar_work: For the similar-work aid only.')],
]);

// The second repository's: `billing` and `tax`.
export const CODE_MAP_B: ReadonlyMap<string, string> = new Map([
  ['billing/_rogo/policy.yaml', 'functionalArea: billing\nname: Billing\npurpose: Invoices.\n'],
  ['tax/_rogo/policy.yaml', 'functionalArea: tax\nname: Tax\npurpose: VAT.\n'],
]);

export async function codeMap(
  repositoryId = REPO,
  files: ReadonlyMap<string, string> = CODE_MAP,
): Promise<RepositoryAreaMap> {
  const paths = [...files.keys()];
  const read = (p: string) => Promise.resolve(files.get(p) ?? null);
  return {
    repositoryId,
    index: await compileAreaIndexFromFiles(paths, read),
    documents: await compileDocumentIndexFromFiles(paths, read),
    headSha: null,
    refreshedAt: NOW,
  };
}

// The functional area store, answering one map per repository.
export function areaStoreOf(maps: ReadonlyMap<string, RepositoryAreaMap>): IFunctionalAreaStore {
  return {
    get: (id) => Promise.resolve(maps.get(id) ?? null),
    refresh: (id) => Promise.resolve(maps.get(id) ?? null),
    refreshAll: () => Promise.resolve(),
  };
}

// ── the service over fakes ──────────────────────────────────────────────────

export function operational(): SystemStatusReport {
  return {
    status: 'operational',
    version: 'test',
    uptimeSeconds: 1,
    checks: [
      { id: 'probe.db', title: 'Database reachable', blocking: true, passed: true, latencyMs: 1 },
    ],
  };
}

// The worker is gone: nothing blocks, so the status is only degraded, yet running work is held.
export function workerGone(): SystemStatusReport {
  return {
    status: 'degraded',
    version: 'test',
    uptimeSeconds: 1,
    checks: [
      { id: 'probe.db', title: 'Database reachable', blocking: true, passed: true, latencyMs: 1 },
      {
        id: 'temporal.worker_queue',
        title: 'A worker polls the queue',
        blocking: false,
        passed: false,
        latencyMs: 1,
      },
    ],
  };
}

export interface RigCr {
  stop?: InFlightChangeRequestItem['stop'];
  n: number;
  id: string;
  repositoryId: string;
  status: InFlightChangeRequestItem['status'];
  workItemId: string | null;
  declared: string[];
  changed: { areaId: string; files: number }[];
  // Where its detailed design lands, as the in-flight view reads it (10, "Designed areas").
  // Absent: it has no detailed design.
  designed?: string[];
  readiness: ChangeRequestLinkInFlight['readiness'] | null;
  predecessors: string[];
  basis: InFlightChangeRequestItem['basis'];
  // A draft its start has claimed (Phase 5, 1.13).
  claimed: boolean;
  // Once completed, as its closer recorded it: merged, or integrated with its PR open. Null: the
  // closer integrated nothing (nothing waits for it).
  done: { merged: boolean; prUrl: string | null; mergeSha: string | null } | null;
  // Its in-flight state when a spec sets one (`stuck`, …); absent: placed by its status.
  state?: InFlightChangeRequestItem['state'];
}

export interface Rig {
  service: DispatchService;
  deps: DispatchDeps;
  store: FakeDispatchStore;
  baseMoves: FakeBaseMoves;
  gateway: FakeChangeRequestGateway;
  signal: FakeWorkSignal;
  org: FakeOrgDirectory;
  crs: RigCr[];
  targets: OpenTargets[];
  // The customer's capabilities (chunk 10), as the CapabilityMap answers them.
  capabilities: CapabilityMapEntry[];
  status: { report: SystemStatusReport };
  // How many times the customer's work was read.
  reads: { count: number };
  // Its sha: the repository's first commit, before every change request was written.
  init: string;
  // A change request of the customer's repository: a draft whose turn has come unless told
  // otherwise, judged from its creation time unless its basis is given.
  cr(
    n: number,
    spec?: Partial<Omit<RigCr, 'n' | 'id' | 'basis'>> & { basis?: Partial<RigCr['basis']> },
  ): RigCr;
}

// The station each status places a rig change request at; any other status is in design.
const STATION_OF_STATUS = new Map<
  InFlightChangeRequestItem['status'],
  InFlightChangeRequestItem['station']
>([
  ['draft', 'queued'],
  ['completed', 'done'],
  ['implementation', 'build'],
  ['final_review', 'final_review'],
  ['planning', 'plan'],
  ['plan_review', 'plan_review'],
  ['design_review', 'design_review'],
]);

// An item of the in-flight view for a rig change request, placed by its status.
function itemOf(cr: RigCr, status: InFlightChangeRequestItem['status']): InFlightChangeRequestItem {
  const draft = status === 'draft';
  const completed = status === 'completed';
  const station = STATION_OF_STATUS.get(status) ?? 'design';
  let state: InFlightChangeRequestItem['state'] = 'moving';
  if (draft) state = 'queued';
  else if (completed) state = 'done';
  if (cr.state !== undefined) state = cr.state;
  return {
    projection: { generation: 0, seq: 1, updatedAt: new Date(0).toISOString() },
    type: 'change_request',
    id: cr.id,
    number: cr.n,
    displayNumber: `CR-${String(cr.n)}`,
    repositoryId: cr.repositoryId,
    title: `Change ${String(cr.n)}`,
    status,
    ...(cr.stop !== undefined && { stop: cr.stop }),
    ...(draft && cr.claimed && { claimed: true as const }),
    station,
    step: { activityType: draft ? null : 'solution_architect', label: draft ? 'Queued' : 'Design' },
    stationSteps: [],
    state,
    attention: null,
    since: cr.basis.createdAt,
    enteredAt: cr.basis.createdAt,
    lastProgressAt: null,
    slow: null,
    history: [],
    holder: null,
    costUsd: null,
    done: completed && cr.done !== null ? { ...cr.done, at: '2026-09-29T11:00:00.000Z' } : null,
    areas: {
      declared: cr.declared,
      changed: cr.changed.map((c) => ({ ...c, undeclared: false })),
      unclaimed: 0,
      ...(cr.designed !== undefined && { designed: cr.designed }),
    },
    basis: cr.basis,
    workItemId: cr.workItemId,
    position: cr.workItemId === null ? null : 1,
    after: cr.predecessors,
    waitsOn: [],
  };
}

export async function dispatchRig(
  options: {
    settings?: Partial<DispatchSettings>;
    now?: () => Date;
    withActingLock?: DispatchDeps['withActingLock'];
    control?: DispatchDeps['control'];
    nextToRun?: DispatchDeps['nextToRun'];
    unblock?: DispatchDeps['unblock'];
    recordStall?: DispatchDeps['recordStall'];
    notifyStall?: DispatchDeps['notifyStall'];
  } = {},
): Promise<Rig> {
  const now = options.now ?? (() => new Date());
  const map = await codeMap();
  const index: CompiledAreaIndex = map.index;
  const baseMoves = new FakeBaseMoves(now);
  const init = baseMoves.addRepository(REPO, {
    index,
    at: new Date('2026-01-01T00:00:00.000Z'),
    files: ['README.md'],
  });
  const mapB = await codeMap(REPO_B, CODE_MAP_B);
  baseMoves.addRepository(REPO_B, {
    index: mapB.index,
    at: new Date('2026-01-01T00:00:00.000Z'),
    files: ['README.md'],
  });
  const gateway = new FakeChangeRequestGateway();
  const store = new FakeDispatchStore();
  const signal = new FakeWorkSignal();
  const org = new FakeOrgDirectory({
    clients: [{ id: CLIENT, name: 'Shyfox' }],
    customers: [
      { id: CUSTOMER, clientId: CLIENT, name: 'Shop' },
      { id: OTHER_CUSTOMER, clientId: CLIENT, name: 'Elsewhere' },
    ],
    products: [
      {
        id: '00000000-0000-4000-8000-00000000f000',
        customerId: CUSTOMER,
        name: 'Shop',
        projects: [
          { id: PROJECT, productId: '00000000-0000-4000-8000-00000000f000', name: 'Shop' },
        ],
      },
    ],
    repositories: [
      { id: REPO, projectId: PROJECT, name: 'shop', defaultBranch: 'main' },
      { id: REPO_B, projectId: PROJECT, name: 'books', defaultBranch: 'main' },
    ],
  });
  const crs: RigCr[] = [];
  const targets: OpenTargets[] = [];
  const capabilities: CapabilityMapEntry[] = [];
  const status = { report: operational() };
  const reads = { count: 0 };
  const trees = new Map([
    [REPO, areaTreeOf(map)],
    [REPO_B, areaTreeOf(mapB)],
  ]);

  // As `InFlightService.of` answers it: completed ones only when the Dispatcher waits for their
  // merge — integrated by their closer, merged by none, not seen.
  const work: WorkInFlight = {
    async of(customerId, _viewer, options = {}): Promise<CustomerWork> {
      reads.count += 1;
      const mine = customerId === CUSTOMER ? crs : [];
      const summaries = new Map(
        (
          await gateway.summaries(
            mine.map((cr) => cr.id),
            EVERYONE,
          )
        ).map((s) => [s.id, s]),
      );
      const waited = (cr: RigCr): boolean =>
        options.unmerged !== undefined &&
        cr.done !== null &&
        !cr.done.merged &&
        !options.unmerged.seen.includes(cr.id);
      const items = mine
        .map((cr) => itemOf(cr, summaries.get(cr.id)?.status ?? cr.status))
        .filter((item) => {
          if (item.status === 'cancelled') return false;
          if (item.status !== 'completed') return true;
          const cr = mine.find((c) => c.id === item.id);
          return cr !== undefined && waited(cr);
        });
      const links = new Map<string, ChangeRequestLinkInFlight>();
      for (const cr of mine) {
        if (cr.workItemId === null || cr.readiness === null) continue;
        links.set(cr.id, {
          workItemId: cr.workItemId,
          position: 1,
          after: cr.predecessors,
          readiness: cr.readiness,
          predecessors: cr.predecessors,
          waitsOnWorkItems: workItemsWaitedOn(cr.readiness),
          planVersion: null,
          planMoved: [],
        });
      }
      const mineTargets = customerId === CUSTOMER ? targets : [];
      return {
        customerId,
        view: {
          customerId,
          generatedAt: now().toISOString(),
          done: null,
          outage: null,
          unreadable: [],
          items,
          workItems: {},
          repositories:
            customerId === CUSTOMER
              ? {
                  [REPO]: { id: REPO, name: 'shop', projectId: PROJECT, hasCodeMap: true },
                  [REPO_B]: { id: REPO_B, name: 'books', projectId: PROJECT, hasCodeMap: true },
                }
              : {},
          projects: {},
          typical: {},
          thresholds: { waitLateMs: 1, waitOverdueMs: 2 },
        },
        links,
        targets: mineTargets,
        touches: areaIndex(mineTargets, items).touches,
        trees: customerId === CUSTOMER ? trees : new Map(),
        status: status.report,
      };
    },
  };

  const deps: DispatchDeps = {
    repositorySettings: () =>
      Promise.resolve({ decision: 'hold', stopAfter: 'none', maxImplementing: 1 }),
    work,
    baseMoves,
    capabilities: {
      of: (customerId) => Promise.resolve(customerId === CUSTOMER ? capabilities : []),
    },
    store,
    gateway,
    org,
    signal,
    starter: { startLinked: (id, { by }) => gateway.start(id, { by }) },
    ...(options.control !== undefined && { control: options.control }),
    ...(options.nextToRun !== undefined && { nextToRun: options.nextToRun }),
    ...(options.unblock !== undefined && { unblock: options.unblock }),
    ...(options.recordStall !== undefined && { recordStall: options.recordStall }),
    ...(options.notifyStall !== undefined && { notifyStall: options.notifyStall }),
    withActingLock: options.withActingLock ?? ((_customerId, act) => act()),
    now,
    settings: {
      judgeMaxPerDay: 50,
      judgeRetryMs: 15 * 60 * 1000,
      maxStartsPerHour: 10,
      actedWindowMs: 24 * 60 * 60 * 1000,
      checkFetchMs: 5000,
      fetchMs: 60_000,
      ...options.settings,
    },
    warn: () => {
      // A spec reads what the store kept.
    },
  };

  const rig: Rig = {
    service: new DispatchService(deps),
    deps,
    store,
    baseMoves,
    gateway,
    signal,
    org,
    crs,
    targets,
    capabilities,
    status,
    reads,
    init,
    cr(n, spec = {}) {
      const cr: RigCr = {
        n,
        id: crId(n),
        repositoryId: spec.repositoryId ?? REPO,
        status: spec.status ?? 'draft',
        workItemId: spec.workItemId ?? wiId(1),
        declared: spec.declared ?? ['payments'],
        changed: spec.changed ?? [],
        ...(spec.designed !== undefined && { designed: spec.designed }),
        readiness:
          spec.readiness === undefined
            ? { kind: 'ready', since: '2026-09-29T10:00:00.000Z' }
            : spec.readiness,
        predecessors: spec.predecessors ?? [],
        basis: {
          briefSha: null,
          baseSha: null,
          createdAt: '2026-06-01T00:00:00.000Z',
          startedAt: null,
          ...spec.basis,
        },
        claimed: spec.claimed ?? false,
        done: spec.done ?? null,
        ...(spec.stop !== undefined && { stop: spec.stop }),
      };
      crs.push(cr);
      gateway.seed({
        id: cr.id,
        number: n,
        repositoryId: cr.repositoryId,
        title: `Change ${String(n)}`,
        status: cr.status,
      });
      return cr;
    },
  };
  return rig;
}
