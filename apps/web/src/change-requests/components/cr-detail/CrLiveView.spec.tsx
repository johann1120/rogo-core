// @vitest-environment jsdom
// Phase 10 — the CR page says when the workflow is stuck (one sentence, the
// api's own) and greys every control but Delete; a gate that passed on
// exhaustion gets its banner under the control bar; a parked one does not.

import { workflowStuckSentence } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubApi } from '../../../../test/test-kit/stub-api';
import {
  activityStep,
  changeRequest,
  childStep,
  definition,
  gateExhaustion,
  gateStep,
  phase,
  record,
  snapshot,
  ticket,
} from '../../../shared/lib/__fixtures__/snapshot';
import { CrLiveView } from './CrLiveView';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

vi.mock('../../../shared/lib/socketClient', () => {
  const socket = {
    connected: false,
    connect: vi.fn(),
    emit: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    onAny: vi.fn(),
    offAny: vi.fn(),
  };
  return { getSocket: () => socket };
});

vi.mock('../../../platform/lib/clientTelemetry', () => ({ reportClientEvent: vi.fn() }));

// An open ticket mounts the session panel, which starts its session on mount. Unstubbed, that is
// a real fetch whose rejection lands after the test has torn jsdom down ("window is not defined").
vi.mock('../../../agent-execution/lib/agentSessionClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../agent-execution/lib/agentSessionClient')>()),
  startSession: vi.fn(() => Promise.resolve({ correlationId: 'corr_test' })),
  getSessionEvents: vi.fn(() => Promise.resolve({ events: [], cursor: 0, hasMore: false })),
}));

function view(over: Parameters<typeof snapshot>[0]) {
  return (
    <CrLiveView
      snapshot={snapshot({
        changeRequest: changeRequest({ status: 'design' }),
        ...over,
      })}
      accessToken="t"
      apiUrl="http://api.test"
      executionData={null}
    />
  );
}

function button(name: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>('button', { name });
}

// The header's More menu (`CrMoreActions`), opened, and its item by label.
function moreItem(label: string): HTMLButtonElement | undefined {
  const more = screen.getByTestId('cr-more-actions');
  if (more.getAttribute('aria-expanded') !== 'true') fireEvent.click(more);
  return screen
    .queryAllByRole<HTMLButtonElement>('menuitem')
    .find((i) => i.querySelector('span > span')?.textContent === label);
}

describe('CrLiveView — Phase 10', () => {
  beforeEach(() => {
    // jsdom under vitest hands out a localStorage without a working
    // getItem; the view only reads a remembered step view from it.
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows the stuck banner with the shared sentence and greys every control but Delete', () => {
    const health = { stuck: true, attempt: 4, reason: 'nondeterminism at step 3' };
    render(view({ health }));
    expect(screen.getByTestId('workflow-stuck-banner').textContent).toBe(
      workflowStuckSentence(health),
    );
    expect(button('Pause').disabled).toBe(true);
    expect(button('Pause').title).toContain('stuck');
    expect(button('Cancel').disabled).toBe(true);
    expect(moreItem('Delete')?.disabled).toBe(false);
  });

  it('a healthy workflow has no stuck banner and live controls', () => {
    render(view({ health: { stuck: false, attempt: 1, reason: null } }));
    expect(screen.queryByTestId('workflow-stuck-banner')).toBeNull();
    expect(button('Pause').disabled).toBe(false);
    expect(button('Cancel').disabled).toBe(false);
  });

  it('a passed exhaustion gets a banner under the control bar; a park does not', () => {
    const definition = {
      ...snapshot().workflowDefinition,
      steps: [gateStep({ config: { ...gateStep().config, label: 'Design gate' } })],
    };
    const { unmount } = render(
      view({
        workflowDefinition: definition,
        gateExhaustions: [
          gateExhaustion({ accumulated: ['[cycle 2][design_review] no rollback plan'] }),
        ],
      }),
    );
    const banner = screen.getByTestId('gate-exhausted-banner');
    expect(banner.textContent).toContain(
      'Design gate did not approve — proceeding under minimal-depth policy',
    );
    expect(banner.textContent).toContain('[cycle 2][design_review] no rollback plan');
    unmount();

    render(
      view({
        workflowDefinition: definition,
        gateExhaustions: [gateExhaustion({ passed: false })],
      }),
    );
    expect(screen.queryByTestId('gate-exhausted-banner')).toBeNull();
  });
});

// A submitted design record, with or without its high-level design (high-level-design 8.1).
function design(highLevel?: unknown) {
  return record({
    id: 'rec-design',
    activityType: 'solution_architect',
    outputData: {
      payload: {
        components: [{ key: 'P1', name: 'Formatter', change: 'modified' }],
        ...(highLevel !== undefined && { highLevel }),
      },
    },
  });
}

// activity-cards-rework Phase 1 — the header is the same facts, ranked:
// one primary line, one muted secondary line inside the sticky block, and
// the rest behind "details". Nothing the old header showed is gone.
describe('CrLiveView — header', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const cr = changeRequest({
    status: 'completed',
    slug: 'refresh-readme-status-stamp',
    featureBranchName: 'feature/cr-1-refresh-readme-status-stamp',
    worktreePath: '/wt/rogo-mvp-test/worktrees/cr-1',
  });
  const closer = record({
    activityType: 'cr_closer',
    outputData: { merged: false, prUrl: 'https://github.com/x/y/pull/12', mergeSha: null },
  });

  it('primary line: number, title, status word, live dot and the More menu on one line', () => {
    render(view({ changeRequest: cr, crActivityRecords: [closer] }));
    const header = screen.getByTestId('cr-header');
    expect(header.textContent).toContain('CR-1');
    expect(screen.getByRole('heading', { level: 1, name: 'A request' })).toBeTruthy();
    expect(header.textContent).toContain('completed');
    expect(screen.getByTestId('cr-live')).toBeTruthy();
    expect(header.contains(button('More ▾'))).toBe(true);
    expect(moreItem('Delete')).toBeDefined();
  });

  it('secondary line: abbreviated branch → target, the PR sentence, Full plan, details', () => {
    render(view({ changeRequest: cr, crActivityRecords: [closer] }));
    const secondary = screen.getByTestId('cr-secondary');
    expect(secondary.textContent).toContain('feature/cr-1 → main');
    expect(screen.getByRole('link', { name: 'PR #12 not merged', hidden: true })).toHaveProperty(
      'href',
      'https://github.com/x/y/pull/12',
    );
    expect(screen.getByRole('link', { name: 'Full plan', hidden: true })).toHaveProperty(
      'href',
      expect.stringContaining('/change-requests/cr-1/plan'),
    );
    // Closed by default: the line sits in the fold, and the slug and the
    // worktree are not on the page yet.
    expect(screen.getByTestId('cr-fold').hidden).toBe(true);
    expect(screen.queryByTestId('cr-details')).toBeNull();
  });

  it('details reveals the slug, the full branch, the target, the worktree and the stamps', () => {
    render(view({ changeRequest: cr, crActivityRecords: [closer] }));
    const details = screen.getByTestId('cr-details-toggle');
    // jsdom does not run the summary's activation behaviour; drive the
    // native toggle the way a click would.
    details.toggleAttribute('open', true);
    fireEvent(details, new Event('toggle'));
    const dl = screen.getByTestId('cr-details');
    expect(dl.textContent).toContain('refresh-readme-status-stamp');
    expect(dl.textContent).toContain('feature/cr-1-refresh-readme-status-stamp');
    expect(dl.textContent).toContain('main');
    expect(dl.textContent).toContain('/wt/rogo-mvp-test/worktrees/cr-1');
    expect(dl.textContent).toContain('created');
    expect(dl.textContent).toContain('updated');
  });

  // high-level-design 8.1: the latest submitted design's high-level design, in the More menu.
  it('the More menu opens the design’s high-level design, and has no item without one', () => {
    const highLevel = {
      profile: { shape: 'chore', scale: 'small' },
      headline: 'The status stamp is refreshed.',
      views: [],
    };
    const { unmount } = render(
      view({ changeRequest: cr, crActivityRecords: [design(highLevel), closer] }),
    );
    const open = moreItem('High-level design');
    expect(open).toBeDefined();
    if (open !== undefined) fireEvent.click(open);
    expect(screen.getByRole('article', { name: 'High-level design' }).textContent).toContain(
      'The status stamp is refreshed.',
    );
    unmount();

    render(view({ changeRequest: cr, crActivityRecords: [design(), closer] }));
    expect(moreItem('High-level design')).toBeUndefined();
    expect(moreItem('Retrospectives')).toBeDefined();
  });

  it('the sticky block holds the secondary line under one cap', () => {
    render(view({ changeRequest: cr }));
    const sticky = screen.getByTestId('cr-sticky');
    expect(sticky.className).toContain('max-h-[40vh]');
    expect(sticky.className).toContain('overflow-auto');
    expect(sticky.contains(screen.getByTestId('cr-secondary'))).toBe(true);
    // One border, on the sticky block itself.
    expect(sticky.className).toContain('border-b');
  });
});

// plan-checklist-component Phase 1 — exactly one checklist per screen, in
// the same place in every view: the plan pane under the detail panel, which
// the operator resizes or puts away. Never in the sticky box, never in the
// left column beside the rail.
// Drives the stored step view (`rogo.cr.view`) the page reads on mount. The
// graph view mounts React Flow, which measures its viewport with a
// ResizeObserver jsdom does not ship — a no-op one is enough to render.
// A real in-memory store, not a getter that answers one key: the page keeps
// more than one preference here now (the view, and the detail/plan split),
// and a write that goes nowhere makes a control look broken in a test only.
function stubView(stored: string | null): void {
  const store = new Map<string, string>();
  if (stored !== null) store.set('rogo.cr.view', stored);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
    clear: () => {
      store.clear();
    },
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {
        // no layout in jsdom
      }
      unobserve(): void {
        // no layout in jsdom
      }
      disconnect(): void {
        // no layout in jsdom
      }
    },
  );
}

describe('CrLiveView — plan checklist placement', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  // `getByTestId` throws on zero AND on more than one match — "exactly one
  // checklist per screen" is the assertion. The checklist sits in the plan
  // pane under the detail panel, the same place in every view: it is not a
  // property of the Steps view and does not come and go with it.
  it.each([
    'rail',
    'graph',
    'focus',
  ] as const)('%s: the checklist is in the plan pane under the detail, and nowhere else', (v) => {
    stubView(v === 'rail' ? null : v);
    render(view({}));
    const checklist = screen.getByTestId('plan-checklist');
    expect(screen.getByTestId('plan-pane').contains(checklist)).toBe(true);
    expect(screen.getByTestId('cr-sticky').contains(checklist)).toBe(false);
    expect(screen.getByTestId('detail-pane').contains(checklist)).toBe(false);
    expect(checklist.className).toContain('text-xs');
  });

  it('rail: the rail is the left column on its own, with its own scroll cap', () => {
    stubView('rail');
    render(view({}));
    const rail = screen.getByRole('region', { name: 'Workflow steps' });
    expect(rail.contains(screen.getByTestId('plan-checklist'))).toBe(false);
    expect(rail.className).toContain('overflow-auto');
  });

  it('graph and focus have no rail at all', () => {
    for (const v of ['graph', 'focus'] as const) {
      cleanup();
      stubView(v);
      render(view({}));
      expect(screen.queryByRole('region', { name: 'Workflow steps' })).toBeNull();
    }
  });

  it('with no phases the empty state renders in the plan pane', () => {
    stubView(null);
    render(view({}));
    const checklist = screen.getByTestId('plan-checklist');
    expect(checklist.textContent).toBe('Plan not written yet.');
    expect(screen.getByTestId('plan-pane').contains(checklist)).toBe(true);
  });

  it('hiding the plan leaves the detail alone', () => {
    stubView(null);
    render(view({}));
    fireEvent.click(screen.getByTestId('plan-toggle'));
    expect(screen.queryByTestId('plan-checklist')).toBeNull();
    expect(screen.getByTestId('detail-pane')).not.toBeNull();
  });
});

// design → plan → phases → closer, each step named by its roster label.
function flow(over: Parameters<typeof snapshot>[0]) {
  return snapshot({
    activities: [
      { activityType: 'solution_architect', displayName: 'Solution Architect' },
      { activityType: 'release_planner', displayName: 'Release Planner' },
      { activityType: 'cr_closer', displayName: 'CR Closer' },
    ],
    workflowDefinition: definition([
      activityStep({ id: 's1', stepIndex: 1, activityType: 'solution_architect' }),
      activityStep({ id: 's2', stepIndex: 2, activityType: 'release_planner' }),
      childStep({ id: 's3', stepIndex: 3 }),
      activityStep({ id: 's4', stepIndex: 4, activityType: 'cr_closer' }),
    ]),
    ...over,
  });
}

function renderFlow(s: ReturnType<typeof snapshot>) {
  render(<CrLiveView snapshot={s} accessToken="t" apiUrl="http://api.test" executionData={null} />);
}

// The step card's title — what a person reads at the top of the panel.
function shownStep(): string | null {
  const pane = screen.getByTestId('detail-pane');
  const card = within(pane).queryByTestId('step-card');
  if (card === null) return null;
  return within(card).getAllByRole('heading', { level: 2 })[0]?.textContent ?? null;
}

function stage(name: string | RegExp): HTMLButtonElement {
  const strip = screen.getByRole('list', { name: 'Stages' });
  return within(strip).getByRole<HTMLButtonElement>('button', { name });
}

// cr-focus-view-declutter Phase 0.1 — characterisation of which step the
// detail panel opens on today, and what overrides it. Phase 3 replaces the
// default with one resolver; these are the cases that must survive it.
describe('CrLiveView — the step the detail panel shows', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const designed = record({ id: 'r1', activityType: 'solution_architect' });
  const planning = record({
    id: 'r2',
    activityType: 'release_planner',
    status: 'in_progress',
    completedAt: null,
  });

  it('a completed change request opens its closer', () => {
    stubView('rail');
    renderFlow(
      flow({
        changeRequest: changeRequest({ status: 'completed' }),
        crActivityRecords: [
          designed,
          record({ id: 'r2', activityType: 'release_planner' }),
          record({ id: 'r3', activityType: 'cr_closer' }),
        ],
      }),
    );
    expect(shownStep()).toBe('CR Closer');
  });

  it('nothing ran: the panel asks for a step to be picked', () => {
    stubView(null);
    renderFlow(flow({ changeRequest: changeRequest({ status: 'design' }) }));
    expect(shownStep()).toBeNull();
    expect(screen.getByTestId('detail-pane').textContent).toContain(
      'Select a step in the timeline to inspect it.',
    );
  });

  it('focus: a click on a stage overrides the default step', () => {
    stubView('focus');
    renderFlow(
      flow({
        changeRequest: changeRequest({ status: 'planning' }),
        crActivityRecords: [designed, planning],
      }),
    );
    expect(shownStep()).toBe('Release Planner');
    fireEvent.click(stage('Solution Architect'));
    expect(shownStep()).toBe('Solution Architect');
  });

  it('Go opens its step, over a step picked before it', () => {
    stubView('focus');
    // jsdom lays nothing out and ships no scrollIntoView; Go scrolls the panel into view.
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
    renderFlow(
      flow({
        changeRequest: changeRequest({ status: 'planning' }),
        crActivityRecords: [designed],
        openTickets: [ticket({ activityType: 'release_planner', kind: 'user_session' })],
        inFlight: { state: 'yours', attention: null, since: null },
      }),
    );
    expect(shownStep()).toBe('Release Planner');
    fireEvent.click(stage('Solution Architect'));
    expect(shownStep()).toBe('Solution Architect');
    fireEvent.click(button('Go to Release Planner'));
    expect(shownStep()).toBe('Release Planner');
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  });

  it('focus: the phases stage before any phase started keeps the panel as it was', () => {
    stubView('focus');
    renderFlow(
      flow({
        changeRequest: changeRequest({ status: 'planning' }),
        crActivityRecords: [designed, planning],
      }),
    );
    expect(shownStep()).toBe('Release Planner');
    fireEvent.click(stage('phases'));
    expect(shownStep()).toBe('Release Planner');
  });
});

// Minute `m` of the run, as an ISO stamp — the fixture's one fixed default
// would make every comparison a tie.
function at(m: number): string {
  return `2026-01-01T10:${String(m).padStart(2, '0')}:00Z`;
}

// `flow` with a design gate before the plan and a phase loop of developer →
// code review, each step named by its roster label.
function phasedFlow(over: Parameters<typeof snapshot>[0]) {
  return snapshot({
    activities: [
      { activityType: 'solution_architect', displayName: 'Solution Architect' },
      { activityType: 'design_review', displayName: 'Design Review' },
      { activityType: 'release_planner', displayName: 'Release Planner' },
      { activityType: 'developer', displayName: 'Developer' },
      { activityType: 'code_review', displayName: 'Code Review' },
      { activityType: 'refutation', displayName: 'Refutation' },
      { activityType: 'cr_closer', displayName: 'CR Closer' },
    ],
    workflowDefinition: definition([
      activityStep({ id: 's1', stepIndex: 1, activityType: 'solution_architect' }),
      gateStep({
        id: 's1g',
        stepIndex: 2,
        config: {
          producerActivityType: 'solution_architect',
          validatorActivityTypes: ['design_review'],
          maxCycles: 1,
          approvalPolicy: 'all',
          onBlock: 'notify_human',
          label: 'Design gate',
        },
      }),
      activityStep({ id: 's2', stepIndex: 3, activityType: 'release_planner' }),
      childStep({ id: 's3', stepIndex: 4 }),
      activityStep({ id: 's4', stepIndex: 5, activityType: 'cr_closer' }),
    ]),
    phaseWorkflowDefinition: {
      ...definition([
        activityStep({ id: 'p-dev', stepIndex: 0, activityType: 'developer' }),
        gateStep({
          id: 'p-gate',
          stepIndex: 1,
          config: {
            producerActivityType: 'developer',
            validatorActivityTypes: ['code_review'],
            maxCycles: 3,
            approvalPolicy: 'all',
            onBlock: 'notify_human',
          },
        }),
      ]),
      kind: 'phase',
    },
    changeRequest: changeRequest({ status: 'implementation' }),
    ...over,
  });
}

const DESIGNED = record({
  id: 'c1',
  activityType: 'solution_architect',
  startedAt: at(0),
  completedAt: at(1),
});
const PLANNED = record({
  id: 'c3',
  activityType: 'release_planner',
  startedAt: at(2),
  completedAt: at(3),
});
const CR_DONE = [
  DESIGNED,
  record({ id: 'c2', activityType: 'design_review', startedAt: at(1), completedAt: at(2) }),
  PLANNED,
];

function inPhase(records: ReturnType<typeof record>[]) {
  return [
    {
      phase: phase({ id: 'ph1', status: 'in_progress' }),
      activityRecords: records.map((r) => ({ ...r, phaseId: 'ph1' })),
    },
  ];
}

// Plan case (a): the code review rejected, the refutation failed, and the
// workflow sent the phase back to the developer, who is running.
const CASE_A = [
  record({ id: 'p1', activityType: 'developer', startedAt: at(4), completedAt: at(5) }),
  record({ id: 'p2', activityType: 'code_review', startedAt: at(6), completedAt: at(7) }),
  record({
    id: 'p3',
    activityType: 'refutation',
    status: 'failed',
    startedAt: at(8),
    completedAt: at(9),
  }),
  record({
    id: 'p4',
    activityType: 'developer',
    status: 'in_progress',
    startedAt: at(10),
    completedAt: null,
  }),
];

function renderView(s: ReturnType<typeof snapshot>, initialStep: string | null = null) {
  return render(
    <CrLiveView
      snapshot={s}
      accessToken="t"
      apiUrl="http://api.test"
      executionData={null}
      initialStep={initialStep}
    />,
  );
}

// The stage under the accent underline — `aria-current="step"` on its button.
function shownStage(): string | null {
  const strip = screen.getByRole('list', { name: 'Stages' });
  const marked = within(strip)
    .getAllByRole('button')
    .filter((b) => b.getAttribute('aria-current') === 'step');
  expect(marked.length).toBeLessThanOrEqual(1);
  return marked[0]?.textContent.replace(/^\W+/u, '') ?? null;
}

// cr-focus-view-declutter Phase 3 — Focus shows what is happening now.
describe('CrLiveView — Focus follows the live step', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('opens on the running developer, not the refutation the workflow went past', () => {
    stubView('focus');
    renderView(phasedFlow({ crActivityRecords: CR_DONE, phases: inPhase(CASE_A) }));
    expect(shownStep()).toBe('Developer');
  });

  it('the phases stage opens the developer', () => {
    stubView('focus');
    renderView(phasedFlow({ crActivityRecords: CR_DONE, phases: inPhase(CASE_A) }));
    fireEvent.click(stage('Solution Architect'));
    expect(shownStep()).toBe('Solution Architect');
    fireEvent.click(stage(/^phases/u));
    expect(shownStep()).toBe('Developer');
  });

  it('the phases pick follows when the developer finishes and the review starts', () => {
    stubView('focus');
    const { rerender } = renderView(
      phasedFlow({ crActivityRecords: CR_DONE, phases: inPhase(CASE_A) }),
    );
    fireEvent.click(stage('Solution Architect'));
    fireEvent.click(stage(/^phases/u));
    expect(shownStep()).toBe('Developer');
    const moved = phasedFlow({
      crActivityRecords: CR_DONE,
      phases: inPhase([
        ...CASE_A.slice(0, 3),
        record({ id: 'p4', activityType: 'developer', startedAt: at(10), completedAt: at(11) }),
        record({
          id: 'p5',
          activityType: 'code_review',
          status: 'in_progress',
          startedAt: at(12),
          completedAt: null,
        }),
      ]),
    });
    rerender(
      <CrLiveView
        snapshot={{
          ...moved,
          changeRequest: { ...moved.changeRequest, revision: moved.changeRequest.revision + 1 },
        }}
        accessToken="t"
        apiUrl="http://api.test"
        executionData={null}
      />,
    );
    expect(shownStep()).toBe('Code Review');
  });

  it('the phases pick with no phase step live opens the latest phase’s last record', () => {
    stubView('focus');
    renderView(
      phasedFlow({
        crActivityRecords: [
          ...CR_DONE,
          record({
            id: 'c9',
            activityType: 'cr_closer',
            status: 'in_progress',
            startedAt: at(20),
            completedAt: null,
          }),
        ],
        phases: inPhase([
          record({ id: 'p1', activityType: 'developer', startedAt: at(4), completedAt: at(5) }),
          record({ id: 'p2', activityType: 'code_review', startedAt: at(6), completedAt: at(7) }),
        ]),
      }),
    );
    expect(shownStep()).toBe('CR Closer');
    fireEvent.click(stage(/^phases/u));
    expect(shownStep()).toBe('Code Review');
  });
});

// cr-focus-view-declutter Phase 4 — the strip marks the stage the panel
// shows, and wears the current stage's chip.
describe('CrLiveView — the stage strip in Focus', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('is first in the sticky block, before the secondary line', () => {
    stubView('focus');
    renderView(phasedFlow({ crActivityRecords: CR_DONE, phases: inPhase(CASE_A) }));
    const sticky = screen.getByTestId('cr-sticky');
    const strip = screen.getByRole('list', { name: 'Stages' });
    expect(sticky.firstElementChild?.contains(strip)).toBe(true);
    expect(
      strip.compareDocumentPosition(screen.getByTestId('cr-secondary')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('the default step’s stage is marked on load', () => {
    stubView('focus');
    renderFlow(
      flow({
        changeRequest: changeRequest({ status: 'planning' }),
        crActivityRecords: [
          record({ id: 'r1', activityType: 'solution_architect' }),
          record({
            id: 'r2',
            activityType: 'release_planner',
            status: 'in_progress',
            completedAt: null,
          }),
        ],
      }),
    );
    expect(shownStage()).toBe('Release Planner (running)');
  });

  it('an initialStep marks its stage', () => {
    stubView('focus');
    renderView(
      phasedFlow({ crActivityRecords: CR_DONE, phases: inPhase(CASE_A) }),
      'release_planner',
    );
    expect(shownStep()).toBe('Release Planner');
    expect(shownStage()).toBe('Release Planner');
  });

  it('Go marks its stage', () => {
    stubView('focus');
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    });
    renderFlow(
      flow({
        changeRequest: changeRequest({ status: 'planning' }),
        crActivityRecords: [record({ id: 'r1', activityType: 'solution_architect' })],
        openTickets: [ticket({ activityType: 'release_planner', kind: 'user_session' })],
        inFlight: { state: 'yours', attention: null, since: null },
      }),
    );
    fireEvent.click(stage('Solution Architect'));
    expect(shownStage()).toBe('Solution Architect');
    fireEvent.click(button('Go to Release Planner'));
    expect(shownStage()).toBe('Release Planner (waiting)');
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  });

  it('switching Steps → Focus after picking a phase step marks the phases stage', () => {
    stubView('rail');
    renderView(phasedFlow({ crActivityRecords: CR_DONE, phases: inPhase(CASE_A) }));
    const rail = screen.getByRole('region', { name: 'Workflow steps' });
    const items = within(rail).getAllByTestId('step-rail-item');
    const review = items.find((b) => b.textContent.includes('Code Review'));
    if (review === undefined) throw new Error('no Code Review row in the rail');
    fireEvent.click(review);
    expect(shownStep()).toBe('Code Review');
    fireEvent.click(screen.getByTestId('view-focus'));
    expect(shownStage()).toBe('phases (running)');
  });

  it('a design review passed on exhaustion, then a running phase: the chip is on the phases stage', () => {
    stubView('focus');
    renderView(
      phasedFlow({
        crActivityRecords: [
          DESIGNED,
          record({
            id: 'c2',
            activityType: 'design_review',
            startedAt: at(1),
            completedAt: at(2),
            outputData: { decision: 'rejected' },
          }),
          PLANNED,
        ],
        gateExhaustions: [gateExhaustion({ producer: 'solution_architect', passed: true })],
        phases: inPhase([
          record({
            id: 'p1',
            activityType: 'developer',
            status: 'in_progress',
            startedAt: at(4),
            completedAt: null,
          }),
        ]),
      }),
    );
    const phases = stage('phases (running)');
    expect(phases.closest('[data-testid="stage-tone"]')?.className).toContain('bg-info/15');
    const gate = stage(/^Design gate|^Design Review/u);
    expect(gate.closest('[data-testid="stage-tone"]')?.className).not.toContain('border');
  });
});

describe('CrLiveView — fitted layout', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each(['rail', 'graph', 'focus'] as const)('%s fills the marked step row', (mode) => {
    stubView(mode);
    const { container } = render(view({}));
    const root = container.querySelector('[data-slot="fitted-page"]');
    expect(root).not.toBeNull();
    expect(container.firstElementChild).toBe(root);
    expect(root?.classList.contains('h-full')).toBe(true);
    const regions = root?.querySelectorAll('[data-fitted-region]');
    expect(regions).toHaveLength(1);
    const row = regions?.[0];
    for (const className of [
      'lg:grow',
      'lg:basis-0',
      'lg:min-h-[28rem]',
      'lg:grid-rows-[minmax(0,1fr)]',
    ]) {
      expect(row?.classList.contains(className)).toBe(true);
    }
    expect(row?.contains(screen.getByRole('complementary', { name: 'Detail' }))).toBe(true);
    // A popover sits in the top layer, out of the page's flow: its viewport cap sizes no row.
    for (const element of container.querySelectorAll('[class]:not([data-slot="popover"])')) {
      expect(element.getAttribute('class')).not.toMatch(/100[dsl]?vh/);
    }
    expect(screen.getByTestId('cr-sticky').className).toContain('max-h-[40vh]');
  });

  it('keeps the open ticket bar as the last row without shrinking it', () => {
    stubView(null);
    render(view({ openTickets: [ticket()] }));
    const bar = screen.getByTestId('session-peek');
    expect(bar.classList.contains('shrink-0')).toBe(true);
    expect(bar.classList.contains('mt-3')).toBe(true);
    expect(bar.parentElement?.lastElementChild).toBe(bar);
  });

  it('offers the standard window icon on the full CR controls', () => {
    stubApi().install();
    stubView(null);
    const opened = { focus: vi.fn(), addEventListener: vi.fn() },
      open = vi.fn(() => opened);
    vi.stubGlobal('open', open);
    render(
      view({ changeRequest: changeRequest({ id: 'cr-window', crNumber: 23, status: 'design' }) }),
    );
    fireEvent.click(
      within(screen.getByTestId('cr-header')).getByRole('button', { name: 'Open CR-23 in window' }),
    );
    expect(open).toHaveBeenCalledWith(
      '/windows/change-requests/cr-window',
      'rogo-cr-cr-window',
      expect.any(String),
    );
    expect(opened.focus).toHaveBeenCalled();
  });
});
