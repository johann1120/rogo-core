// The Dashboard's one read, composed (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6c): a draft raised by its readiness and nothing else changed, grouping
// keys, a change request with no work item, the outage said once, the counts;
// and the service over stub ports — the areas questions, a work item's changed
// areas, another customer's work never seen, the VS Code link per viewer.

import type {
  InFlightChangeRequest,
  InFlightWorkItemHeader,
  SystemStatusReport,
} from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';
import type { IntakeInFlight } from '../../../src/change-requests/core/ports/IntakesInFlight.port.js';
import type { PipelineView } from '../../../src/change-requests/core/ports/PipelineView.port.js';
import {
  type InFlightDeps,
  InFlightNotFoundError,
  InFlightService,
} from '../../../src/dispatch/core/in-flight/InFlightService.js';
import { composeView, countOf, raiseDraft } from '../../../src/dispatch/core/in-flight/view.js';
import { outageOf } from '../../../src/platform/core/health/outage.js';
import { Viewer } from '../../../src/shared/core/domain/access-scope.js';
import type {
  ChangeRequestLinkInFlight,
  WorkItemsInFlight,
} from '../../../src/work-tracking/core/ports/WorkItemsInFlight.port.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const NOW = new Date('2026-09-28T12:00:00.000Z');
const CUSTOMER = '00000000-0000-4000-8000-00000000c001';
const REPO = '00000000-0000-4000-8000-00000000e001';
const PROJECT = '00000000-0000-4000-8000-00000000f001';
const PRODUCT = '00000000-0000-4000-8000-00000000d0a1';
const WI = '00000000-0000-4000-8000-00000000a001';
const CR = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;

function cr(n: number, over: Partial<InFlightChangeRequest> = {}): InFlightChangeRequest {
  return {
    projection: { generation: 0, seq: 1, updatedAt: new Date(0).toISOString() },
    id: CR(n),
    number: n,
    displayNumber: `CR-${String(n)}`,
    repositoryId: REPO,
    title: `Change ${String(n)}`,
    status: 'implementation',
    station: 'build',
    step: { activityType: 'developer', label: 'Develop' },
    stationSteps: [],
    state: 'moving',
    attention: null,
    since: '2026-09-28T11:00:00.000Z',
    enteredAt: '2026-09-28T10:00:00.000Z',
    lastProgressAt: null,
    slow: null,
    history: [],
    holder: null,
    costUsd: null,
    done: null,
    areas: { declared: [], changed: [], unclaimed: 0 },
    basis: {
      briefSha: null,
      baseSha: null,
      createdAt: '2026-09-28T09:00:00.000Z',
      startedAt: null,
    },
    ...over,
  };
}

const draft = (n: number) =>
  cr(n, { status: 'draft', station: 'queued', state: 'queued', since: '2026-09-27T00:00:00.000Z' });

function link(readiness: ChangeRequestLinkInFlight['readiness']): ChangeRequestLinkInFlight {
  return {
    workItemId: WI,
    position: 2,
    after: [CR(1)],
    readiness,
    predecessors: [CR(1)],
    waitsOnWorkItems: [],
    planVersion: null,
    planMoved: [],
  };
}

const header: InFlightWorkItemHeader = {
  id: WI,
  displayNumber: 'EP-3',
  kind: 'epic',
  title: 'An epic',
  status: 'in_progress',
  severity: null,
  projectIds: [PROJECT],
  targets: [],
  plan: { waves: 2, changeRequests: 3 },
};

function status(...failing: { id: string; blocking?: boolean }[]): SystemStatusReport {
  return {
    status: failing.length === 0 ? 'operational' : 'down',
    version: 'test',
    uptimeSeconds: 1,
    checks: [
      { id: 'probe.db', title: 'Database reachable', blocking: true, passed: true, latencyMs: 1 },
      ...failing.map((f) => ({
        id: f.id,
        title: f.id,
        blocking: f.blocking ?? true,
        passed: false,
        detail: `${f.id} failed`,
        fix: { label: 'Fix it', href: '/system-status' },
        latencyMs: 1,
      })),
    ],
  };
}

describe('raiseDraft', () => {
  // Its Start is the change request subject's offer (_plans/next-actions.md 8.1), not the view's.
  it('makes a draft whose turn has come yours', () => {
    const raised = raiseDraft(draft(2), link({ kind: 'ready', since: '2026-09-28T09:00:00.000Z' }));
    expect(raised.state).toBe('yours');
    expect(raised.since).toBe('2026-09-28T09:00:00.000Z');
    expect(raised.attention).toEqual({ kind: 'draft_ready' });
  });

  it('keeps a draft whose turn has come queued while the product owner holds it, naming the hold', () => {
    const raised = raiseDraft(
      draft(2),
      link({ kind: 'ready', since: '2026-09-28T09:00:00.000Z' }),
      '2026-09-28T10:00:00.000Z',
    );
    expect(raised.state).toBe('queued');
    expect(raised.since).toBe('2026-09-28T10:00:00.000Z');
    expect(raised.attention).toEqual({ kind: 'owner_hold', heldAt: '2026-09-28T10:00:00.000Z' });
  });

  it('leaves a held draft that still waits as it waits', () => {
    const raised = raiseDraft(
      draft(3),
      link({
        kind: 'waits',
        on: [{ kind: 'change_request', id: CR(1), displayNumber: 'CR-1', status: 'design' }],
      }),
      '2026-09-28T10:00:00.000Z',
    );
    expect(raised.attention).toBeNull();
    expect(raised.waitsOn).toHaveLength(1);
  });

  it('makes a draft with no work item ready since it was made', () => {
    const raised = raiseDraft(draft(2));
    expect(raised.state).toBe('yours');
    expect(raised.since).toBe(draft(2).enteredAt);
  });

  it('makes a draft stuck when one it comes after ended, since the newest end', () => {
    const raised = raiseDraft(
      draft(3),
      link({
        kind: 'ended',
        by: [
          {
            kind: 'change_request',
            id: CR(1),
            displayNumber: 'CR-1',
            status: 'failed',
            endedAt: '2026-09-28T08:00:00.000Z',
          },
          {
            kind: 'change_request',
            id: CR(2),
            displayNumber: 'CR-2',
            status: 'cancelled',
            endedAt: '2026-09-28T09:30:00.000Z',
          },
        ],
      }),
    );
    expect(raised.state).toBe('stuck');
    expect(raised.since).toBe('2026-09-28T09:30:00.000Z');
    expect(raised.attention?.kind).toBe('after_ended');
  });

  it('leaves a draft that waits queued, naming what it waits for', () => {
    const raised = raiseDraft(
      draft(3),
      link({
        kind: 'waits',
        on: [
          { kind: 'change_request', id: CR(1), displayNumber: 'CR-1', status: 'design' },
          { kind: 'work_item', id: CR(9), displayNumber: 'B-7', status: 'todo' },
        ],
      }),
    );
    expect(raised.state).toBe('queued');
    expect(raised.attention).toBeNull();
    expect(raised.waitsOn).toEqual([
      { kind: 'change_request', id: CR(1), displayNumber: 'CR-1', status: 'design' },
      { kind: 'work_item', id: CR(9), displayNumber: 'B-7', status: 'todo' },
    ]);
  });

  it('changes nothing that is not a draft', () => {
    const stuck = cr(4, { state: 'stuck' });
    expect(raiseDraft(stuck, link({ kind: 'ready', since: NOW.toISOString() }))).toEqual({
      ...stuck,
      waitsOn: [],
    });
  });
});

describe('outageOf', () => {
  it('says nothing when every check passes', () => {
    expect(outageOf(status(), new Map(), NOW)).toBeNull();
  });

  it('prefers a check that holds running work, since it was first seen', () => {
    const since = new Date('2026-09-28T11:50:00.000Z');
    const outage = outageOf(
      status({ id: 'assignments.global' }, { id: 'temporal.worker_queue' }),
      new Map([['temporal.worker_queue', since]]),
      NOW,
    );
    expect(outage).toMatchObject({
      checkId: 'temporal.worker_queue',
      holding: true,
      label: 'no worker',
      since: since.toISOString(),
    });
  });

  it('says a blocking check that holds nothing', () => {
    expect(outageOf(status({ id: 'assignments.global' }), new Map(), NOW)).toMatchObject({
      checkId: 'assignments.global',
      holding: false,
    });
  });

  it('keeps quiet about a failing check that blocks nothing', () => {
    expect(outageOf(status({ id: 'probe.redis', blocking: false }), new Map(), NOW)).toBeNull();
  });
});

const intake: IntakeInFlight = {
  intakeId: '00000000-0000-4000-8000-00000000b001',
  workItemId: WI,
  number: 1,
  status: 'asking',
  state: 'yours',
  since: '2026-09-28T11:30:00.000Z',
  createdAt: '2026-09-28T11:00:00.000Z',
  questionsWaiting: 3,
  proposes: null,
  href: '/work-items/EP-3/intake/1',
};

describe('composeView', () => {
  const view = composeView({
    customerId: CUSTOMER,
    productId: null,
    now: NOW,
    unreadable: [],
    done: null,
    repositories: [{ id: REPO, name: 'sample-repo', projectId: PROJECT, hasCodeMap: true }],
    projects: [{ id: PROJECT, name: 'Project' }],
    changeRequests: [cr(1), draft(2), cr(9)],
    intakes: [intake],
    links: new Map([
      [
        CR(1),
        {
          workItemId: WI,
          position: 1,
          after: [],
          readiness: { kind: 'ready', since: '' },
          predecessors: [],
          waitsOnWorkItems: [],
          planVersion: null,
          planMoved: [],
        },
      ],
      [CR(2), link({ kind: 'ready', since: '2026-09-28T09:00:00.000Z' })],
    ]),
    headers: [header],
    status: status(),
    failingSince: new Map(),
    typical: { developer: 60_000 },
    thresholds: { waitLateMs: 1, waitOverdueMs: 2 },
  });

  it('groups each change request by its work item; one made before stage 2 has none', () => {
    const byId = new Map(view.items.map((item) => [item.id, item]));
    expect(byId.get(CR(1))).toMatchObject({ workItemId: WI, position: 1, after: [] });
    expect(byId.get(CR(2))).toMatchObject({ workItemId: WI, position: 2, state: 'yours' });
    expect(byId.get(CR(9))).toMatchObject({ workItemId: null, position: null, after: [] });
    expect(view.workItems).toEqual({ [WI]: header });
  });

  it('puts intakes at Intake', () => {
    expect(view.items.at(-1)).toMatchObject({ type: 'intake', station: 'intake', state: 'yours' });
  });

  it('counts what waits for you and what is stuck', () => {
    expect(countOf(view)).toEqual({ yours: 1, intakes: 1, stuck: 0, readyToClose: 0 });
  });
});

// ── the service over stub ports ─────────────────────────────────────────────

const OTHER_CUSTOMER = '00000000-0000-4000-8000-00000000c002';
const OTHER_REPO = '00000000-0000-4000-8000-00000000e002';

function deps(over: Partial<InFlightDeps> = {}): InFlightDeps {
  const pipeline: PipelineView = {
    history: () => Promise.resolve({ items: [], nextCursor: null }),
    unreadable: vi.fn(() => Promise.resolve([])),
    inFlight: vi.fn(({ repositoryIds }: { repositoryIds: string[] }) =>
      Promise.resolve(
        [
          cr(1, {
            areas: {
              declared: ['orchestration'],
              changed: [{ areaId: 'scheduler', files: 2, undeclared: false }],
              unclaimed: 1,
            },
          }),
          cr(7, { repositoryId: OTHER_REPO }),
        ].filter((c) => repositoryIds.includes(c.repositoryId)),
      ),
    ),
    states: vi.fn(() => Promise.resolve(new Map())),
    changedAreas: vi.fn((ids: string[]) =>
      Promise.resolve(
        new Map(
          ids.map((id, i) => [
            id,
            {
              repositoryId: REPO,
              areas: {
                declared: [],
                changed: [{ areaId: 'scheduler', files: i + 1, undeclared: i === 0 }],
                unclaimed: 0,
              },
            },
          ]),
        ),
      ),
    ),
    editorLinks: vi.fn(() => Promise.resolve(new Map())),
    typicalTimes: () => ({}),
  };
  const workItems: WorkItemsInFlight = {
    readyToClose: () => Promise.resolve([]),
    headers: () => Promise.resolve([header]),
    links: () => Promise.resolve(new Map()),
    openTargets: () =>
      Promise.resolve([
        {
          workItemId: WI,
          displayNumber: 'EP-3',
          kind: 'epic',
          title: 'An epic',
          status: 'in_progress',
          targets: [{ repositoryId: REPO, functionalAreaId: 'orchestration' }],
          after: [],
        },
      ]),
    changeRequestsOf: (customerId, id) =>
      Promise.resolve(customerId === CUSTOMER && id === WI ? [CR(1), CR(2)] : null),
  };
  return {
    pipeline,
    capabilities: { of: () => Promise.resolve([]) },
    intakes: { open: () => Promise.resolve([]) },
    workItems,
    org: {
      repositoryIdsOf: (customerId) =>
        Promise.resolve([customerId === CUSTOMER ? REPO : OTHER_REPO]),
      repositoriesOfCustomer: (customerId) =>
        Promise.resolve(
          customerId === CUSTOMER
            ? [{ id: REPO, projectId: PROJECT, name: 'sample-repo' }]
            : [{ id: OTHER_REPO, projectId: PROJECT, name: 'other' }],
        ),
      products: () =>
        Promise.resolve([{ id: PRODUCT, projects: [{ id: PROJECT, name: 'Project' }] }]),
    },
    areaMaps: {
      get: (repositoryId) =>
        Promise.resolve(
          repositoryId === REPO
            ? {
                hasCodeMap: true,
                invalid: false,
                hubs: [],
                refreshedAt: NOW.toISOString(),
                areas: [
                  {
                    id: 'orchestration',
                    name: 'Orchestration',
                    parent: null,
                    depth: 0,
                    crossCutting: false,
                    formerly: [],
                  },
                  {
                    id: 'scheduler',
                    name: 'Scheduler',
                    parent: 'orchestration',
                    depth: 1,
                    crossCutting: false,
                    formerly: [],
                  },
                ],
              }
            : null,
        ),
    },
    systemStatus: () => Promise.resolve(status()),
    now: () => NOW,
    settings: { doneWindowMs: 86_400_000, waitLateMs: 1, waitOverdueMs: 2 },
    ...over,
  };
}

describe('InFlightService', () => {
  it('reads only the customer’s repositories, open work only by default', async () => {
    const d = deps();
    const inFlight = vi.spyOn(d.pipeline, 'inFlight');
    const view = await new InFlightService(d).view(CUSTOMER, null, null, EVERYONE);
    expect(view.items.map((item) => item.id)).toEqual([CR(1)]);
    expect(inFlight).toHaveBeenCalledWith({ repositoryIds: [REPO], doneSince: NOW });
  });

  it('asks for what finished in the period when Done asks for it', async () => {
    const d = deps();
    const inFlight = vi.spyOn(d.pipeline, 'inFlight');
    await new InFlightService(d).view(CUSTOMER, '7d', null, EVERYONE);
    expect(inFlight).toHaveBeenCalledWith({
      repositoryIds: [REPO],
      doneSince: new Date(NOW.getTime() - 7 * 86_400_000),
    });
  });

  it('answers a burst of reads with one', async () => {
    const d = deps();
    const inFlight = vi.spyOn(d.pipeline, 'inFlight');
    const service = new InFlightService(d);
    await Promise.all([
      service.view(CUSTOMER, null, null, EVERYONE),
      service.count(CUSTOMER, EVERYONE),
    ]);
    expect(inFlight).toHaveBeenCalledTimes(1);
  });

  it('answers one person’s burst with one read, and never another person with it', async () => {
    const d = deps();
    const inFlight = vi.spyOn(d.pipeline, 'inFlight');
    const service = new InFlightService(d);
    const person = (sub: string) =>
      Viewer.person(sub, { placesWith: () => [{ kind: 'customer', id: CUSTOMER }] });
    await Promise.all([
      service.view(CUSTOMER, null, null, person('ada')),
      service.count(CUSTOMER, person('ada')),
    ]);
    expect(inFlight).toHaveBeenCalledTimes(1);
    await service.view(CUSTOMER, null, null, person('ben'));
    expect(inFlight).toHaveBeenCalledTimes(2);
  });

  it('reads again after a change for the customer, never a view from before it', async () => {
    const d = deps();
    const inFlight = vi.spyOn(d.pipeline, 'inFlight');
    const service = new InFlightService(d);
    await service.view(CUSTOMER, null, null, EVERYONE);
    service.invalidate(OTHER_CUSTOMER);
    await service.count(CUSTOMER, EVERYONE);
    expect(inFlight).toHaveBeenCalledTimes(1);
    service.invalidate(CUSTOMER);
    await service.view(CUSTOMER, null, null, EVERYONE);
    expect(inFlight).toHaveBeenCalledTimes(2);
  });

  it('adds the viewer’s VS Code link to a ticket opened in their own editor', async () => {
    const editor = cr(1, {
      state: 'yours',
      attention: {
        kind: 'ticket_editor',
        ticketId: '00000000-0000-4000-8000-00000000d001',
        activityType: 'solution_architect',
        href: `/change-requests/${CR(1)}?step=solution_architect`,
        editorHref: null,
      },
    });
    const d = deps();
    d.pipeline.inFlight = () => Promise.resolve([editor]);
    d.pipeline.editorLinks = () =>
      Promise.resolve(new Map([['00000000-0000-4000-8000-00000000d001', 'vscode://x']]));
    const view = await new InFlightService(d).view(CUSTOMER, null, { userId: 'u' }, EVERYONE);
    const attention = view.items[0]?.type === 'change_request' ? view.items[0].attention : null;
    expect(attention).toMatchObject({ editorHref: 'vscode://x' });
  });

  it('answers the areas of the first repository with a code map', async () => {
    const areas = await new InFlightService(deps()).areas(
      { customerId: CUSTOMER, done: null },
      EVERYONE,
    );
    expect(areas.repositoryId).toBe(REPO);
    expect(areas.repositories).toEqual([
      { id: REPO, name: 'sample-repo', hasCodeMap: true, count: 2 },
    ]);
    expect(areas.areas.map((a) => [a.id, a.count])).toEqual([
      ['orchestration', 2],
      ['scheduler', 1],
    ]);
    expect(areas.unclaimed).toEqual([
      { kind: 'change_request', id: CR(1), how: 'changed', files: 1 },
    ]);
    expect(Object.values(areas.workItems).map((w) => w.displayNumber)).toEqual(['EP-3']);
    expect(Object.values(areas.changeRequests).map((c) => c.displayNumber)).toEqual(['CR-1']);
  });

  it('answers the question of a parent area, its path and what is under it', async () => {
    const answer = await new InFlightService(deps()).answer(
      {
        customerId: CUSTOMER,
        repositoryId: REPO,
        areaId: 'orchestration',
        done: null,
      },
      EVERYONE,
    );
    expect(answer.path).toEqual([{ id: 'orchestration', name: 'Orchestration' }]);
    expect(answer.under).toEqual([{ id: 'scheduler', name: 'Scheduler' }]);
    expect(answer.targets).toEqual([{ id: WI, through: ['orchestration'] }]);
    expect(answer.changed).toEqual([
      { id: CR(1), files: [{ areaId: 'scheduler', files: 2, undeclared: false }] },
    ]);
    expect(answer.declared).toEqual([]);
  });

  it('refuses a repository that is not the customer’s and an area not in the map', async () => {
    const service = new InFlightService(deps());
    await expect(
      service.answer({ customerId: CUSTOMER, repositoryId: OTHER_REPO, done: null }, EVERYONE),
    ).rejects.toBeInstanceOf(InFlightNotFoundError);
    await expect(
      service.answer(
        { customerId: CUSTOMER, repositoryId: REPO, areaId: 'gone', done: null },
        EVERYONE,
      ),
    ).rejects.toMatchObject({ refreshedAt: NOW.toISOString() });
    await expect(
      service.areas({ customerId: OTHER_CUSTOMER, repositoryId: REPO, done: null }, EVERYONE),
    ).rejects.toBeInstanceOf(InFlightNotFoundError);
  });

  // Step 2.4 (_plans/functional-areas/functional-area-hierarchy.md): a work item keeps the id it
  // was given; a target the map has since renamed or split is read as what it became.
  it('reads a work item’s former target as what it became, a split as every part', async () => {
    const d = deps();
    const tree = await d.areaMaps.get(REPO);
    if (tree === null) throw new Error('the deps map the repository');
    d.areaMaps = {
      get: (id) =>
        Promise.resolve(
          id === REPO
            ? {
                ...tree,
                areas: tree.areas.map((area) => ({
                  ...area,
                  formerly: area.id === 'scheduler' ? ['jobs', 'cron'] : ['cron'],
                })),
              }
            : null,
        ),
    };
    const workItems = d.workItems;
    d.workItems = {
      ...workItems,
      openTargets: async (customerId, doneSince) =>
        (await workItems.openTargets(customerId, doneSince)).map((item) => ({
          ...item,
          targets: [
            { repositoryId: REPO, functionalAreaId: 'jobs' },
            { repositoryId: REPO, functionalAreaId: 'cron' },
            { repositoryId: REPO, functionalAreaId: 'unknown' },
          ],
        })),
    };
    const work = await new InFlightService(d).of(CUSTOMER, EVERYONE);
    expect(work.targets[0]?.targets).toEqual([
      { repositoryId: REPO, functionalAreaId: 'scheduler' },
      { repositoryId: REPO, functionalAreaId: 'orchestration' },
      { repositoryId: REPO, functionalAreaId: 'unknown' },
    ]);
    expect(work.touches.get(`${REPO}:scheduler`)).toContainEqual({
      kind: 'work_item',
      id: WI,
      how: 'targets',
    });
    expect(work.touches.has(`${REPO}:jobs`)).toBe(false);
  });

  // A link may name an id the map has since renamed (step 2.4, a Phase 2 leftover fixed with
  // Phase 5): it answers for what the id became, a split for its first part.
  it('answers the question of a former id as what it became', async () => {
    const d = deps();
    const tree = await d.areaMaps.get(REPO);
    if (tree === null) throw new Error('the deps map the repository');
    d.areaMaps = {
      get: (id) =>
        Promise.resolve(
          id === REPO
            ? {
                ...tree,
                areas: tree.areas.map((area) => ({
                  ...area,
                  formerly: area.id === 'scheduler' ? ['jobs', 'cron'] : ['cron'],
                })),
              }
            : null,
        ),
    };
    const service = new InFlightService(d);
    const renamed = await service.answer(
      {
        customerId: CUSTOMER,
        repositoryId: REPO,
        areaId: 'jobs',
        done: null,
      },
      EVERYONE,
    );
    expect(renamed.area).toEqual({ id: 'scheduler', name: 'Scheduler' });
    expect(renamed.path.map((p) => p.id)).toEqual(['orchestration', 'scheduler']);
    // `cron` was split into both: the first part in the map's order.
    const split = await service.answer(
      {
        customerId: CUSTOMER,
        repositoryId: REPO,
        areaId: 'cron',
        done: null,
      },
      EVERYONE,
    );
    expect(split.area?.id).toBe('orchestration');
    await expect(
      service.answer(
        { customerId: CUSTOMER, repositoryId: REPO, areaId: 'gone', done: null },
        EVERYONE,
      ),
    ).rejects.toBeInstanceOf(InFlightNotFoundError);
  });

  // Step 2.4: a capability member keeps the id it was given; one the map has since renamed or
  // split counts and touches what it became — every part of a split — and is named by the first.
  it('reads a capability member’s former id as what it became, a split as every part', async () => {
    const d = deps();
    const tree = await d.areaMaps.get(REPO);
    if (tree === null) throw new Error('the deps map the repository');
    d.areaMaps = {
      get: (id) =>
        Promise.resolve(
          id === REPO
            ? {
                ...tree,
                areas: tree.areas.map((area) => ({
                  ...area,
                  formerly: area.id === 'scheduler' ? ['jobs', 'cron'] : ['cron'],
                })),
              }
            : null,
        ),
    };
    const CAPABILITY_ID = '00000000-0000-4000-8000-0000000ca901';
    const SPLIT_ID = '00000000-0000-4000-8000-0000000ca902';
    d.capabilities = {
      of: () =>
        Promise.resolve([
          {
            id: CAPABILITY_ID,
            name: 'Jobs',
            members: [{ repositoryId: REPO, functionalAreaId: 'jobs' }],
          },
          {
            id: SPLIT_ID,
            name: 'Cron',
            members: [{ repositoryId: REPO, functionalAreaId: 'cron' }],
          },
        ]),
    };
    const service = new InFlightService(d);
    const areas = await service.areas({ customerId: CUSTOMER, done: null }, EVERYONE);
    const [renamed, split] = areas.capabilities;
    // The stored id is kept; the count and the touches are what it became.
    expect(renamed?.members).toEqual([{ repositoryId: REPO, functionalAreaId: 'jobs' }]);
    expect(renamed?.count).toBe(1);
    expect(renamed?.touches).toEqual([
      {
        kind: 'change_request',
        id: CR(1),
        how: 'changed',
        files: 2,
        undeclared: false,
        repositoryId: REPO,
        functionalAreaId: 'scheduler',
      },
    ]);
    expect(split?.count).toBe(2);
    expect(split?.touches.map((t) => [t.id, t.how, t.functionalAreaId])).toEqual([
      [WI, 'targets', 'orchestration'],
      [CR(1), 'declared', 'orchestration'],
      [CR(1), 'changed', 'scheduler'],
    ]);

    const jobs = await service.answerCapability(
      {
        customerId: CUSTOMER,
        capabilityId: CAPABILITY_ID,
        done: null,
      },
      EVERYONE,
    );
    expect(jobs?.members[0]).toMatchObject({
      functionalAreaId: 'jobs',
      area: { id: 'scheduler', name: 'Scheduler' },
      under: [],
      targets: [{ id: WI, through: ['orchestration'] }],
      changed: [{ id: CR(1), files: [{ areaId: 'scheduler', files: 2, undeclared: false }] }],
      declared: [],
    });
    const cron = await service.answerCapability(
      {
        customerId: CUSTOMER,
        capabilityId: SPLIT_ID,
        done: null,
      },
      EVERYONE,
    );
    // Named by the first part; both answered for, each piece of work once.
    expect(cron?.members[0]).toMatchObject({
      functionalAreaId: 'cron',
      area: { id: 'orchestration', name: 'Orchestration' },
      under: [],
      targets: [{ id: WI, through: ['orchestration'] }],
      changed: [{ id: CR(1), files: [{ areaId: 'scheduler', files: 2, undeclared: false }] }],
      declared: [],
    });
  });

  // Phase 5 (1.7): the Dispatcher's read asks for the completed work whose merge it waits for;
  // the Dashboard's never does.
  it('asks PipelineView for the completed work still waited for only when the Dispatcher asks', async () => {
    const d = deps();
    const asked: Parameters<PipelineView['inFlight']>[0][] = [];
    const pipeline = d.pipeline;
    d.pipeline = {
      ...pipeline,
      inFlight: (input) => {
        asked.push(input);
        return pipeline.inFlight(input);
      },
    };
    const service = new InFlightService(d);
    await service.of(CUSTOMER, EVERYONE, { unmerged: { seen: [CR(9)] } });
    expect(asked.at(-1)?.unmerged).toEqual({ seen: [CR(9)] });
    await service.of(CUSTOMER, EVERYONE);
    expect(asked.at(-1)).not.toHaveProperty('unmerged');
  });

  it('adds up what a work item’s change requests changed, per area', async () => {
    const service = new InFlightService(deps());
    expect(await service.workItemAreas(CUSTOMER, WI, EVERYONE)).toEqual({
      workItemId: WI,
      changed: [{ repositoryId: REPO, areaId: 'scheduler', files: 3, undeclared: false }],
    });
    expect(await service.workItemAreas(OTHER_CUSTOMER, WI, EVERYONE)).toBeNull();
  });
});

// ── a product picked (_plans/customer-product-picker.md, Phase 5) ───────────

function intakeOf(n: number, workItemId: string): IntakeInFlight {
  return { ...intake, intakeId: CR(80 + n), workItemId, number: n };
}

describe('InFlightService — one product of the customer', () => {
  const P1 = '00000000-0000-4000-8000-00000000d0b1';
  const P2 = '00000000-0000-4000-8000-00000000d0b2';
  const F1 = '00000000-0000-4000-8000-00000000f0b1';
  const F2 = '00000000-0000-4000-8000-00000000f0b2';
  const R1 = '00000000-0000-4000-8000-00000000e0b1';
  const R2 = '00000000-0000-4000-8000-00000000e0b2';
  const WI1 = '00000000-0000-4000-8000-00000000a0b1';
  const WI2 = '00000000-0000-4000-8000-00000000a0b2';
  const LOOSE = '00000000-0000-4000-8000-00000000a0b3';
  const CAPABILITY = '00000000-0000-4000-8000-00000000c0b9';
  const MAP = {
    hasCodeMap: true,
    invalid: false,
    hubs: [],
    refreshedAt: NOW.toISOString(),
    areas: [
      { id: 'core', name: 'Core', parent: null, depth: 0, crossCutting: false, formerly: [] },
    ],
  };

  function productDeps(): InFlightDeps {
    const base = deps();
    const projectsOf = new Map([
      [WI1, [F1]],
      [WI2, [F2]],
      [LOOSE, []],
    ]);
    return {
      ...base,
      pipeline: {
        ...base.pipeline,
        inFlight: vi.fn(({ repositoryIds }: { repositoryIds: string[] }) =>
          Promise.resolve(
            [cr(1, { repositoryId: R1 }), cr(2, { repositoryId: R2 })].filter((c) =>
              repositoryIds.includes(c.repositoryId),
            ),
          ),
        ),
      },
      capabilities: {
        of: () =>
          Promise.resolve([
            {
              id: CAPABILITY,
              name: 'Billing',
              members: [
                { repositoryId: R1, functionalAreaId: 'core' },
                { repositoryId: R2, functionalAreaId: 'core' },
              ],
            },
          ]),
      },
      intakes: {
        open: () => Promise.resolve([intakeOf(1, WI1), intakeOf(2, WI2), intakeOf(3, LOOSE)]),
      },
      workItems: {
        ...base.workItems,
        headers: (_customerId, ids) =>
          Promise.resolve(
            ids.map((id) => ({ ...header, id, projectIds: projectsOf.get(id) ?? [] })),
          ),
        openTargets: () =>
          Promise.resolve(
            [
              [WI1, R1],
              [WI2, R2],
            ].map(([workItemId, repositoryId]) => ({
              workItemId: workItemId ?? '',
              displayNumber: `EP-${(workItemId ?? '').slice(-2)}`,
              kind: 'epic' as const,
              title: 'An epic',
              status: 'in_progress' as const,
              targets: [{ repositoryId: repositoryId ?? '', functionalAreaId: 'core' }],
              after: [],
            })),
          ),
      },
      org: {
        repositoryIdsOf: () => Promise.resolve([REPO]),
        repositoriesOfCustomer: () =>
          Promise.resolve([
            { id: R1, projectId: F1, name: 'repo one' },
            { id: R2, projectId: F2, name: 'repo two' },
          ]),
        products: () =>
          Promise.resolve([
            { id: P1, projects: [{ id: F1, name: 'Project one' }] },
            { id: P2, projects: [{ id: F2, name: 'Project two' }] },
          ]),
      },
      areaMaps: { get: (id) => Promise.resolve(id === R1 || id === R2 ? MAP : null) },
    };
  }

  it('reads only the product’s repositories, projects and the intakes of its work items', async () => {
    const d = productDeps();
    const inFlight = vi.spyOn(d.pipeline, 'inFlight');
    const view = await new InFlightService(d).view(CUSTOMER, null, null, EVERYONE, P1);
    expect(view.productId).toBe(P1);
    expect(view.items.map((item) => item.id)).toEqual([CR(1), CR(81)]);
    expect(Object.keys(view.repositories)).toEqual([R1]);
    expect(Object.keys(view.projects)).toEqual([F1]);
    expect(Object.keys(view.workItems)).toEqual([WI1]);
    expect(inFlight).toHaveBeenCalledWith({ repositoryIds: [R1], doneSince: NOW });
  });

  it('reads the whole customer with no product, intakes with no project included', async () => {
    const view = await new InFlightService(productDeps()).view(CUSTOMER, null, null, EVERYONE);
    expect(view.productId).toBeUndefined();
    expect(view.items.map((item) => item.id)).toEqual([CR(1), CR(2), CR(81), CR(82), CR(83)]);
    expect(Object.keys(view.projects)).toEqual([F1, F2]);
  });

  it('leaves out, and does not count, an intake whose work item is gone', async () => {
    const d = productDeps();
    const workItems = d.workItems;
    d.workItems = {
      ...workItems,
      headers: (customerId, ids) =>
        workItems
          .headers(customerId, ids, EVERYONE)
          .then((read) => read.filter((row) => row.id !== WI2)),
    };
    const service = new InFlightService(d);
    const view = await service.view(CUSTOMER, null, null, EVERYONE);
    expect(view.items.map((item) => item.id)).toEqual([CR(1), CR(2), CR(81), CR(83)]);
    expect((await service.count(CUSTOMER, EVERYONE)).intakes).toBe(2);
  });

  it('shows a person with one product the intakes of that product’s work items only', async () => {
    const d = productDeps();
    const scope = {
      placesWith: () => [{ kind: 'product' as const, id: P1 }],
      can: () => Promise.resolve(false),
    };
    d.org = {
      ...d.org,
      products: () => Promise.resolve([{ id: P1, projects: [{ id: F1, name: 'Project one' }] }]),
    };
    const snapshot = await new InFlightService(d).snapshot(
      CUSTOMER,
      Viewer.person('person', scope),
    );
    expect(
      snapshot.items.filter((item) => item.type === 'intake').map((item) => item.workItemId),
    ).toEqual([WI1]);
  });

  it('shows nothing of a product that is not the customer’s', async () => {
    const view = await new InFlightService(productDeps()).view(
      CUSTOMER,
      null,
      null,
      EVERYONE,
      CR(99),
    );
    expect(view.items).toEqual([]);
    expect(view.repositories).toEqual({});
  });

  it('keeps a product’s view and the customer’s apart in the cache; a change drops both', async () => {
    const d = productDeps();
    const inFlight = vi.spyOn(d.pipeline, 'inFlight');
    const service = new InFlightService(d);
    const product = await service.view(CUSTOMER, null, null, EVERYONE, P1);
    const customer = await service.view(CUSTOMER, null, null, EVERYONE);
    expect(product.items).toHaveLength(2);
    expect(customer.items).toHaveLength(5);
    // The nav badge is the customer's, whatever product is picked.
    expect(await service.count(CUSTOMER, EVERYONE)).toEqual(countOf(customer));
    expect(inFlight).toHaveBeenCalledTimes(2);
    service.invalidate(CUSTOMER);
    await service.view(CUSTOMER, null, null, EVERYONE, P1);
    await service.view(CUSTOMER, null, null, EVERYONE);
    expect(inFlight).toHaveBeenCalledTimes(4);
  });

  it('answers the areas of the product’s repositories, falling back from one outside it', async () => {
    const service = new InFlightService(productDeps());
    const areas = await service.areas(
      {
        customerId: CUSTOMER,
        productId: P1,
        repositoryId: R2,
        done: null,
      },
      EVERYONE,
    );
    expect(areas.repositoryId).toBe(R1);
    expect(areas.repositories.map((repo) => repo.id)).toEqual([R1]);
    expect(Object.keys(areas.workItems)).toEqual([WI1]);
    await expect(
      service.areas(
        { customerId: CUSTOMER, productId: P1, repositoryId: OTHER_REPO, done: null },
        EVERYONE,
      ),
    ).rejects.toBeInstanceOf(InFlightNotFoundError);
  });

  it('names a capability’s member in another product’s repository, with nothing touching it', async () => {
    const answer = await new InFlightService(productDeps()).answerCapability(
      {
        customerId: CUSTOMER,
        productId: P1,
        capabilityId: CAPABILITY,
        done: null,
      },
      EVERYONE,
    );
    expect(answer?.members.map((m) => [m.repositoryName, m.targets.length])).toEqual([
      ['repo one', 1],
      ['repo two', 0],
    ]);
  });
});
