'use client';

import {
  projectedPhaseStatus,
  projectedPhases,
  projectedStepState,
} from '../../lib/projectedState';
import type { CrSnapshot } from '../../lib/snapshotTypes';

// The CR workflow as a real graph (React Flow), replacing the flat list. Built
// from the workflow definition (config-driven): CR steps form a top-to-bottom
// flow; a gate_cycle is a node with a ↺ ×N loop badge; the child_workflow
// `phases (×N)` step fans out into one expandable group per phase, each holding
// that phase's activity sub-graph. Status colour/icon overlays the structure.
// A panel step's node carries its members (in-session-doer-validation 11.2):
// a "2 + 1" badge, and a member list in its hover card, each member selecting
// its own run through `onSelectMember` — the node's state stays the
// consolidator's, and the node count is the definition's.

import { Background, Controls, type Edge, type Node, ReactFlow } from '@xyflow/react';
import type { ActivityLabels } from '../../lib/activityLabel';
import {
  BASE_VERIFICATION_ACTIVITY,
  BASE_VERIFICATION_NODE_ID,
  BASE_VERIFICATION_TITLE,
  baseVerificationView,
  checkMark,
  deliveryErrorLine,
  formatBaseDuration,
} from '../../lib/baseVerification';
import '@xyflow/react/dist/style.css';
import '../flow-theme.css';
import { useMemo } from 'react';

import type { PanelMemberSelection } from '../../lib/panel';
import { type RunTreeReader, runTreeReader, type StepRecordsInput } from '../../lib/runTree';

import type {
  InteractiveTicketRow,
  PhaseSnapshot,
  PreviewWait,
  ResolvedAgentForActivity,
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../lib/snapshotTypes';
import type { NodeState } from '../WorkflowDiagram/deriveStepStatus';

import {
  ActivityFlowNode,
  type FlowNodeData,
  GateFlowNode,
  PanelMemberSelectContext,
} from './FlowNodes';
import {
  ASSESSMENT_STAGES,
  aggregateAssessmentState,
  assessmentGroupId,
  assessmentStageNodeId,
  crStepState,
  isRequestIntakeStep,
  latestRecordFor,
  nodeHoldsSelection,
  panelGroupsFor,
  phaseGroupId,
  primaryActivityType,
  ranActivityTypes,
  renderableSteps,
  stepTitle,
  summaryFor,
} from './stepMeta';

const nodeTypes = { activity: ActivityFlowNode, gate: GateFlowNode };

const STEP_GAP = 92;
const PHASE_X = 320;
const PHASE_GAP = 20;
const PHASE_HEADER = 40;
const PHASE_ROW = 70;

export interface WorkflowGraphProps {
  readonly projection: CrSnapshot['projection'];
  readonly crDefinition: WorkflowDefinitionRow;
  readonly phaseDefinition: WorkflowDefinitionRow;
  readonly phases: PhaseSnapshot[];
  readonly crActivityRecords: PhaseSnapshot['activityRecords'];
  // The snapshot's run tree (_plans/activity-data-model.md 5.3): a node reads its workflow step's
  // records in the current run. Absent (an older api): each node reads its scope by type.
  readonly runHistory?: Pick<CrSnapshot, 'runs' | 'currentRunId' | 'unplaced' | 'earlierRecords'>;
  readonly resolvedAgents: ResolvedAgentForActivity[];
  // Open human/interactive tickets. A step carrying one renders `waiting`
  // whatever its activity record says — that record only announced the task.
  readonly openTickets?: readonly InteractiveTicketRow[];
  // Display names from the activity roster (`activityLabels`); nodes never
  // print slugs when the roster knows the activity.
  readonly labels?: ActivityLabels;
  // The snapshot's wait for a preview slot: `preview_deploy` renders `queued`
  // while it is set, as the rail and the detail panel do (`crStepState`).
  readonly previewWait?: PreviewWait | null | undefined;
  // The repository's checks on the base (early-lint-and-lint-limits Phase 4): a node beside the
  // design steps, running then its result, linked to the Planner that waits for it.
  readonly baseVerification?: CrSnapshot['baseVerification'];
  // Its record's delivery error, a second line on the node (never its state).
  readonly baseVerificationDeliveryError?: string | null;
  // Highlight is keyed by NODE id (unique per node), not activityType — a gate
  // node and its producer activity share an activityType, so keying on that
  // would light up both.
  readonly selectedNodeId?: string | null;
  readonly onSelect?: (nodeId: string, activityType: string | null) => void;
  // A panel member in a node's hover card: that member's own run, read-only.
  readonly onSelectMember?: (nodeId: string, member: PanelMemberSelection) => void;
}

const EMPTY_LABELS: ActivityLabels = new Map();

export function WorkflowGraph({
  projection,
  crDefinition,
  phaseDefinition,
  phases,
  crActivityRecords,
  runHistory,
  openTickets = [],
  labels = EMPTY_LABELS,
  previewWait = null,
  baseVerification,
  baseVerificationDeliveryError = null,
  selectedNodeId,
  onSelect,
  onSelectMember,
}: WorkflowGraphProps) {
  const { nodes, edges } = useMemo(() => {
    const ns: Node[] = [];
    const es: Edge[] = [];
    const sel = selectedNodeId ?? null;
    const tree = runTreeReader({ ...runHistory, crActivityRecords, phases, projection });

    const crSteps = renderableSteps(crDefinition.steps);
    crSteps.forEach((step, i) => {
      const isAssessment = isRequestIntakeStep(step);
      const records = tree.step(step, null);
      const at = isAssessment
        ? 'request_intake'
        : primaryActivityType(step, ranActivityTypes(records));
      // The one step-state helper the rail and the plan strip read too.
      const state = crStepState(step, {
        projection,
        crActivityRecords,
        openTickets,
        phases,
        previewWait,
      });
      const isChild = step.kind === 'child_workflow';
      const latest = latestRecordFor(at, records);

      ns.push({
        id: step.id,
        type: step.kind === 'gate_cycle' ? 'gate' : 'activity',
        position: { x: 0, y: i * STEP_GAP },
        data: {
          title:
            isChild && !isAssessment
              ? `phases (×${String(phases.length)})`
              : stepTitle(step, labels),
          subtitle: step.kind === 'gate_cycle' ? 'gate cycle' : step.kind.replace('_', ' '),
          state,
          startedAt: latest?.startedAt,
          completedAt: latest?.completedAt,
          summary: summaryFor(at, records),
          selected: nodeHoldsSelection(step.id, sel),
          activityType: at,
          panels: panelGroupsFor(step, step.id, records, labels),
          ...(step.kind === 'gate_cycle' && {
            validators: step.config.validatorActivityTypes,
            maxCycles: step.config.maxCycles,
            producer: step.config.producerActivityType,
          }),
        },
      });

      if (i > 0) {
        const prev = crSteps[i - 1];
        if (prev) {
          es.push({
            id: `e-${prev.id}-${step.id}`,
            source: prev.id,
            target: step.id,
            animated: state === 'active',
          });
        }
      }

      // child_workflow → one expandable group per phase, each holding that
      // phase's activity sub-graph; the request-intake child fans out into
      // its fixed stage group instead (§11.4 — same ids as the rail).
      if (isAssessment) {
        const built = buildAssessmentGroup(step.id, i * STEP_GAP, state, sel);
        ns.push(...built.nodes);
        es.push(...built.edges);
      } else if (isChild) {
        const built = buildPhaseGroups(
          step.id,
          i * STEP_GAP,
          projectedPhases({ projection, phases }),
          phaseDefinition,
          sel,
          projection,
          labels,
          tree,
        );
        ns.push(...built.nodes);
        es.push(...built.edges);
      }
    });

    const base = baseVerificationNode(
      baseVerification,
      baseVerificationDeliveryError,
      crSteps,
      sel,
    );
    ns.push(...base.nodes);
    es.push(...base.edges);

    return { nodes: ns, edges: es };
  }, [
    baseVerification,
    baseVerificationDeliveryError,
    projection,
    crDefinition,
    phaseDefinition,
    phases,
    crActivityRecords,
    runHistory,
    openTickets,
    previewWait,
    selectedNodeId,
    labels,
  ]);

  return (
    <div className="h-[60vh] min-h-[22rem] rounded-lg border border-border lg:h-full">
      <PanelMemberSelectContext.Provider value={onSelectMember ?? null}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          fitView
          fitViewOptions={{ padding: 0.15 }}
          minZoom={0.3}
          proOptions={{ hideAttribution: true }}
          onNodeClick={(_e, node) => {
            const at = (node.data as FlowNodeData)['activityType'];
            if (typeof at === 'string') onSelect?.(node.id, at);
          }}
        >
          <Background gap={16} color="var(--color-border)" />
          <Controls showInteractive={false} />
        </ReactFlow>
      </PanelMemberSelectContext.Provider>
    </div>
  );
}

// The base run's node (early-lint-and-lint-limits Phase 4): left of the design steps, from the
// run's start, with a dashed edge to the Planner's step, which waits for it. None before it starts.
function baseVerificationNode(
  fact: CrSnapshot['baseVerification'],
  deliveryError: string | null,
  crSteps: readonly WorkflowStepRow[],
  sel: string | null,
): { nodes: Node[]; edges: Edge[] } {
  const view = baseVerificationView(fact);
  if (view === null) return { nodes: [], edges: [] };
  const planner = crSteps.find(
    (step) =>
      (step.kind === 'activity' && step.activityType === 'release_planner') ||
      (step.kind === 'gate_cycle' && step.config.producerActivityType === 'release_planner'),
  );
  const checks = view.checks.map((check) => `${checkMark(check.state)} ${check.name}`).join('  ');
  const node: Node = {
    id: BASE_VERIFICATION_NODE_ID,
    type: 'activity',
    position: { x: -PHASE_X, y: 0 },
    data: {
      title: BASE_VERIFICATION_TITLE,
      subtitle: 'beside the design · checks on the base',
      state: view.state,
      startedAt: view.startedAt,
      ...(view.completedAt !== null && { completedAt: view.completedAt }),
      summary: [
        view.headline,
        checks,
        view.state === 'active' ? null : formatBaseDuration(view.durationMs),
        deliveryErrorLine(deliveryError),
      ]
        .filter(Boolean)
        .join(' · '),
      selected: nodeHoldsSelection(BASE_VERIFICATION_NODE_ID, sel),
      activityType: BASE_VERIFICATION_ACTIVITY,
    } satisfies FlowNodeData,
  };
  const edges: Edge[] =
    planner === undefined
      ? []
      : [
          {
            id: `e-${BASE_VERIFICATION_NODE_ID}-${planner.id}`,
            source: BASE_VERIFICATION_NODE_ID,
            target: planner.id,
            animated: view.state === 'active',
            style: { strokeDasharray: '4 4' },
          },
        ];
  return { nodes: [node], edges };
}

function phaseStateToNode(status: string): NodeState {
  if (status === 'completed') return 'success';
  if (status === 'failed') return 'failed';
  if (status === 'blocked') return 'blocked';
  if (status === 'in_progress') return 'active';
  return 'pending';
}

// One activity node inside a phase group (child of the group, positioned
// relative to it).
function phaseActivityNode(
  groupId: string,
  pstep: WorkflowStepRow,
  k: number,
  records: StepRecordsInput,
  sel: string | null,
  projection: CrSnapshot['projection'],
  phaseId: string,
  labels: ActivityLabels,
): Node {
  const pat = primaryActivityType(pstep, ranActivityTypes(records));
  const nodeId = `${groupId}-${pstep.id}`;
  const latest = latestRecordFor(pat, records);
  return {
    id: nodeId,
    type: pstep.kind === 'gate_cycle' ? 'gate' : 'activity',
    parentId: groupId,
    extent: 'parent',
    position: { x: 8, y: PHASE_HEADER + 6 + k * PHASE_ROW },
    data: {
      title: stepTitle(pstep, labels),
      subtitle: pstep.kind === 'gate_cycle' ? 'gate cycle' : pstep.kind.replace('_', ' '),
      state: projectedStepState(pstep, projection, phaseId),
      startedAt: latest?.startedAt,
      completedAt: latest?.completedAt,
      summary: summaryFor(pat, records),
      selected: nodeHoldsSelection(nodeId, sel),
      activityType: pat,
      panels: panelGroupsFor(pstep, nodeId, records, labels),
      ...(pstep.kind === 'gate_cycle' && {
        validators: pstep.config.validatorActivityTypes,
        maxCycles: pstep.config.maxCycles,
        producer: pstep.config.producerActivityType,
      }),
    },
  };
}

// The request-intake stage group fanning out from its child step (§11.4):
// one bordered group holding the four fixed stages, ids shared with the rail.
function buildAssessmentGroup(
  childStepId: string,
  childY: number,
  state: NodeState,
  sel: string | null,
): { nodes: Node[]; edges: Edge[] } {
  const stages = {
    facts: state === 'pending' ? 'pending' : 'success',
    conversation: state,
    confirm: state === 'success' ? 'success' : 'pending',
    persist: state === 'success' ? 'success' : 'pending',
  } satisfies Record<string, NodeState>;
  const groupId = assessmentGroupId(childStepId);
  const groupH = PHASE_HEADER + ASSESSMENT_STAGES.length * PHASE_ROW + 12;
  const nodes: Node[] = [
    {
      id: groupId,
      type: 'group',
      position: { x: PHASE_X, y: childY },
      data: {},
      style: {
        width: 280,
        height: groupH,
        borderRadius: 12,
        border: '1px dashed var(--color-border)',
        background: 'color-mix(in oklab, var(--color-muted-foreground) 6%, transparent)',
      },
    },
    {
      id: `${groupId}-label`,
      type: 'activity',
      parentId: groupId,
      extent: 'parent',
      draggable: false,
      selectable: false,
      position: { x: 8, y: 6 },
      data: {
        title: 'Request intake',
        subtitle: 'facts → conversation → confirm → persist',
        state: aggregateAssessmentState(stages),
      },
    },
    ...ASSESSMENT_STAGES.map((stage, k) => {
      const nodeId = assessmentStageNodeId(childStepId, stage.key);
      return {
        id: nodeId,
        type: 'activity',
        parentId: groupId,
        extent: 'parent' as const,
        position: { x: 8, y: PHASE_HEADER + 6 + k * PHASE_ROW },
        data: {
          title: stage.title,
          subtitle: 'stage',
          state: stages[stage.key],
          selected: nodeId === sel,
          activityType: 'request_intake',
        },
      } satisfies Node;
    }),
  ];
  return {
    nodes,
    edges: [{ id: `e-${childStepId}-${groupId}`, source: childStepId, target: groupId }],
  };
}

// All nodes + edges for the phase groups fanning out from the child_workflow
// step: one bordered group per phase, its header, and its activity children.
function buildPhaseGroups(
  childStepId: string,
  childY: number,
  phases: PhaseSnapshot[],
  phaseDefinition: WorkflowDefinitionRow,
  sel: string | null,
  projection: CrSnapshot['projection'],
  labels: ActivityLabels,
  tree: RunTreeReader,
): { nodes: Node[]; edges: Edge[] } {
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const phaseSteps = renderableSteps(phaseDefinition.steps);
  const groupH = PHASE_HEADER + phaseSteps.length * PHASE_ROW + 12;

  phases.forEach((ps, j) => {
    const groupId = phaseGroupId(ps.phase.id);
    const groupY = childY + j * (groupH + PHASE_GAP);
    nodes.push(
      {
        id: groupId,
        type: 'group',
        position: { x: PHASE_X, y: groupY },
        data: {},
        style: {
          width: 280,
          height: groupH,
          borderRadius: 12,
          border: '1px dashed var(--color-border)',
          background: 'color-mix(in oklab, var(--color-muted-foreground) 6%, transparent)',
        },
      },
      {
        id: `${groupId}-label`,
        type: 'activity',
        parentId: groupId,
        extent: 'parent',
        draggable: false,
        selectable: false,
        position: { x: 8, y: 6 },
        data: {
          title: `Phase ${String(ps.phase.phaseNumber)}: ${ps.phase.phaseName}`,
          subtitle: projectedPhaseStatus(projection, ps.phase.id),
          state: phaseStateToNode(projectedPhaseStatus(projection, ps.phase.id)),
        },
      },
      ...phaseSteps.map((pstep, k) =>
        phaseActivityNode(
          groupId,
          pstep,
          k,
          tree.step(pstep, ps.phase.id),
          sel,
          projection,
          ps.phase.id,
          labels,
        ),
      ),
    );
    edges.push({ id: `e-${childStepId}-${groupId}`, source: childStepId, target: groupId });
  });

  return { nodes, edges };
}
