// @vitest-environment jsdom
// in-session-doer-validation 11.2 — a panel step's graph node: a "2 + 1"
// badge, its members (key, family, verdict) and the consolidator in its hover
// card, each member a button to its own run. The node's state is the one it
// is given — the consolidator's (`deriveStepStatus` reads step records only).

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import type { ComponentProps, ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  activityStep,
  panelConsolidator,
  panelMember,
} from '../../../shared/lib/__fixtures__/snapshot';
import type { PanelMemberSelection } from '../../lib/panel';
import {
  ActivityFlowNode,
  type FlowNodeData,
  GateFlowNode,
  PanelMemberSelectContext,
} from './FlowNodes';
import { panelGroupsFor } from './stepMeta';

type NodeProps = ComponentProps<typeof ActivityFlowNode>;

function nodeProps(data: FlowNodeData): NodeProps {
  return { id: 's3', data } as unknown as NodeProps;
}

function inFlow(
  node: ReactElement,
  onSelectMember: ((nodeId: string, member: PanelMemberSelection) => void) | null = null,
) {
  return (
    <ReactFlowProvider>
      <PanelMemberSelectContext.Provider value={onSelectMember}>
        {node}
      </PanelMemberSelectContext.Provider>
    </ReactFlowProvider>
  );
}

const reviewed = (verdict: 'approve' | 'revise') => ({
  outputData: {
    contractId: 'design_review@1',
    payload: { verdict },
    decision: verdict === 'approve' ? 'approved' : 'rejected',
  },
});

const step = activityStep({ id: 's3', activityType: 'design_review' });
const m1 = panelMember('m1', 1, reviewed('approve'));
const m2 = panelMember('m2', 1, reviewed('revise'));

function data(over: Partial<FlowNodeData> = {}): FlowNodeData {
  return { title: 'Design Review', subtitle: 'activity', state: 'success', ...over };
}

describe('FlowNodes — a panel step', () => {
  afterEach(cleanup);

  it('wears the stacked-members badge and lists members and the consolidator', () => {
    const panels = panelGroupsFor(step, 's3', [m1, m2, panelConsolidator([m1, m2], 1)]);
    render(inFlow(<ActivityFlowNode {...nodeProps(data({ panels }))} />));
    expect(screen.getByTestId('graph-panel-badge').textContent).toBe('2 + 1');
    const members = screen.getAllByTestId('graph-panel-member');
    expect(members.map((el) => el.textContent)).toEqual([
      expect.stringContaining('m1'),
      expect.stringContaining('m2'),
    ]);
    expect(members[0]?.textContent).toContain('anthropic');
    expect(members[0]?.textContent).toContain('approved');
    expect(members[1]?.textContent).toContain('openai');
    expect(members[1]?.textContent).toContain('revision requested');
    expect(screen.getByTestId('graph-panel-consolidator').textContent).toContain('consolidator');
  });

  it("selects a member's own run, and the click stops before the node's own", () => {
    const panels = panelGroupsFor(step, 's3', [m1, m2, panelConsolidator([m1, m2], 1)]);
    const select = vi.fn();
    // React Flow's node click listens above the node; a click that stops at
    // the member button never reaches anything above it.
    const above = vi.fn();
    document.addEventListener('click', above);
    render(inFlow(<GateFlowNode {...nodeProps(data({ panels, maxCycles: 3 }))} />, select));
    fireEvent.click(screen.getByRole('button', { name: 'panel member m2 of design review' }));
    document.removeEventListener('click', above);
    expect(select).toHaveBeenCalledWith(panels[0]?.members[1]?.nodeId, {
      activityType: 'design_review',
      phaseId: null,
      memberRecordId: m2.id,
    });
    expect(above).not.toHaveBeenCalled();
  });

  it('still lists the members of a panel with no consolidator yet', () => {
    const running = { status: 'in_progress', completedAt: null } as const;
    const panels = panelGroupsFor(step, 's3', [panelMember('m1', 1, running), m2]);
    render(inFlow(<ActivityFlowNode {...nodeProps(data({ state: 'active', panels }))} />));
    expect(screen.getAllByTestId('graph-panel-member')).toHaveLength(2);
    expect(screen.getByTestId('graph-panel-consolidator').textContent).toContain(
      'runs once every member has delivered',
    );
  });

  it('a step no panel ran has no badge and no member list', () => {
    render(inFlow(<ActivityFlowNode {...nodeProps(data({ panels: [] }))} />));
    expect(screen.queryByTestId('graph-panel-badge')).toBeNull();
    expect(screen.queryByTestId('graph-panel-members')).toBeNull();
  });
});
