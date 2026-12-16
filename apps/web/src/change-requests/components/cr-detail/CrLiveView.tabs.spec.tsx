// @vitest-environment jsdom
// The plan panel's tabs on the CR page (cr-panel-tabs-files-changed-and-design
// Phase 3): Plan always; Files changed once development is done, its label
// counting the code files the page's one `/changes` read returned; the
// high-level design once the architect submitted one. Switching tabs fetches
// nothing — the reads are the page's, not the tab's.

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { designPayload } from '@/change-requests/components/high-level-design/__fixtures__/high-level-design';

import { changeRequest, phase, record, snapshot } from '../../../shared/lib/__fixtures__/snapshot';
import type { PhaseSnapshot } from '../../lib/snapshotTypes';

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

// The design tab draws nothing here (no Mermaid, no ELK): the stub says what it was handed.
vi.mock(
  '@/change-requests/components/high-level-design/HighLevelDesign',
  async () =>
    import('@/change-requests/components/high-level-design/__fixtures__/high-level-design-stub'),
);

const PHASE_ID = 'ph1';
const CHANGES_URL = `/api/change-requests/cr-1/changes?phaseId=${PHASE_ID}`;

// What `/changes?phaseId=ph1` returns: two code files and one pipeline record.
const CHANGES = {
  from: 'aaa111',
  to: 'bbb222',
  files: [
    { path: 'apps/web/src/a.ts', op: 'M', additions: 3, deletions: 1, pipeline: false },
    { path: 'README.md', op: 'A', additions: 10, deletions: 0, pipeline: false },
    {
      path: '_rogo/cr/cr-1/phase-1/developer.json',
      op: 'A',
      additions: 40,
      deletions: 0,
      pipeline: true,
    },
  ],
};

// Answers the changes read; everything else the page asks for fails, which
// it must survive.
function stubApi() {
  const fetch = vi.fn((input: string | URL) => {
    const url = String(input);
    if (url.endsWith(CHANGES_URL)) return Promise.resolve(Response.json({ data: CHANGES }));
    return Promise.resolve(
      Response.json({ error: { code: 'NOT_STUBBED', message: url } }, { status: 500 }),
    );
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function changesReads(fetch: ReturnType<typeof stubApi>) {
  return fetch.mock.calls.filter(([input]) => String(input).endsWith(CHANGES_URL));
}

// A real in-memory store: the panel writes the picked tab and reads it back.
function stubBrowser(): void {
  // The Steps view: the page opens on the overview when nothing is stored.
  const store = new Map<string, string>([['rogo.cr.view', 'rail']]);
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

// The developer is still at work: no commit, its run in progress.
function developing(): PhaseSnapshot {
  return {
    phase: phase({ id: PHASE_ID, status: 'in_progress', commitSha: null }),
    activityRecords: [
      record({
        id: 'rec-dev',
        phaseId: PHASE_ID,
        activityType: 'developer',
        status: 'in_progress',
        completedAt: null,
      }),
    ],
  };
}

// The developer is done and the phase committed.
function developed(): PhaseSnapshot {
  return {
    phase: phase({ id: PHASE_ID, status: 'completed', commitSha: 'bbb222' }),
    activityRecords: [
      record({ id: 'rec-dev', phaseId: PHASE_ID, activityType: 'developer', status: 'success' }),
    ],
  };
}

const architect = record({
  id: 'rec-design',
  activityType: 'solution_architect',
  outputData: { payload: designPayload },
});

function renderView(over: Parameters<typeof snapshot>[0]) {
  return render(
    <CrLiveView
      snapshot={snapshot({ changeRequest: changeRequest({ status: 'implementation' }), ...over })}
      accessToken="t"
      apiUrl="http://api.test"
      executionData={null}
    />,
  );
}

function bottomTabs(): string[] {
  const list = screen.getByRole('tablist', { name: 'Bottom panel' });
  return within(list)
    .getAllByRole('tab')
    .map((t) => t.id);
}

describe('CrLiveView — the plan panel tabs', () => {
  beforeEach(() => {
    stubBrowser();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('before development: Plan only, no Files changed tab', () => {
    stubApi();
    renderView({ phases: [developing()] });
    expect(bottomTabs()).toEqual(['bottom-tab-plan']);
    expect(screen.queryByTestId('files-changed-count')).toBeNull();
  });

  it('after development: the Files changed tab, its count the code files only', async () => {
    stubApi();
    renderView({ phases: [developed()] });
    expect(bottomTabs()).toEqual(['bottom-tab-plan', 'bottom-tab-files-changed']);
    await waitFor(() => {
      expect(screen.getByTestId('files-changed-count').textContent).toBe('2');
    });
    expect(screen.getByRole('tab', { name: /Files changed/u }).textContent).toBe('Files changed 2');
  });

  it('no count while the read is out, or after it failed — never a fabricated 0', async () => {
    // The changes read stays out until the case answers it; the rest fail at once.
    let resolveChanges: ((value: Response) => void) | undefined;
    const changesRead = new Promise<Response>((resolve) => {
      resolveChanges = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL) =>
        String(input).endsWith(CHANGES_URL)
          ? changesRead
          : Promise.resolve(Response.json({ error: { code: 'NOT_STUBBED' } }, { status: 500 })),
      ),
    );
    renderView({ phases: [developed()] });
    expect(screen.getByRole('tab', { name: /Files changed/u }).textContent).toBe('Files changed');
    expect(screen.queryByTestId('files-changed-count')).toBeNull();
    resolveChanges?.(Response.json({ error: { code: 'BOOM', message: 'boom' } }, { status: 500 }));
    fireEvent.click(screen.getByRole('tab', { name: /Files changed/u }));
    await within(screen.getByTestId('plan-pane')).findByTestId('load-error');
    expect(screen.queryByTestId('files-changed-count')).toBeNull();
  });

  it('selecting Files changed lists the two code files and no pipeline record', async () => {
    stubApi();
    renderView({ phases: [developed()] });
    fireEvent.click(screen.getByRole('tab', { name: /Files changed/u }));
    const panel = screen.getByTestId('plan-pane');
    expect(panel.getAttribute('role')).toBe('tabpanel');
    const list = await within(panel).findByTestId('files-changed');
    await waitFor(() => {
      expect(within(list).getAllByTestId('files-group')).toHaveLength(2);
    });
    expect(list.textContent).toContain('apps/web/src/a.ts');
    expect(list.textContent).toContain('README.md');
    expect(list.textContent).not.toContain('_rogo/');
    expect(within(panel).queryByTestId('plan-checklist')).toBeNull();
  });

  it('before a design: no High-level design tab', () => {
    stubApi();
    renderView({ crActivityRecords: [] });
    expect(bottomTabs()).not.toContain('bottom-tab-high-level-design');
  });

  it('with a submitted design: the High-level design tab, its panel the design', () => {
    stubApi();
    renderView({ crActivityRecords: [architect] });
    expect(bottomTabs()).toEqual(['bottom-tab-plan', 'bottom-tab-high-level-design']);
    // Mounted only while selected.
    expect(screen.queryByRole('article', { name: 'High-level design' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'High-level design' }));
    const panel = screen.getByRole('tabpanel', { name: 'High-level design' });
    expect(within(panel).getByRole('article', { name: 'High-level design' }).textContent).toContain(
      designPayload.highLevel.headline,
    );
  });

  it('a doer that answered its list: its obligations tab, after the others', () => {
    stubApi();
    const answered = record({
      id: 'rec-design',
      activityType: 'solution_architect',
      outputData: {
        payload: designPayload,
        documentConformance: [
          { documentId: 'std.naming', status: 'waived', decisionId: 'DEC-7', reason: 'Legacy.' },
        ],
      },
    });
    renderView({ crActivityRecords: [answered] });
    expect(bottomTabs()).toEqual([
      'bottom-tab-plan',
      'bottom-tab-high-level-design',
      'bottom-tab-obligations-solution_architect',
    ]);
    fireEvent.click(screen.getByRole('tab', { name: /obligations$/u }));
    expect(within(screen.getByTestId('plan-pane')).getByTestId('obligation-ledger')).toBeTruthy();
  });

  it('all three, in order, once both are true', () => {
    stubApi();
    renderView({ phases: [developed()], crActivityRecords: [architect] });
    expect(bottomTabs()).toEqual([
      'bottom-tab-plan',
      'bottom-tab-files-changed',
      'bottom-tab-high-level-design',
    ]);
  });

  it('switching Plan → Files changed → Plan → Files changed reads the phase once', async () => {
    const fetch = stubApi();
    renderView({ phases: [developed()] });
    await waitFor(() => {
      expect(screen.getByTestId('files-changed-count').textContent).toBe('2');
    });
    const files = () => screen.getByRole('tab', { name: /Files changed/u });
    const plan = () => screen.getByRole('tab', { name: 'Plan' });
    fireEvent.click(files());
    await screen.findByText('apps/web/src/a.ts');
    fireEvent.click(plan());
    expect(screen.getByTestId('plan-checklist')).toBeTruthy();
    fireEvent.click(files());
    expect(await screen.findByText('apps/web/src/a.ts')).toBeTruthy();
    expect(changesReads(fetch)).toHaveLength(1);
  });
});
