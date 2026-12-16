// @vitest-environment jsdom
// `preview_deploy` waits for a preview slot (_plans/rogo-preview-cap-and-build.md,
// 4.4–4.5): the step's card says so with the holders linked, its chip reads
// `waiting for a preview slot`, and the rail and the graph mark the same step
// `queued` — three views, one helper (`crStepState`).

import { cleanup, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CrProvider } from '@/change-requests/components/CrContext';
import { NODE_STATE } from '@/shared/lib/status';

import { activityStep, record, snapshot } from '../../../shared/lib/__fixtures__/snapshot';
import type { CrSnapshot, PreviewWait } from '../../lib/snapshotTypes';
import { WorkflowGraph } from '../WorkflowGraph/WorkflowGraph';
import { ActivityDetailPanel } from './ActivityDetailPanel';
import { StepRail } from './StepRail';

const WAIT: PreviewWait = {
  holders: [
    { changeRequestId: 'cr-12', repositoryName: 'rogo-mvp', number: 12 },
    { changeRequestId: 'cr-14', repositoryName: 'rogo-mvp', number: 14 },
  ],
  max: 2,
  since: '2026-10-14T09:00:00Z',
};

function atPreviewDeploy(over?: Partial<CrSnapshot>): CrSnapshot {
  return snapshot({
    workflowDefinition: {
      id: 'wf-1',
      name: 'default',
      kind: 'cr',
      version: 1,
      scopeLevel: 'global',
      scopeId: null,
      steps: [
        activityStep({ id: 's8', stepIndex: 8, activityType: 'cr_reviewer' }),
        activityStep({ id: 's9', stepIndex: 9, activityType: 'preview_deploy' }),
      ],
    },
    crActivityRecords: [record({ id: 'r8', activityType: 'cr_reviewer', status: 'success' })],
    activities: [{ activityType: 'preview_deploy', displayName: 'Preview deploy' }],
    previewWait: WAIT,
    ...over,
  });
}

function card(s: CrSnapshot, activityType = 'preview_deploy'): ReactElement {
  return (
    <CrProvider crId="cr-1" apiUrl="http://api.test" accessToken="t">
      <ActivityDetailPanel
        snapshot={s}
        activityType={activityType}
        apiUrl="http://api.test"
        accessToken="t"
      />
    </CrProvider>
  );
}

describe('the preview_deploy card while it waits for a preview slot', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ data: { dir: 'x', files: [] } }))),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('says how many of the limit are in use and links every holder', () => {
    render(card(atPreviewDeploy()));
    const banner = screen.getByTestId('preview-wait');
    expect(banner.textContent).toBe(
      'Waiting for a preview slot — 2 of 2 in use (rogo-mvp CR-12, rogo-mvp CR-14)',
    );
    expect(banner.dataset['slot']).toBe('banner');
    const links = within(banner).getAllByRole('link');
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['rogo-mvp CR-12', '/delivery?cr=cr-12'],
      ['rogo-mvp CR-14', '/delivery?cr=cr-14'],
    ]);
  });

  it('reads queued on the chip, not "not started"', () => {
    render(card(atPreviewDeploy()));
    expect(screen.getByTestId('step-state').textContent).toBe('waiting for a preview slot');
  });

  it('still shows on a redo, over the earlier deploy’s record', () => {
    render(
      card(
        atPreviewDeploy({
          crActivityRecords: [
            record({ id: 'r9', activityType: 'preview_deploy', status: 'success' }),
          ],
        }),
      ),
    );
    expect(screen.getByTestId('preview-wait')).toBeTruthy();
    expect(screen.getByTestId('step-state').textContent).toBe('waiting for a preview slot');
  });

  it('a limit lowered below the holders still reads true: 2 of 1 in use', () => {
    render(card(atPreviewDeploy({ previewWait: { ...WAIT, max: 1 } })));
    expect(screen.getByTestId('preview-wait').textContent).toContain('2 of 1 in use');
  });

  it('no wait, no banner — null, or absent on the wire from an older api', () => {
    render(card(atPreviewDeploy({ previewWait: null })));
    expect(screen.queryByTestId('preview-wait')).toBeNull();
    expect(screen.getByTestId('step-state').textContent).toBe('not started');
    cleanup();
    const older: CrSnapshot = { ...atPreviewDeploy() };
    delete older.previewWait;
    render(card(older));
    expect(screen.queryByTestId('preview-wait')).toBeNull();
  });

  it('only the preview_deploy card shows it', () => {
    render(card(atPreviewDeploy(), 'cr_reviewer'));
    expect(screen.queryByTestId('preview-wait')).toBeNull();
  });
});

describe('rail, graph and card agree: preview_deploy is queued', () => {
  beforeEach(() => {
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
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const queued = NODE_STATE.queued.icon;

  it('the rail marks the step queued, and only that step', () => {
    render(<StepRail snapshot={atPreviewDeploy()} selectedNodeId={null} onSelect={vi.fn()} />);
    const [reviewer, deploy] = screen.getAllByTestId('step-rail-item');
    expect(deploy?.textContent).toContain(queued);
    expect(reviewer?.textContent).not.toContain(queued);
  });

  it('the rail drops it once the wait is gone', () => {
    render(
      <StepRail
        snapshot={atPreviewDeploy({ previewWait: null })}
        selectedNodeId={null}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByTestId('step-rail').textContent).not.toContain(queued);
  });

  it('the graph marks the same node queued', () => {
    const s = atPreviewDeploy();
    const { container } = render(
      <WorkflowGraph
        projection={atPreviewDeploy().projection}
        crDefinition={s.workflowDefinition}
        phaseDefinition={s.phaseWorkflowDefinition}
        phases={s.phases}
        crActivityRecords={s.crActivityRecords}
        resolvedAgents={s.resolvedAgents}
        openTickets={s.openTickets}
        previewWait={s.previewWait}
      />,
    );
    const node = container.querySelector('[data-id="s9"]');
    expect(node?.textContent).toContain(queued);
    expect(node?.textContent).toContain('queued');
    expect(container.querySelector('[data-id="s8"]')?.textContent).not.toContain(queued);
  });

  it('queued is calm: no pulse, and not the "needs you" waiting style', () => {
    expect(NODE_STATE.queued.dot).not.toContain('animate-pulse');
    expect(NODE_STATE.queued).not.toEqual(NODE_STATE.waiting);
    expect(NODE_STATE.queued.icon).not.toBe(NODE_STATE.pending.icon);
  });
});
