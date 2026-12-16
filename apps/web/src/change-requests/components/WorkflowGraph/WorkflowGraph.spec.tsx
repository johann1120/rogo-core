// @vitest-environment jsdom
// The CR page's graph view (moved from the web e2e `workflow-graph.spec.ts`, "renders the workflow
// as a React Flow node graph"): the definition renders as React Flow nodes, not a flat list — one
// per step, the activities under their roster names, a gate under its authored label naming its
// producer ("of solution_architect"), the phases step as its own node — and a click on a node
// selects it. React Flow measures its pane and nodes: jsdom has no ResizeObserver or DOMMatrix,
// so both are stubbed for the spec (no layout is asserted here; that is the browser project's).

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  activityStep,
  childStep,
  definition,
  gateStep,
  snapshot,
} from '../../../shared/lib/__fixtures__/snapshot';
import { activityLabels } from '../../lib/activityLabel';
import type { CrSnapshot, WorkflowStepRow } from '../../lib/snapshotTypes';
import { WorkflowGraph } from './WorkflowGraph';

function gate(
  id: string,
  stepIndex: number,
  producer: string,
  validator: string,
  label: string,
): WorkflowStepRow {
  return gateStep({
    id,
    stepIndex,
    config: {
      producerActivityType: producer,
      validatorActivityTypes: [validator],
      maxCycles: 2,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      label,
    },
  });
}

// The seeded CR workflow's shape (`apps/api/src/change-requests/core/pipeline/step-tables.ts`):
// triage, the design and its review gate, the detailed design and its gate, the plan and its
// gate, then the phases.
const CR_STEPS: WorkflowStepRow[] = [
  activityStep({ id: 's0', stepIndex: 0, activityType: 'design_triage' }),
  activityStep({ id: 's1', stepIndex: 1, activityType: 'solution_architect' }),
  gate('s2', 2, 'solution_architect', 'design_review_l2', 'Design review'),
  activityStep({ id: 's3', stepIndex: 3, activityType: 'detailed_design' }),
  gate('s4', 4, 'detailed_design', 'detailed_design_review_l2', 'Detailed design review'),
  activityStep({ id: 's5', stepIndex: 5, activityType: 'release_planner' }),
  gate('s6', 6, 'release_planner', 'plan_review_l2', 'Plan review'),
  childStep({ id: 's7', stepIndex: 7, config: { workflowKind: 'phase' } }),
];

const SNAPSHOT: CrSnapshot = snapshot({
  workflowDefinition: definition(CR_STEPS),
  phaseWorkflowDefinition: definition([
    activityStep({ id: 'p0', stepIndex: 0, activityType: 'developer' }),
  ]),
  activities: [
    { activityType: 'design_triage', displayName: 'Design Triage' },
    { activityType: 'solution_architect', displayName: 'Solution Architect' },
    { activityType: 'detailed_design', displayName: 'Detailed Design' },
    { activityType: 'release_planner', displayName: 'Release Planner' },
    { activityType: 'developer', displayName: 'Developer' },
  ],
});

function renderGraph(onSelect = vi.fn()) {
  const s = SNAPSHOT;
  const view = render(
    <WorkflowGraph
      projection={s.projection}
      crDefinition={s.workflowDefinition}
      phaseDefinition={s.phaseWorkflowDefinition}
      phases={s.phases}
      crActivityRecords={s.crActivityRecords}
      resolvedAgents={s.resolvedAgents}
      openTickets={s.openTickets}
      labels={activityLabels(s)}
      onSelect={onSelect}
    />,
  );
  return { ...view, onSelect };
}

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
  if (!('DOMMatrixReadOnly' in globalThis)) {
    // React Flow reads a node's transform through it; identity is all jsdom can say.
    vi.stubGlobal(
      'DOMMatrixReadOnly',
      class {
        readonly m22: number = 1;
        readonly a: number = 1;
        readonly d: number = 1;
        readonly e: number = 0;
        readonly f: number = 0;
      },
    );
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('WorkflowGraph — the workflow as a React Flow node graph', () => {
  it('renders one node per step, not a flat list', () => {
    const { container } = renderGraph();
    expect(container.querySelector('.react-flow')).not.toBeNull();
    const nodes = container.querySelectorAll('.react-flow__node');
    expect(nodes.length).toBeGreaterThan(5);
    for (const step of CR_STEPS) {
      expect(container.querySelector(`.react-flow__node[data-id="${step.id}"]`)).not.toBeNull();
    }
  });

  it('names an activity by its roster name, and a gate by its label and its producer', () => {
    const { container } = renderGraph();
    expect(screen.getAllByText('Solution Architect', { exact: true }).length).toBeGreaterThan(0);
    const designGate = container.querySelector('.react-flow__node[data-id="s2"]');
    expect(designGate?.textContent).toContain('Design review');
    expect(designGate?.textContent).toContain('of solution_architect');
    expect(screen.getAllByText('of solution_architect').length).toBeGreaterThan(0);
  });

  it('a click on a node selects it', () => {
    const { container, onSelect } = renderGraph();
    const architect = container.querySelector<HTMLElement>('.react-flow__node[data-id="s1"]');
    if (architect === null) throw new Error('no solution_architect node');
    fireEvent.click(architect);
    expect(onSelect).toHaveBeenCalledWith('s1', 'solution_architect');
  });
});
