import { projectedStepState } from '../../lib/projectedState';
// Shared step presentation — the graph and the compact step rail are two
// renderings of the SAME structure, so titles, activity types, node ids and
// the waiting-ticket sets live here rather than being derived twice (a node id
// that disagrees between the two views silently breaks selection).

import { formatDuration } from '../../../shared/lib/formatDuration';
import { type ActivityLabels, activityLabel } from '../../lib/activityLabel';
import { levelRecordOf } from '../../lib/delivery';
import { gateValidatorsFor } from '../../lib/gateValidators';
import {
  consolidatorPendingNote,
  latestPanelRun,
  latestStepRecord,
  type PanelMemberSelection,
  panelMemberKey,
  panelMemberSelection,
  panelShapeLabel,
  ranOnFamily,
  runVerdictOf,
} from '../../lib/panel';
import { deriveRecordOutcomeDetail } from '../../lib/recordOutcome';
import { recordsOf, type StepRecordsInput } from '../../lib/runTree';
import type {
  ActivityRecordRow,
  CrSnapshot,
  InteractiveTicketRow,
  PhaseSnapshot,
  PreviewWait,
  WorkflowStepRow,
} from '../../lib/snapshotTypes';
import {
  correctedVerdictWords,
  flowLabel,
  turnHeadline,
} from '../cr-detail/review/reviewFlowModel';
import { deriveRecordState, type NodeState } from '../WorkflowDiagram/deriveStepStatus';

// Which of a gate's several validator activity types actually ran, for
// `primaryActivityType` below — a gate node's click target must be the
// validator with the content, not always the same fixed one. Given the step's
// records (`runTree.ts`), the types that ran in THAT step of the current run.
export function ranActivityTypes(records: StepRecordsInput): ReadonlySet<string> {
  return new Set(recordsOf(records).map((r) => r.activityType));
}

/**
 * Steps that represent WORK. A `branch` is flow control: it has no activity
 * record and never completes, so a node for one would sit pending forever.
 * Both views filter through this, because a rail and a graph that disagree
 * about which steps exist disagree about node ids too.
 */
const EMPTY_LABELS: ActivityLabels = new Map();

export function renderableSteps(steps: readonly WorkflowStepRow[]): WorkflowStepRow[] {
  return steps.filter((step) => step.kind !== 'branch');
}

// `labels` is the activity roster's display names (`activityLabels`); a
// step's title is never the slug when the roster knows the activity.
export function stepTitle(step: WorkflowStepRow, labels: ActivityLabels = EMPTY_LABELS): string {
  if (step.kind === 'branch') return 'route';
  // Prefer the label authored in the workflow definition; fall back to the
  // literal validator names so an unlabelled gate still renders something real.
  if (step.kind === 'gate_cycle') {
    return (
      step.config.label ??
      step.config.validatorActivityTypes.map((t) => activityLabel(labels, t)).join(' + ')
    );
  }
  if (step.kind === 'child_workflow') {
    return step.config.workflowKind === 'request_intake' ? 'request intake' : 'phases';
  }
  return activityLabel(labels, step.activityType);
}

export function stepSubtitle(step: WorkflowStepRow): string {
  if (step.kind !== 'gate_cycle') return step.kind.replace('_', ' ');
  const flow = step.config.doerFlow;
  return flow === undefined ? 'gate cycle' : flowLabel(flow.name).toLowerCase();
}

// `ran` is which validator(s) actually have a record for THIS run (from
// `ranActivityTypes` above) — a gate can run any one of several assurance
// levels (`validators_by_level`, resolved at runtime by the workflow), so the
// static definition alone cannot say which. Without it (or before anything
// has run) this falls back to the first validator, same as before.
export function primaryActivityType(
  step: WorkflowStepRow,
  ran?: ReadonlySet<string>,
): string | null {
  if (step.kind === 'activity') return step.activityType;
  // The gate node is titled by its validator(s) and represents the review
  // activity, so clicking it must select that same validator — selecting the
  // producer (which has its own node) was the source of the mismatch.
  if (step.kind === 'gate_cycle') {
    const types = step.config.validatorActivityTypes;
    const started = ran === undefined ? undefined : types.find((t) => ran.has(t));
    return started ?? types[0] ?? null;
  }
  return null;
}

/** The node id a phase's step carries in both views. */
export function phaseGroupId(phaseId: string): string {
  return `phase-${phaseId}`;
}

export function phaseStepNodeId(phaseId: string, stepId: string): string {
  return `${phaseGroupId(phaseId)}-${stepId}`;
}

/** A gate's own reviewer, under the gate's node: `<step node>--<activityType>`. */
export function gateReviewerNodeId(gateNodeId: string, activityType: string): string {
  return `${gateNodeId}--${activityType}`;
}

/**
 * The phase a node belongs to: a phase's step, or a reviewer row under it
 * (`<step node>--<activityType>`), or a panel row under either. `undefined`
 * for any other node — a change-request step, a stage — which names no phase.
 */
export function phaseIdOfNode(nodeId: string, phaseIds: readonly string[]): string | undefined {
  return phaseIds.find((id) => nodeId.startsWith(`${phaseGroupId(id)}-`));
}

/**
 * activityTypes with an open ticket at the given scope — `null` for the CR's
 * own steps, a phase id for the steps inside that phase's sub-graph.
 */
export function waitingTypes(
  tickets: readonly InteractiveTicketRow[],
  phaseId: string | null,
): ReadonlySet<string> {
  return new Set(tickets.filter((t) => t.phaseId === phaseId).map((t) => t.activityType));
}

// ── Request-intake stage group (request-intake §11.4) ───────────────────
// Node ids for BOTH views live here — the file header's warning applies: a
// rail/graph id disagreement silently breaks selection.

export const ASSESSMENT_STAGES = [
  { key: 'facts', title: 'Facts' },
  { key: 'conversation', title: 'Conversation' },
  { key: 'confirm', title: 'Confirm' },
  { key: 'persist', title: 'Persist' },
] as const;
export type AssessmentStageKey = (typeof ASSESSMENT_STAGES)[number]['key'];

// Deliberately NOT a type predicate: narrowing to the child_workflow variant
// would make TS exclude ALL child steps on the else branch.
export function isRequestIntakeStep(step: WorkflowStepRow): boolean {
  return step.kind === 'child_workflow' && step.config.workflowKind === 'request_intake';
}

export function assessmentGroupId(stepId: string): string {
  return `assessment-${stepId}`;
}

export function assessmentStageNodeId(stepId: string, stage: AssessmentStageKey): string {
  return `${assessmentGroupId(stepId)}-${stage}`;
}

/**
 * Stage states derived from durable snapshot data: the conversation activity
 * record (its outputData shape/draft) + the open request_intake ticket.
 * Waiting states reuse the existing `waiting` semantics.
 */
export function deriveAssessmentStages(
  records: PhaseSnapshot['activityRecords'],
  openTickets: readonly InteractiveTicketRow[],
): Record<AssessmentStageKey, NodeState> {
  const record = records.findLast((r) => r.activityType === 'request_intake');
  const output = record?.outputData ?? null;
  const persisted = output?.['shape'] === 'assessment';
  const submitted = persisted || output?.['submitted'] !== undefined;
  const ticketOpen = openTickets.some(
    (t) => t.activityType === 'request_intake' && t.phaseId === null,
  );

  // request_intake is a real structured contract
  // (`roster.ts`: `structuredSpec('request_intake@1')`); its own delivery
  // can fail that contract exactly like any other activity, and that
  // git-derived fact must outrank both `submitted` (a raw draft flag) and
  // the ticket-open fallback below, same rule as every other step.
  const rejected = deriveRecordOutcomeDetail(record ?? null).outcome === 'delivered-invalid';

  let conversation: NodeState = 'pending';
  if (rejected) conversation = 'invalid';
  else if (submitted) conversation = 'success';
  else if (ticketOpen) conversation = 'waiting';
  else if (record !== undefined) conversation = 'active';

  let confirm: NodeState = 'pending';
  if (persisted) confirm = 'success';
  else if (submitted) confirm = 'waiting';

  return {
    facts: record === undefined ? 'pending' : 'success',
    conversation,
    confirm,
    persist: persisted ? 'success' : 'pending',
  };
}

// The child step's own node state — the aggregate over its stages.
export function aggregateAssessmentState(stages: Record<AssessmentStageKey, NodeState>): NodeState {
  const values = Object.values(stages);
  if (values.every((v) => v === 'success')) return 'success';
  // A rejected conversation stage outranks a stale/parallel `waiting` stage
  // for the same reason as everywhere else in this file: the git-derived
  // fact is authoritative, an open ticket is not.
  if (values.includes('invalid')) return 'invalid';
  if (values.includes('waiting')) return 'waiting';
  if (values.includes('active')) return 'active';
  if (values.includes('failed')) return 'failed';
  if (values.includes('success')) return 'active';
  return 'pending';
}

// What `crStepState` reads of a snapshot — a whole `CrSnapshot` satisfies it,
// and the graph, which is handed the parts, builds one from its props.
export interface StepStateInputs {
  readonly projection: CrSnapshot['projection'];
  readonly crActivityRecords: ActivityRecordRow[];
  readonly openTickets: readonly InteractiveTicketRow[];
  readonly phases: readonly PhaseSnapshot[];
  readonly previewWait?: PreviewWait | null | undefined;
}

// `preview_deploy` while its CR waits for a preview lease
// (_plans/rogo-preview-cap-and-build.md, 4.5). The snapshot's `previewWait` is
// set only while the CR is at that step, so it outranks the step's previous
// run (a redo's earlier deploy): the step is in line again, not done.
export function isQueuedForPreview(step: WorkflowStepRow, snapshot: StepStateInputs): boolean {
  return step.kind === 'activity' && previewWaitOfActivity(step.activityType, snapshot) !== null;
}

// The wait the detail panel's card shows, for the step it is on: only
// `preview_deploy` waits for a preview slot.
export function previewWaitOfActivity(
  activityType: string,
  snapshot: Pick<StepStateInputs, 'previewWait' | 'projection'>,
): PreviewWait | null {
  if (
    activityType !== 'preview_deploy' ||
    snapshot.projection.state.park?.kind !== 'preview_wait' ||
    snapshot.previewWait == null
  )
    return null;
  return { ...snapshot.previewWait, since: snapshot.projection.state.park.since };
}

/**
 * The state of one CR-level step, for every view that lists them (the step
 * rail, the graph, the plan-progress stage strip). The intake is a child
 * workflow with no phase rows, so `deriveStepStatus` alone would read it as
 * pending forever; its state is the aggregate of its own four stages. A
 * `preview_deploy` waiting for a preview slot is `queued`. Derived here once
 * so the rail, the graph and the strip cannot disagree about the same step.
 */
export function crStepState(step: WorkflowStepRow, snapshot: StepStateInputs): NodeState {
  return projectedStepState(step, snapshot.projection);
}

// The record a step's meta line describes: the last one of that activity
// type — the seat — in the workflow step's records of the current run
// (`runTree.ts`'s `WorkflowStepRecords`), so a redo shows the latest round and
// the same type in another step (the developer of a phase, the final review's
// fixer) is never this step's. A plain list (the fallback, or a caller's own
// scope) is read the old way, by type. A step record (`latestStepRecord`):
// a panel member's run is never the step's, and a panel with no consolidator
// record yet is its stand-in — so the rail and the graph read the step running,
// or failed, rather than the previous run or a member's verdict.
export function latestRecordFor(
  activityType: string | null,
  records: StepRecordsInput,
): ActivityRecordRow | undefined {
  if (activityType === null) return undefined;
  return latestStepRecord(recordsOf(records), activityType);
}

// Started and not yet finished — the only case a clock has to tick for.
// Accepts a node's data too, where both stamps may be absent (no record).
export function isRunning(r: {
  readonly startedAt?: string | null | undefined;
  readonly completedAt?: string | null | undefined;
}): boolean {
  return typeof r.startedAt === 'string' && r.completedAt === null;
}

export function snapshotHasRunning(snapshot: CrSnapshot): boolean {
  return (
    snapshot.projection.state.lifecycle.kind === 'active' &&
    snapshot.projection.state.park === null &&
    !snapshot.projection.state.control.paused &&
    Object.values(snapshot.projection.state.steps).some((step) => step.status === 'running')
  );
}

export function durationFor(
  activityType: string | null,
  records: StepRecordsInput,
  nowMs: number | null,
): string | undefined {
  const latest = latestRecordFor(activityType, records);
  if (latest === undefined) return undefined;
  return formatDuration(latest.startedAt, latest.completedAt, nowMs) ?? undefined;
}

export function summaryFor(
  activityType: string | null,
  records: StepRecordsInput,
): string | undefined {
  const latest = latestRecordFor(activityType, records);
  const summary = turnHeadline(latest) ?? levelRecordOf(latest)?.summary;
  return typeof summary === 'string' && summary !== '' ? summary : undefined;
}

// ── Panel steps as a group (in-session-doer-validation 11.2) ─────────────
// A panel's members never get a step of their own in the definition, so
// neither view had a node for them: the operator could not find m1 and m2
// on CR-5. Both views list them under the step they ran for, from the ONE
// structure below, with ids shared between the two. The step's state and
// the gate's counts stay the consolidator's (`deriveStepStatus` reads step
// records only); a member row is a way to its own run, never a vote.

// Between the node a panel hangs off and a panel row under it.
const PANEL_ROW_MARK = '~';

/** A panel member's row under the node its panel hangs off. */
export function panelMemberNodeId(ownerNodeId: string, memberRecordId: string): string {
  return `${ownerNodeId}${PANEL_ROW_MARK}member-${memberRecordId}`;
}

/** The consolidator's row under the node its panel hangs off. */
export function panelConsolidatorNodeId(ownerNodeId: string): string {
  return `${ownerNodeId}${PANEL_ROW_MARK}consolidator`;
}

/** The node a panel row hangs off; any other node id is its own. */
export function panelOwnerNodeId(nodeId: string): string {
  const at = nodeId.indexOf(PANEL_ROW_MARK);
  return at === -1 ? nodeId : nodeId.slice(0, at);
}

/**
 * Whether a node shows as selected: it is the selection, or the selection is
 * a panel row under it — or under one of its gate's reviewers, which the
 * graph draws inside the gate's node.
 */
export function nodeHoldsSelection(nodeId: string, selected: string | null): boolean {
  if (selected === null) return false;
  if (selected === nodeId) return true;
  const owner = panelOwnerNodeId(selected);
  return owner !== selected && (owner === nodeId || owner.startsWith(`${nodeId}--`));
}

/** One run of a panel, as both views list it. */
export interface PanelGroupRun {
  readonly nodeId: string;
  readonly family: string | null;
  readonly verdict: string | null;
  readonly state: NodeState;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

export interface PanelGroupMember extends PanelGroupRun {
  readonly key: string;
  readonly selection: PanelMemberSelection;
}

/** A panel step's group: its members, by key, and the consolidator that delivered. */
export interface PanelGroup {
  // The node the group hangs off: the step's, or its gate reviewer's.
  readonly ownerNodeId: string;
  readonly activityType: string;
  readonly title: string;
  // "2 + 1" — the badge on the node and the rail row.
  readonly shape: string;
  readonly members: readonly PanelGroupMember[];
  // Null while the members run, or after one did not deliver.
  readonly consolidator: PanelGroupRun | null;
  // Why there is no consolidator yet; null once there is one.
  readonly pendingNote: string | null;
}

function groupRun(nodeId: string, record: ActivityRecordRow): PanelGroupRun {
  return {
    nodeId,
    family: ranOnFamily(record),
    verdict: runVerdictOf(record) ?? correctedVerdictWords(record),
    state: deriveRecordState(record),
    startedAt: record.startedAt,
    completedAt: record.completedAt,
  };
}

function panelGroup(
  ownerNodeId: string,
  activityType: string,
  records: readonly ActivityRecordRow[],
  labels: ActivityLabels,
): PanelGroup[] {
  const run = latestPanelRun(activityType, records);
  if (run === null) return [];
  return [
    {
      ownerNodeId,
      activityType,
      title: activityLabel(labels, activityType),
      shape: panelShapeLabel(run),
      members: run.members.map((m) => ({
        ...groupRun(panelMemberNodeId(ownerNodeId, m.id), m),
        key: panelMemberKey(m) ?? 'member',
        selection: panelMemberSelection(m),
      })),
      consolidator:
        run.consolidator === null
          ? null
          : groupRun(panelConsolidatorNodeId(ownerNodeId), run.consolidator),
      pendingNote: consolidatorPendingNote(run),
    },
  ];
}

/**
 * The panels behind one step, latest run each: an activity's own, or — for a
 * gate — each reviewer's, hung off that reviewer's row when the gate lists
 * reviewers (two or more), else off the gate's own. `input` is the step's
 * records in the current run (`runTree.ts`), or a scope's (the CR's, or its
 * phase's), members in. Empty for a step no panel ran.
 */
export function panelGroupsFor(
  step: WorkflowStepRow,
  stepNodeId: string,
  input: StepRecordsInput,
  labels: ActivityLabels = EMPTY_LABELS,
): PanelGroup[] {
  const records = recordsOf(input);
  if (step.kind === 'activity') {
    return panelGroup(stepNodeId, step.activityType, records, labels);
  }
  if (step.kind !== 'gate_cycle') return [];
  const validators = gateValidatorsFor(step, records);
  return validators.flatMap((activityType) =>
    panelGroup(
      validators.length >= 2 ? gateReviewerNodeId(stepNodeId, activityType) : stepNodeId,
      activityType,
      records,
      labels,
    ),
  );
}
