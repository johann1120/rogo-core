'use client';

import {
  projectedPhaseStatus,
  projectedPhases,
  projectedStepState,
} from '@/change-requests/lib/projectedState';

// The compact step rail — the CR workflow as a narrow vertical list of cards
// instead of the React Flow canvas, so the detail panel gets the rest of the
// width. Same node ids and same derived states as WorkflowGraph (both read
// ./WorkflowGraph/stepMeta), so selection survives a switch between the two.
// One difference: the graph fans the intake out into its four stages; the rail
// does not — every stage row selected the same intake panel, so the rows said
// nothing the intake card's state icon did not.
//
// A panel step (in-session-doer-validation 11.2) folds out into one row per
// member — its key, the family it ran on, its verdict — and the consolidator,
// from `panelGroupsFor`, the structure the graph's badge reads too. A member
// row selects that member's own run, read-only (`onSelectMember`); the step's
// row keeps the consolidator's state.

import { type ReactNode, useId, useState } from 'react';
import { activityLabel, activityLabels } from '@/change-requests/lib/activityLabel';
import {
  cyclesRunFor,
  gateValidatorsFor,
  leftOutOfRound,
  SKIPPED_BEHIND_CHECK,
} from '@/change-requests/lib/gateValidators';
import type { PanelMemberSelection } from '@/change-requests/lib/panel';
import {
  runTreeReader,
  type StepRecordsInput,
  type WorkflowStepRecords,
} from '@/change-requests/lib/runTree';
import { Button } from '@/shared/components/ui/button';
import { Pill } from '@/shared/components/ui/pill';
import { useNowSeconds } from '@/shared/hooks/useNow';
import { formatDuration } from '@/shared/lib/formatDuration';
import {
  NODE_STATE,
  PANEL_SHAPE_CHIP,
  reviewVerdictChip,
  reviewVerdictLabel,
} from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import {
  BASE_VERIFICATION_ACTIVITY,
  BASE_VERIFICATION_NODE_ID,
  BASE_VERIFICATION_TITLE,
  baseVerificationDeliveryError,
  baseVerificationView,
  deliveryErrorLine,
  formatBaseDuration,
} from '../../lib/baseVerification';
import type { ActivityRecordRow, CrSnapshot, WorkflowStepRow } from '../../lib/snapshotTypes';
import { deriveRecordState, type NodeState } from '../WorkflowDiagram/deriveStepStatus';
import {
  crStepState,
  durationFor,
  gateReviewerNodeId,
  isRequestIntakeStep,
  latestRecordFor,
  type PanelGroup,
  type PanelGroupRun,
  panelConsolidatorNodeId,
  panelGroupsFor,
  phaseGroupId,
  phaseStepNodeId,
  primaryActivityType,
  ranActivityTypes,
  renderableSteps,
  snapshotHasRunning,
  stepTitle,
  waitingTypes,
} from '../WorkflowGraph/stepMeta';
import { type StepRedo, useRedo } from './RedoHost';
import { stepHeadline } from './stepHeadline';
import { roundsOfStep } from './stepRounds';

interface RailRow {
  readonly nodeId: string;
  readonly activityType: string | null;
  readonly title: string;
  readonly meta: string | undefined;
  // The one fact that classifies what the step did — see stepHeadline.ts.
  readonly headline: string | null;
  readonly state: NodeState;
  // A phase's own header row — structure, not a selectable step.
  readonly isGroup: boolean;
  // How many levels the row sits under: 0 a CR step, 1 a phase's header or a CR gate's own row,
  // 2 a phase's step, and one more for each gate or panel it hangs off. One guide line per level.
  readonly depth: number;
  // The step a dev seed stood in for: it never ran in THIS run, but its
  // records and documents were copied in, so the row is real and selectable
  // and says where its results came from.
  readonly seeded: boolean;
  // A gate's own reviewers hang off its row and fold away with it. `null` for
  // every other row.
  readonly parentNodeId?: string;
  // How many rounds the row's step ran in the run shown — as many as its card's Round tabs
  // (`roundsOfStep`): a reviewer's row under a gate, the rounds it held a seat in. `null` on a
  // row with no card of its own (a phase's header, a panel's row).
  readonly rounds: number | null;
  // A panel step's "2 + 1", on the row its members fold out of.
  readonly panelShape?: string;
  // A panel's own row, under its step's: a member or the consolidator.
  readonly panel?: PanelRowFacts;
  // The step a "Redo from here" on this row redoes from: its index in its definition and its
  // phase (null: a CR step). Only a step's own row has one — not a reviewer, a panel's row or a
  // phase's header.
  readonly redoAt?: { readonly stepIndex: number; readonly phaseId: string | null };
}

interface PanelRowFacts {
  readonly role: 'member' | 'consolidator';
  readonly family: string | null;
  readonly verdict: string | null;
  // The member's run, to select; null on the consolidator's row.
  readonly selection: PanelMemberSelection | null;
  // The consolidator has no record yet: why. Its row is then a note.
  readonly pendingNote: string | null;
}

function phaseStateToNode(status: string): NodeState {
  if (status === 'completed') return 'success';
  if (status === 'failed') return 'failed';
  if (status === 'blocked') return 'blocked';
  if (status === 'in_progress') return 'active';
  return 'pending';
}

function headlineFor(activityType: string | null, records: StepRecordsInput): string | null {
  if (activityType === null) return null;
  return stepHeadline(latestRecordFor(activityType, records) ?? null);
}

// A GATE's own headline, not one validator's. `primaryActivityType` picks the
// first validator that ran, so the row spoke for whoever happened to be first
// — on CR-8 that was the cost reviewer, and the row read "approved" while the
// L3 review had returned nothing and the gate had not passed.
function gateHeadline(step: WorkflowStepRow, records: StepRecordsInput): string | null {
  if (step.kind !== 'gate_cycle') return null;
  const expected = gateValidatorsFor(step, records);
  if (expected.length === 0) return null;
  const absent = expected.filter((t) => latestRecordFor(t, records) === undefined);
  if (absent.length === expected.length) return null;
  const leftOut = absent.map((t) => leftOutOfLatestRound(expected, t, records));
  const behindCheck = leftOut.filter((why) => why === SKIPPED_BEHIND_CHECK).length;
  // A concern lens the change did not need was never owed, so it is not in
  // the count either way (`lenses-by-change`).
  const notNeeded = leftOut.filter((why) => why !== null && why !== SKIPPED_BEHIND_CHECK).length;
  const missing = leftOut.filter((why) => why === null).length;
  const owed = expected.length - notNeeded;
  if (missing > 0) {
    const word = missing === 1 ? 'review' : 'reviews';
    return `${String(missing)} of ${String(owed)} ${word} with no result`;
  }
  if (behindCheck > 0) return `review ${SKIPPED_BEHIND_CHECK}`;
  const inWord = owed === 1 ? 'review' : 'reviews';
  const lenses = notNeeded === 1 ? 'lens' : 'lenses';
  return notNeeded > 0
    ? `${String(owed)} ${inWord} in, ${String(notNeeded)} ${lenses} not needed`
    : `${String(owed)} reviews in`;
}

// What a reviewer row with no record says: why the gate left it out, or that
// it was owed and is missing.
function absentHeadline(leftOut: string | null): string {
  return leftOut ?? 'no result';
}

// Why a reviewer that never ran was left out of the gate's latest round — its
// check failed, or it is a lens the change did not need (`leftOutOfRound`) —
// or null when it was owed.
function leftOutOfLatestRound(
  expected: readonly string[],
  activityType: string,
  records: StepRecordsInput,
): string | null {
  return leftOutOfRound(expected, activityType, cyclesRunFor(expected, records), records);
}

// Steps at or below the snapshot's seed boundary were carried in by a dev
// seed rather than run here. `?? -1` and not a default: an absent field means
// no seed, and -1 is below every step index.
// How many rounds the step a row opens ran in the run shown — its card's Round tab count.
type RoundsAt = (nodeId: string, activityType: string) => number | null;

function roundCount(
  snapshot: CrSnapshot,
  activityType: string | null,
  phaseId: string | null,
  nodeId: string,
): number | null {
  if (activityType === null) return null;
  return roundsOfStep(snapshot, activityType, phaseId, nodeId).length;
}

function isSeeded(step: WorkflowStepRow, snapshot: CrSnapshot): boolean {
  return step.stepIndex <= (snapshot.seededThroughStepIndex ?? -1);
}

function crStepRow(
  step: WorkflowStepRow,
  snapshot: CrSnapshot,
  nowMs: number | null,
  records: WorkflowStepRecords,
): RailRow {
  const at = primaryActivityType(step, ranActivityTypes(records));
  const seeded = isSeeded(step, snapshot);
  if (isRequestIntakeStep(step)) {
    return {
      nodeId: step.id,
      activityType: 'request_intake',
      title: stepTitle(step, activityLabels(snapshot)),
      meta: durationFor('request_intake', records, nowMs),
      headline: headlineFor('request_intake', records),
      state: crStepState(step, snapshot),
      isGroup: false,
      depth: 0,
      seeded,
      rounds: roundCount(snapshot, 'request_intake', null, step.id),
    };
  }
  return {
    nodeId: step.id,
    activityType: at,
    redoAt: { stepIndex: step.stepIndex, phaseId: null },
    title:
      step.kind === 'child_workflow'
        ? `phases (×${String(snapshot.phases.length)})`
        : stepTitle(step, activityLabels(snapshot)),
    meta: durationFor(at, records, nowMs),
    headline: gateHeadline(step, records) ?? headlineFor(at, records),
    state: crStepState(step, snapshot),
    isGroup: false,
    depth: 0,
    seeded,
    rounds: roundCount(snapshot, at, null, step.id),
  };
}

function phaseRows(snapshot: CrSnapshot, nowMs: number | null): RailRow[] {
  const rows: RailRow[] = [];
  const labels = activityLabels(snapshot);
  const tree = runTreeReader(snapshot);
  for (const ps of projectedPhases(snapshot)) {
    const waiting = waitingTypes(snapshot.openTickets, ps.phase.id);
    rows.push({
      nodeId: phaseGroupId(ps.phase.id),
      activityType: null,
      title: `Phase ${String(ps.phase.phaseNumber)}: ${ps.phase.phaseName}`,
      meta: undefined,
      headline: null,
      state: phaseStateToNode(projectedPhaseStatus(snapshot.projection, ps.phase.id)),
      isGroup: true,
      depth: 1,
      seeded: false,
      rounds: null,
    });
    for (const pstep of renderableSteps(snapshot.phaseWorkflowDefinition.steps)) {
      // The step's own records in the current run: phase 1's developer is not phase 2's.
      const records = tree.step(pstep, ps.phase.id);
      const phaseRoundsAt: RoundsAt = (nodeId, type) =>
        roundCount(snapshot, type, ps.phase.id, nodeId);
      const pat = primaryActivityType(pstep, ranActivityTypes(records));
      const stepRows: RailRow[] = [
        {
          nodeId: phaseStepNodeId(ps.phase.id, pstep.id),
          activityType: pat,
          redoAt: { stepIndex: pstep.stepIndex, phaseId: ps.phase.id },
          title: stepTitle(pstep, labels),
          meta: durationFor(pat, records, nowMs),
          headline: gateHeadline(pstep, records) ?? headlineFor(pat, records),
          state: projectedStepState(pstep, snapshot.projection, ps.phase.id),
          isGroup: false,
          depth: 2,
          seeded: false,
          rounds: roundCount(snapshot, pat, ps.phase.id, phaseStepNodeId(ps.phase.id, pstep.id)),
        },
        // Code review is a gate inside a phase — same expansion, same reason.
        // Its producer seat, from the run tree only: without it a phase had no producer row.
        ...(records.source === 'run_tree'
          ? gateProducerRows(
              pstep,
              snapshot.phaseWorkflowDefinition.steps,
              records,
              labels,
              nowMs,
              waiting,
              phaseRoundsAt,
              () => phaseStepNodeId(ps.phase.id, pstep.id),
              3,
            )
          : []),
        ...gateReviewRows(
          pstep,
          records,
          labels,
          nowMs,
          () => phaseStepNodeId(ps.phase.id, pstep.id),
          waiting,
          phaseRoundsAt,
          3,
        ),
      ];
      rows.push(
        ...withPanelRows(
          stepRows,
          panelGroupsFor(pstep, phaseStepNodeId(ps.phase.id, pstep.id), records, labels),
          nowMs,
        ),
      );
    }
  }
  return rows;
}

function panelRunRow(
  ownerNodeId: string,
  run: PanelGroupRun,
  title: string,
  activityType: string,
  facts: PanelRowFacts,
  depth: number,
  nowMs: number | null,
): RailRow {
  return {
    parentNodeId: ownerNodeId,
    nodeId: run.nodeId,
    activityType,
    title,
    meta: formatDuration(run.startedAt, run.completedAt, nowMs) ?? undefined,
    headline: run.family === null ? 'family not recorded' : `ran on ${run.family}`,
    state: run.state,
    isGroup: false,
    depth,
    seeded: false,
    rounds: null,
    panel: facts,
  };
}

// One panel's rows: each member, then the consolidator — its run, or a note
// saying why it has none yet (a stand-in's panel still lists its members).
function panelRows(group: PanelGroup, depth: number, nowMs: number | null): RailRow[] {
  const members = group.members.map((m) =>
    panelRunRow(
      group.ownerNodeId,
      m,
      m.key,
      group.activityType,
      {
        role: 'member',
        family: m.family,
        verdict: m.verdict,
        selection: m.selection,
        pendingNote: null,
      },
      depth,
      nowMs,
    ),
  );
  const { consolidator } = group;
  const consolidatorRow: RailRow =
    consolidator === null
      ? {
          parentNodeId: group.ownerNodeId,
          nodeId: panelConsolidatorNodeId(group.ownerNodeId),
          activityType: null,
          title: 'consolidator',
          meta: undefined,
          headline: group.pendingNote,
          state: 'pending',
          isGroup: false,
          depth,
          seeded: false,
          rounds: null,
          panel: {
            role: 'consolidator',
            family: null,
            verdict: null,
            selection: null,
            pendingNote: group.pendingNote,
          },
        }
      : panelRunRow(
          group.ownerNodeId,
          consolidator,
          'consolidator',
          group.activityType,
          {
            role: 'consolidator',
            family: consolidator.family,
            verdict: consolidator.verdict,
            selection: null,
            pendingNote: null,
          },
          depth,
          nowMs,
        );
  return [...members, consolidatorRow];
}

// A step's rows with each panel's rows right under the row it hangs off, and
// that row marked with the panel's shape.
function withPanelRows(
  stepRows: readonly RailRow[],
  groups: readonly PanelGroup[],
  nowMs: number | null,
): RailRow[] {
  if (groups.length === 0) return [...stepRows];
  return stepRows.flatMap((row) => {
    const group = groups.find((g) => g.ownerNodeId === row.nodeId);
    if (group === undefined) return [row];
    return [{ ...row, panelShape: group.shape }, ...panelRows(group, row.depth + 1, nowMs)];
  });
}

function reviewerRowState(record: ActivityRecordRow | null, ticketOpen: boolean): NodeState {
  if (record !== null) return deriveRecordState(record);
  return ticketOpen ? 'waiting' : 'blocked';
}

// A gate collapsed to one row hid its reviewers. Design review at L3 runs
// four, and the row spoke for whichever validator happened to be found first:
// on CR-8 it said "approved" off the cost reviewer while the L3 review had
// produced no verdict at all and the gate had NOT passed. Every reviewer the
// gate expects at the resolved level gets its own row — a reviewer with no
// record included, because that absence is what the collapsed row concealed.
function gateReviewRows(
  step: WorkflowStepRow,
  records: WorkflowStepRecords,
  labels: ReturnType<typeof activityLabels>,
  nowMs: number | null,
  nodeIdFor: (stepId: string) => string,
  waiting: ReadonlySet<string>,
  roundsAt: RoundsAt,
  depth = 1,
): RailRow[] {
  if (step.kind !== 'gate_cycle') return [];
  const expected = gateValidatorsFor(step, records);
  if (expected.length < 2) return [];
  return expected.map((activityType) => {
    const record = latestRecordFor(activityType, records) ?? null;
    // No record is not "pending" here: the gate wanted this reviewer and has
    // nothing from it — UNLESS that reviewer's own ticket is open right now,
    // in which case it is "waiting", not "blocked" (the mirror-image of the
    // step-level bug this row's siblings used to have: there, an open ticket
    // hid a real invalid record; here, nothing could ever surface an open
    // ticket at all because this branch never looked for one) — or the gate
    // never asked it: the round's check failed first, or the change did not
    // need that concern lens.
    const leftOut = record === null ? leftOutOfLatestRound(expected, activityType, records) : null;
    const state: NodeState =
      leftOut === null ? reviewerRowState(record, waiting.has(activityType)) : 'skipped';
    const nodeId = gateReviewerNodeId(nodeIdFor(step.id), activityType);
    return {
      parentNodeId: nodeIdFor(step.id),
      nodeId,
      activityType,
      title: activityLabel(labels, activityType),
      meta: durationFor(activityType, records, nowMs),
      headline: record === null ? absentHeadline(leftOut) : stepHeadline(record),
      // This row is ONE reviewer, so it is scored as one activity. Scoring it
      // through the gate step ran the all-validators aggregate over a single
      // record and returned `blocked` every time — see `deriveRecordState`.
      state,
      isGroup: false,
      depth,
      seeded: false,
      // This reviewer's OWN rounds, not the gate's: the rounds it held a seat in, so a reviewer
      // that approved in round 1 and was not re-run still reads no ×N.
      rounds: record === null ? null : roundsAt(nodeId, activityType),
    };
  });
}

// A gate's producer with no step of its own — the final review's `developer`, who fixes what the
// review rejected — gets a row under the gate once it has run there, before the gate's reviewers:
// without it a fix in progress showed nowhere. A producer with its own step (the architect before
// the design review) is that step's row; one that is also its gate's reviewer (a final review
// frozen before it sent fixes) is its reviewer row. Read from the run tree, the gate's records are
// its own rounds, so its producer seat — a revise in the gate, the architect's or a phase's
// developer's included — is a row of EVERY gate, a phase's too; the producer's own step row keeps
// its own delivery.
function gateProducerRows(
  step: WorkflowStepRow,
  steps: readonly WorkflowStepRow[],
  records: WorkflowStepRecords,
  labels: ReturnType<typeof activityLabels>,
  nowMs: number | null,
  waiting: ReadonlySet<string>,
  roundsAt: RoundsAt,
  nodeIdFor: (stepId: string) => string = (id) => id,
  depth = 1,
): RailRow[] {
  if (step.kind !== 'gate_cycle') return [];
  const producer = step.config.producerActivityType;
  if (step.config.validatorActivityTypes.includes(producer)) return [];
  if (
    records.source === 'fallback' &&
    steps.some((s) => s.kind === 'activity' && s.activityType === producer)
  ) {
    return [];
  }
  const record = latestRecordFor(producer, records) ?? null;
  if (record === null) return [];
  const nodeId = gateReviewerNodeId(nodeIdFor(step.id), producer);
  return [
    {
      parentNodeId: nodeIdFor(step.id),
      nodeId,
      activityType: producer,
      title: activityLabel(labels, producer),
      meta: durationFor(producer, records, nowMs),
      headline: stepHeadline(record),
      state: reviewerRowState(record, waiting.has(producer)),
      isGroup: false,
      depth,
      seeded: false,
      rounds: roundsAt(nodeId, producer),
    },
  ];
}

// The base run's row (early-lint-and-lint-limits Phase 4): first, as it starts with the run and runs
// beside the design steps; running, then what it found. None before it starts.
function baseVerificationRow(snapshot: CrSnapshot): RailRow[] {
  const view = baseVerificationView(snapshot.baseVerification);
  if (view === null) return [];
  return [
    {
      nodeId: BASE_VERIFICATION_NODE_ID,
      activityType: BASE_VERIFICATION_ACTIVITY,
      title: BASE_VERIFICATION_TITLE,
      meta: view.state === 'active' ? undefined : formatBaseDuration(view.durationMs),
      headline: [view.headline, deliveryErrorLine(baseVerificationDeliveryError(snapshot))]
        .filter(Boolean)
        .join(' · '),
      state: view.state,
      isGroup: false,
      depth: 0,
      seeded: false,
      rounds: null,
    },
  ];
}

function buildRows(snapshot: CrSnapshot, nowMs: number | null): RailRow[] {
  const rows: RailRow[] = [...baseVerificationRow(snapshot)];
  const labels = activityLabels(snapshot);
  const waiting = waitingTypes(snapshot.openTickets, null);
  const tree = runTreeReader(snapshot);
  const crRoundsAt: RoundsAt = (nodeId, type) => roundCount(snapshot, type, null, nodeId);
  for (const step of renderableSteps(snapshot.workflowDefinition.steps)) {
    // The step's own records in the current run: the final review's developer is its own.
    const records = tree.step(step, null);
    rows.push(
      ...withPanelRows(
        [
          crStepRow(step, snapshot, nowMs, records),
          ...gateProducerRows(
            step,
            snapshot.workflowDefinition.steps,
            records,
            labels,
            nowMs,
            waiting,
            crRoundsAt,
          ),
          ...gateReviewRows(step, records, labels, nowMs, (id) => id, waiting, crRoundsAt),
        ],
        panelGroupsFor(step, step.id, records, labels),
        nowMs,
      ),
    );
    if (step.kind !== 'child_workflow' || isRequestIntakeStep(step)) continue;
    // The phases child expands inline — the rail's equivalent of the graph's
    // fanned-out phase groups.
    rows.push(...phaseRows(snapshot, nowMs));
  }
  return rows;
}

// Every row a row hangs under, nearest first.
function ancestorsOf(nodeId: string, parentOf: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  for (let at = parentOf.get(nodeId); at !== undefined; at = parentOf.get(at)) out.push(at);
  return out;
}

export function StepRail({
  snapshot,
  selectedNodeId,
  onSelect,
  onSelectMember,
}: {
  readonly snapshot: CrSnapshot;
  readonly selectedNodeId: string | null;
  readonly onSelect: (nodeId: string, activityType: string | null) => void;
  // A panel member's row: that member's own run, beside the step's selection.
  readonly onSelectMember?: (nodeId: string, member: PanelMemberSelection) => void;
}) {
  // Rows are plain elements, so a 1 Hz rebuild while a step runs is cheap.
  const nowSec = useNowSeconds(snapshotHasRunning(snapshot));
  const rows = buildRows(snapshot, nowSec === null ? null : nowSec * 1000);
  // Gates fold their reviewers away by default: four extra rows per gate, on
  // a rail that already carries the whole workflow, buries the steps after
  // it. The gate's own row still states the outcome ("1 of 4 reviews with no
  // result") and its dot still takes the worst reviewer's tone, so nothing
  // the fold hides is news.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const toggle = (nodeId: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  };
  const childCount = new Map<string, number>();
  const parentOf = new Map<string, string>();
  for (const row of rows) {
    if (row.parentNodeId !== undefined) {
      childCount.set(row.parentNodeId, (childCount.get(row.parentNodeId) ?? 0) + 1);
      parentOf.set(row.nodeId, row.parentNodeId);
    }
  }
  // A row shows when every row above it is unfolded. The selection's own
  // rows stay open — a member picked in the graph is on screen here too.
  const open = new Set([
    ...expanded,
    ...(selectedNodeId === null ? [] : ancestorsOf(selectedNodeId, parentOf)),
  ]);
  const visible = rows.filter((row) => ancestorsOf(row.nodeId, parentOf).every((a) => open.has(a)));
  // The page's redo, when the rail sits in its scope: "Redo from here" on every step row.
  const redo = useRedo();

  return (
    // No gap between rows: each row's own `py-px` spaces them, so a level's guide lines join up.
    <nav aria-label="Workflow steps" className="flex flex-col" data-testid="step-rail">
      {visible.map((row) => {
        const s = NODE_STATE[row.state];
        const selected = row.nodeId === selectedNodeId;
        const reviewCount = childCount.get(row.nodeId) ?? 0;
        const isExpanded = open.has(row.nodeId);
        const stepRedo =
          row.redoAt === undefined || redo?.stepRedo === undefined
            ? null
            : redo.stepRedo(row.redoAt.stepIndex, row.redoAt.phaseId);
        const sideBySide = row.panelShape !== undefined || stepRedo !== null;
        if (row.panel !== undefined) {
          return (
            <RailIndent key={row.nodeId} depth={row.depth}>
              <PanelRailRow
                row={row}
                facts={row.panel}
                selected={selected}
                onSelect={onSelect}
                onSelectMember={onSelectMember}
              />
            </RailIndent>
          );
        }
        if (row.isGroup) {
          return (
            <RailIndent key={row.nodeId} depth={row.depth}>
              <div className="mt-2 flex items-center gap-2 px-2 py-1 text-xs font-medium text-muted-foreground">
                <span className={s.dot}>{s.icon}</span>
                <span className="truncate">{row.title}</span>
              </div>
            </RailIndent>
          );
        }
        return (
          // One card per step: the title line, and under it the one fact
          // that classifies what the step did. Amber means now: the selected
          // card gets the accent left edge — the same signal the graph's
          // selected ring and the plan strip's active phase use.
          <RailIndent key={row.nodeId} depth={row.depth}>
            <div
              data-testid="step-rail-card"
              className={cn(
                'rounded-md border border-l-2',
                selected && 'border-l-accent',
                sideBySide && 'flex items-start',
              )}
            >
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="step-rail-item"
                aria-current={selected ? 'step' : undefined}
                onClick={() => {
                  // A gate row both selects and folds: one target, and the
                  // reviewers appear where the reader is already looking.
                  if (reviewCount > 0) toggle(row.nodeId);
                  onSelect(row.nodeId, row.activityType);
                }}
                aria-expanded={reviewCount > 0 ? isExpanded : undefined}
                className={cn(
                  'h-auto flex-col items-stretch gap-0.5 py-1.5 text-left',
                  sideBySide ? 'min-w-0 flex-1' : 'w-full',
                  selected ? 'text-foreground' : 'text-muted-foreground',
                )}
              >
                <span className="flex items-center gap-2">
                  <span className={`shrink-0 leading-none ${s.dot}`}>{s.icon}</span>
                  <span className="min-w-0 flex-1 truncate" title={row.title}>
                    {row.title}
                  </span>
                  {reviewCount > 0 && (
                    <span
                      aria-hidden
                      className="shrink-0 text-xs leading-none text-muted-foreground"
                    >
                      {isExpanded ? '▾' : '▸'}
                      {row.panelShape === undefined ? ` ${String(reviewCount)}` : ''}
                    </span>
                  )}
                  {/* A seeded step's ✓ is real — its record and its document
                    are on this CR — but this run did not produce them. The
                    tag says so where the duration would otherwise imply the
                    run spent that time. */}
                  {row.seeded && (
                    <span
                      className="shrink-0 rounded-sm bg-accent/10 px-1 text-accent"
                      data-testid="step-rail-seeded"
                    >
                      seeded
                    </span>
                  )}
                  {/* The round, and only when there has been more than one.
                    A gate that passed first time is the common case and a
                    "×1" on every step would be noise; "×2" is the whole
                    signal — this design was reviewed, sent back, and
                    reviewed again. The title carries the long form for a
                    reader who needs it. */}
                  {row.rounds !== null && row.rounds > 1 && (
                    <span
                      className="shrink-0 rounded-sm bg-muted px-1 tabular-nums text-muted-foreground"
                      data-testid="step-rail-cycle"
                      title={`${String(row.rounds)} rounds in this run — this step ran again after a review sent it back or a redo`}
                    >
                      ×{row.rounds}
                    </span>
                  )}
                  {row.meta !== undefined && (
                    <span className="shrink-0 tabular-nums text-muted-foreground">{row.meta}</span>
                  )}
                </span>
                {row.headline !== null && (
                  <span
                    className="truncate pl-5 font-normal text-muted-foreground"
                    data-testid="step-rail-headline"
                  >
                    {row.headline}
                  </span>
                )}
              </Button>
              {/* A panel's members and its consolidator, folded under the row.
                Beside the row's button, not in it: a shape, not the step's
                name, so it stays out of what the button says. */}
              {row.panelShape !== undefined && (
                <Pill
                  className={cn('mt-1.5 mr-2 shrink-0 px-1 py-0 tabular-nums', PANEL_SHAPE_CHIP)}
                  data-testid="step-rail-panel-shape"
                  title="panel members + consolidator"
                >
                  {row.panelShape}
                </Pill>
              )}
              {stepRedo !== null && row.redoAt !== undefined && (
                <RedoFromHere
                  stepRedo={stepRedo}
                  title={row.title}
                  onRedo={() => {
                    if (row.redoAt !== undefined) redo?.open({ at: row.redoAt });
                  }}
                />
              )}
            </div>
          </RailIndent>
        );
      })}
    </nav>
  );
}

// The levels a row sits under, drawn: one thin vertical guide per level, so a gate's reviewers
// and its developer read as the gate's children and a phase's steps as the phase's. Rows sit
// flush (the nav has no gap), so a level's guides join into one line from its first row to its
// last, and a fold closing ends the line.
function RailIndent({ depth, children }: { readonly depth: number; readonly children: ReactNode }) {
  return (
    <div className="flex py-px" data-depth={depth}>
      {/* One guide per nesting level, named for the level it draws. */}
      {Array.from({ length: depth }, (_, level) => `level-${String(level + 1)}`).map((guide) => (
        <span
          key={guide}
          aria-hidden
          className="ml-1.5 w-2 shrink-0 border-l border-muted-foreground/30"
          data-testid="step-rail-guide"
        />
      ))}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

// "Redo from here" (an ↺ beside a step's row, _plans/one-redo-always-available.md 4.1): it opens the
// page's redo dialog on this step, with optional instructions. A step the api refuses is greyed,
// its reason the tooltip (on a wrapper: a disabled button takes no pointer) and its accessible
// description.
function RedoFromHere({
  stepRedo,
  title,
  onRedo,
}: {
  readonly stepRedo: StepRedo;
  readonly title: string;
  readonly onRedo: () => void;
}) {
  const reasonId = useId();
  const refused = stepRedo.refusal !== null;
  // Icon-sized, so a row is no taller and its title keeps its width; the name stays whole for a
  // screen reader. `relative`: the reason's sr-only span is absolutely placed, and inside the
  // rail's scroll box it would otherwise stretch the page from a row scrolled out of view.
  return (
    <span
      className="relative mt-1 mr-1 shrink-0"
      title={refused ? `Cannot redo from here: ${stepRedo.refusal}` : undefined}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-6 text-muted-foreground"
        data-testid="step-rail-redo"
        aria-label={`Redo from here: ${title}`}
        aria-describedby={refused ? reasonId : undefined}
        title={
          refused ? undefined : `Redo from here: ${stepRedo.label}, with optional instructions`
        }
        disabled={refused}
        onClick={onRedo}
      >
        <span aria-hidden>↺</span>
      </Button>
      {refused && (
        <span id={reasonId} className="sr-only">
          {`Cannot redo from here: ${stepRedo.refusal}`}
        </span>
      )}
    </span>
  );
}

// A panel's own row under its step's: a member (key, the family it ran on,
// its verdict) selects that member's run; the consolidator's selects the step,
// whose record it is; a consolidator that has not run is a note.
function PanelRailRow({
  row,
  facts,
  selected,
  onSelect,
  onSelectMember,
}: {
  readonly row: RailRow;
  readonly facts: PanelRowFacts;
  readonly selected: boolean;
  readonly onSelect: (nodeId: string, activityType: string | null) => void;
  readonly onSelectMember: ((nodeId: string, member: PanelMemberSelection) => void) | undefined;
}) {
  const s = NODE_STATE[row.state];
  const testId = facts.role === 'member' ? 'step-rail-member' : 'step-rail-consolidator';
  const wrap = cn('rounded-md border border-l-2', selected && 'border-l-accent');
  if (facts.role === 'consolidator' && facts.pendingNote !== null) {
    return (
      <div className={cn(wrap, 'px-3 py-1.5 text-xs text-muted-foreground')} data-testid={testId}>
        <span className="flex items-center gap-2">
          <span className={`shrink-0 leading-none ${s.dot}`}>{s.icon}</span>
          <span className="font-mono">consolidator</span>
        </span>
        <span className="block pl-5">{facts.pendingNote}</span>
      </div>
    );
  }
  const { selection } = facts;
  return (
    <div className={wrap} data-testid={testId} data-node-id={row.nodeId}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-testid={`${testId}-item`}
        aria-current={selected ? 'step' : undefined}
        aria-label={facts.role === 'member' ? `panel member ${row.title}` : 'panel consolidator'}
        onClick={() => {
          if (selection === null) onSelect(row.nodeId, row.activityType);
          else onSelectMember?.(row.nodeId, selection);
        }}
        className={`h-auto w-full flex-col items-stretch gap-0.5 py-1.5 text-left ${
          selected ? 'text-foreground' : 'text-muted-foreground'
        }`}
      >
        <span className="flex items-center gap-2">
          <span className={`shrink-0 leading-none ${s.dot}`}>{s.icon}</span>
          <span className="min-w-0 flex-1 truncate font-mono">{row.title}</span>
          {facts.verdict !== null && (
            <Pill className={cn('shrink-0', reviewVerdictChip(facts.verdict))}>
              {reviewVerdictLabel(facts.verdict)}
            </Pill>
          )}
          {row.meta !== undefined && (
            <span className="shrink-0 tabular-nums text-muted-foreground">{row.meta}</span>
          )}
        </span>
        {row.headline !== null && (
          <span className="truncate pl-5 font-normal text-muted-foreground">{row.headline}</span>
        )}
      </Button>
    </div>
  );
}
