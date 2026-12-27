'use client';

// The wide detail panel of the CR view — ONE card per step. Selecting a node
// fills this with the step's derived state (git-derived done-ness: derived
// from the record's projection + the open ticket, never `record.status`
// verbatim), the actions the step owes you, and its DELIVERABLES: the
// committed `result.*` listed first (only when no bespoke panel already
// covers it), then the other files the step wrote — every one a `FileRow`
// that opens in a dialog, never rendered open on the card (rule 3). The
// plumbing (prompt, workflow args, raw output, transcript, tokens) sits at
// the back in trailing tabs and a Technical details fold.
//
// Two rules, learned from a panel full of tabs that each said nothing:
//   - A tab with no content is not shown at all.
//   - Every tab shows the REAL thing.
//
// A panel member picked in the rail or the graph (in-session-doer-validation
// 11.2) gets its own card here instead: that member's run, read-only — no
// ticket, no actions, no cycle picker — under a "Panel member m2 of <step>"
// header with a way back to the step. The step's card stays the
// consolidator's.

import { type RedoRequestView, storedReleasePlanSchema } from '@rogo/api-schemas';
import { countOf } from '@rogo/api-schemas/primitives';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { useSharedPhaseChanges } from '@/change-requests/features/changes/api';
import { activityLabel, activityLabels } from '@/change-requests/lib/activityLabel';
import {
  BASE_VERIFICATION_ACTIVITY,
  baseVerificationDeliveryError,
  baseVerificationRecords,
} from '@/change-requests/lib/baseVerification';
import { levelRecordOf } from '@/change-requests/lib/delivery';
import type { FileChangeFacts } from '@/change-requests/lib/fileChanges';
import {
  type PanelMemberSelection,
  type PanelView,
  panelMemberKey,
  panelMemberRecord,
  panelViewFor,
  ranAsAgentId,
  ranOnFamily,
  runVerdictOf,
  stepRecords,
} from '@/change-requests/lib/panel';
import {
  supersededRecordIds,
  type VerdictStanding,
  verdictStanding,
} from '@/change-requests/lib/provisionalVerdict';
import { cycleOf } from '@/change-requests/lib/recordCycle';
import {
  runTreeReader,
  type StepRoundRecords,
  shownWorkflowStep,
} from '@/change-requests/lib/runTree';
import { deriveStepState, queuedStepState, type StepState } from '@/change-requests/lib/stepState';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { LocalTime } from '@/shared/components/ui/local-time';
import { Markdown } from '@/shared/components/ui/markdown';
import { Pill } from '@/shared/components/ui/pill';
import { useNowSeconds } from '@/shared/hooks/useNow';
import { correlatedFetch } from '@/shared/lib/correlation';
import { formatDuration } from '@/shared/lib/formatDuration';
import { formatUsage } from '@/shared/lib/formatUsage';
import {
  AGENT_VOICE,
  reviewTurnChip,
  reviewVerdictChip,
  reviewVerdictLabel,
} from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import type {
  ActivityRecordRow,
  ActivitySessionStats,
  CrSnapshot,
  InteractiveTicketRow,
  PhaseSnapshot,
} from '../../lib/snapshotTypes';
import { isRunning, phaseStepNodeId, previewWaitOfActivity } from '../WorkflowGraph/stepMeta';
import { BaseVerificationResults } from './BaseVerificationResults';
import { type CycleOption, CyclePicker, cycleOptions, leftOutCycles } from './CyclePicker';
import { DeliverablePreview, deliverablePreview } from './DeliverablePreview';
import { DetailedDesignPanel } from './DetailedDesignPanel';
import { deriveGateSummary } from './deriveGateSummary';
import { DesignTriagePanel } from './design/DesignTriagePanel';
import { SolutionDesignPanel } from './design/SolutionDesignPanel';
import { DeveloperPanel } from './developer/DeveloperPanel';
import { VerificationPanel } from './developer/VerificationPanel';
import { GateExhaustedBanner, passedGateExhaustionFor } from './GateExhaustedBanner';
import { GateSummary } from './GateSummary';
import { DocumentDialog } from './kit/DocumentDialog';
import { FileDialog } from './kit/FileDialog';
import { FileRow } from './kit/FileRow';
import { MapChangeNote } from './MapChangeNote';
import { deriveMapChange } from './mapChange';
import { PanelSection } from './PanelSection';
import { PreviewWaitBanner } from './PreviewWaitBanner';
import type { PanelFileProps } from './panelFileProps';
import { PhasePlannerPanel } from './planning/PhasePlannerPanel';
import { PlanningTriagePanel } from './planning/PlanningTriagePanel';
import { ReleasePlanPanel } from './planning/ReleasePlanPanel';
import { RecordedCheckWaivers } from './RecordedCheckWaivers';
import { whoWords } from './RedoHistory';
import { ReviewPanel } from './ReviewPanel';
import { CodeReviewPanel } from './review/CodeReviewPanel';
import { CrClosePanel } from './review/CrClosePanel';
import { CrReviewPanel } from './review/CrReviewPanel';
import { PhaseClosePanel } from './review/PhaseClosePanel';
import { PreviewDeployPanel } from './review/PreviewDeployPanel';
import { RecordLink } from './review/ReviewAndFix';
import { ReviewerRevisionNote, ReviewTurnNotes } from './review/ReviewTurnNotes';
import { type ReviewFlowContext, recordFinder } from './review/reviewFlowModel';
import { SavedCompletionPanel } from './SavedCompletionPanel';
import { ScopePanel } from './ScopePanel';
import { StepInPanel } from './step-in/StepInPanel';
import {
  contractPayload,
  FOLD_HEADING,
  PanelHeader,
  StepMetaLine,
  StepStateChip,
} from './stepPanelKit';
import { roundsOfStep } from './stepRounds';
import { subscriptionRunLine } from './subscriptionRunLine';
import { closedByRestart } from './summary/failure';
import { type RedoRequests, RoundTab } from './summary/rounds';
import { StateNotice, StepSummary, WaitingForYou } from './summary/StepSummary';
import { TranscriptTab } from './TranscriptTab';

// The card's tabs (activity-view-rework 2.1): Summary (what needs the person, then the step's
// own summary), Detail (today's card, unchanged), one tab per round when the step ran more than
// one in the run shown, then Comments and Transcript — each only with content.
type RoundTabKey = `round-${number}`;
type TabKey = 'summary' | 'detail' | RoundTabKey | 'comments' | 'transcript';

function roundTabKey(round: StepRoundRecords): RoundTabKey {
  return `round-${String(round.number)}` as RoundTabKey;
}

function noop(): void {
  /* the read-only page has nothing to refresh */
}

type PanelComponent = (props: PanelFileProps) => React.ReactElement | null;

// Panels selected by contract, not by activity type: `outputData.contractId`
// is on every structured record (draft or finalized), so a new level or
// concern reviewer under an existing contract is zero web edits. Six review
// activity types submit `design_review@1`, three submit `plan_review@1`,
// three submit `code_review@1` — one row each here, however many activity
// types front them. A contract with no row — a past CR's `refutation@1` or
// `answer_review_questions@1` record, whose runtime is gone
// (obligation-list-review-and-scoped-revision 5.7) — reads through the generic
// summary: its result, its documents and its technical details.
const CONTRACT_PANELS = new Map<string, PanelComponent>([
  ['design_triage@1', DesignTriagePanel],
  ['solution_design@1', SolutionDesignPanel],
  ['detailed_design@1', DetailedDesignPanel],
  ['planning_triage@1', PlanningTriagePanel],
  ['release_plan@1', ReleasePlanPanel],
  ['design_review@1', ReviewPanel],
  ['detailed_design_review@1', ReviewPanel],
  ['plan_review@1', ReviewPanel],
  ['developer@1', DeveloperPanel],
  ['code_review@1', CodeReviewPanel],
  ['cr_review@1', CrReviewPanel],
]);

// Prose and system steps carry no contractId — these register by activity
// type instead.
const ACTIVITY_PANELS = new Map<string, PanelComponent>([
  // Where the change actually landed, against the areas the request named
  // (code-map plan 8.2). On the commit step because that is where it is
  // computed, and so a human sees it without opening the review.
  ['phase_committer', ScopePanel],
  ['local_verification', VerificationPanel],
  ['preview_deploy', PreviewDeployPanel],
  ['phase_closer', PhaseClosePanel],
  ['cr_closer', CrClosePanel],
]);

function contractIdOf(record: ActivityRecordRow | null): string | null {
  return levelRecordOf(record)?.contractId ?? null;
}

// A `Map.get()` result isn't a statically-known component reference, so the
// compiler can't tell it apart from one built fresh every render. Calling it
// as a plain function sidesteps that — same lookup, same fallback, just not
// used as a JSX tag.
// The design steps whose step panel shows their panel under the agent's note.
const DESIGN_STEPS: ReadonlySet<string> = new Set(['solution_architect', 'detailed_design']);

function stepPanelFor(
  activityType: string,
  record: ActivityRecordRow | null,
  changes: ReadonlyMap<string, FileChangeFacts> | undefined,
  loadDiff: ((path: string) => Promise<{ diff: string; truncated: boolean }>) | undefined,
  snapshot: CrSnapshot,
  crId: string,
  apiUrl: string,
  accessToken: string,
  view: Pick<PanelFileProps, 'stepDone' | 'pastCycle' | 'afterNote' | 'reviewFlow'>,
): ReactNode {
  const contractId = contractIdOf(record);
  const Panel =
    (contractId === null ? undefined : CONTRACT_PANELS.get(contractId)) ??
    ACTIVITY_PANELS.get(activityType);
  if (Panel === undefined) return null;
  return (
    <Panel
      record={record}
      changes={changes}
      loadDiff={loadDiff}
      snapshot={snapshot}
      crId={crId}
      apiUrl={apiUrl}
      accessToken={accessToken}
      stepDone={view.stepDone}
      pastCycle={view.pastCycle}
      afterNote={view.afterNote}
      reviewFlow={view.reviewFlow}
    />
  );
}

function hasStepPanelFor(activityType: string, record: ActivityRecordRow | null): boolean {
  const contractId = contractIdOf(record);
  return (
    (contractId !== null && CONTRACT_PANELS.has(contractId)) || ACTIVITY_PANELS.has(activityType)
  );
}

const FIXED_TAB_LABEL: Record<Exclude<TabKey, RoundTabKey>, string> = {
  summary: 'Summary',
  detail: 'Detail',
  comments: 'Comments',
  transcript: 'Transcript',
};

function fixedLabel(key: Exclude<TabKey, RoundTabKey>): string {
  // eslint-disable-next-line security/detect-object-injection -- TabKey union key into a literal map
  return FIXED_TAB_LABEL[key];
}

function isRoundTab(key: TabKey): key is RoundTabKey {
  return key.startsWith('round-');
}

// Comments across every run of the step; the Transcript of the run Detail shows.
function trailingTabs(
  record: ActivityRecordRow | null,
  records: readonly ActivityRecordRow[],
): ('comments' | 'transcript')[] {
  const tabs: ('comments' | 'transcript')[] = [];
  if (records.some((r) => (r.comments?.length ?? 0) > 0)) tabs.push('comments');
  if ((record?.transcript?.length ?? 0) > 0) tabs.push('transcript');
  return tabs;
}

// A round's mark beside its tab's name, when its verdict says it plainly: ✓ approved, ↺ sent
// back. Nothing for a round with no verdict, or one the map does not read.
const ROUND_MARK = new Map<string, string>([
  ['approve', '✓'],
  ['approved', '✓'],
  ['approve_with_conditions', '✓'],
  ['revise', '↺'],
  ['rejected', '↺'],
]);

function roundVerdict(round: StepRoundRecords, activityType: string): string | null {
  const own = round.records.filter((s) => s.record.activityType === activityType);
  for (const seat of own.toReversed()) {
    const verdict = runVerdictOf(seat.record);
    if (verdict !== null) return verdict;
  }
  return null;
}

// The step card's tabs: Summary and Detail always; a tab per round when the step ran more than one
// round in the run shown; then Comments and Transcript when they have content.
function stepTabs(
  rounds: readonly StepRoundRecords[],
  record: ActivityRecordRow | null,
  records: readonly ActivityRecordRow[],
): TabKey[] {
  const roundTabs = rounds.length > 1 ? rounds.map((r) => roundTabKey(r)) : [];
  return ['summary', 'detail', ...roundTabs, ...trailingTabs(record, records)];
}

// "Phase 2" for a phase step's header; null for a change-request step.
function phaseLabelOf(snapshot: CrSnapshot, phaseId: string | null | undefined): string | null {
  if (phaseId == null) return null;
  const phase = snapshot.phases.find((p: PhaseSnapshot) => p.phase.id === phaseId);
  return phase === undefined ? null : `Phase ${String(phase.phase.phaseNumber)}`;
}

function StepTabLabel({
  tabKey,
  rounds,
  activityType,
}: {
  readonly tabKey: TabKey;
  readonly rounds: readonly StepRoundRecords[];
  readonly activityType: string;
}) {
  const round = isRoundTab(tabKey) ? rounds.find((r) => roundTabKey(r) === tabKey) : undefined;
  if (round !== undefined) return <RoundTabLabel round={round} activityType={activityType} />;
  return <>{isRoundTab(tabKey) ? tabKey : fixedLabel(tabKey)}</>;
}

function RoundTabLabel({
  round,
  activityType,
}: {
  readonly round: StepRoundRecords;
  readonly activityType: string;
}) {
  const verdict = roundVerdict(round, activityType);
  const mark = verdict === null ? undefined : ROUND_MARK.get(verdict);
  return (
    <>
      Round {round.number}
      {mark !== undefined && verdict !== null && (
        <span aria-hidden="true" title={reviewVerdictLabel(verdict)} className="ml-1">
          {mark}
        </span>
      )}
    </>
  );
}

// The redo requests that opened a round shown, by id — the run shown's, and only to name the
// person who asked (`requestedBy`), in the redo history's words (`whoWords`: a system's is "the …").
function redoRequestsOf(
  requests: readonly RedoRequestView[] | undefined,
  rounds: readonly StepRoundRecords[],
): RedoRequests | undefined {
  if (requests === undefined) return undefined;
  const ids = new Set(rounds.flatMap((r) => (r.redoRequestId === null ? [] : [r.redoRequestId])));
  return new Map(
    requests
      .filter((r) => ids.has(r.id))
      .map((r) => [r.id, { requestedBy: { name: whoWords(r.requestedBy) } }]),
  );
}

// One round's tab: every round of the step in the run read, and the position of the one the tab
// is for — why it ran, its verdict, the checkpoint it judged and its diff (5.9), what ran in
// between, fixed / still open / new (`RoundTab`).
// It reads the rounds' own records, never the picker's.
function RoundTabBody({
  rounds,
  index,
  activityType,
  phaseId,
  snapshot,
  redoRequests,
  agentNameOf,
}: {
  readonly rounds: readonly StepRoundRecords[];
  readonly index: number;
  readonly activityType: string;
  readonly phaseId: string | null;
  readonly snapshot: CrSnapshot;
  readonly redoRequests?: readonly RedoRequestView[] | undefined;
  readonly agentNameOf: (record: ActivityRecordRow) => string;
}): ReactNode {
  return (
    <div className="flex flex-col gap-4" data-testid="round-tab">
      <RoundTab
        rounds={rounds}
        index={index}
        activityType={activityType}
        phaseId={phaseId}
        gateExhaustions={snapshot.gateExhaustions}
        redoRequests={redoRequestsOf(redoRequests, rounds)}
        gateCheckpoints={snapshot.gateCheckpoints}
        agentNameOf={agentNameOf}
        findRecord={recordFinder(snapshot)}
      />
    </div>
  );
}

// The prompt the agent was actually given, parked on outputData by the
// human-loop notify step (see HumanTaskOutput.prompt).
function promptOf(record: ActivityRecordRow | null): string | null {
  const prompt = levelRecordOf(record)?.record['prompt'];
  return typeof prompt === 'string' && prompt.trim() !== '' ? prompt : null;
}

// An interactive session's terminal text, merged onto the record by the
// ArtifactPersister (`sessionResult`). This is what the agent concluded.
function finalTextOf(record: ActivityRecordRow | null): string | null {
  const session = levelRecordOf(record)?.record['sessionResult'];
  if (typeof session !== 'object' || session === null) return null;
  const text = (session as Record<string, unknown>)['finalText'];
  return typeof text === 'string' && text.trim() !== '' ? text : null;
}

// `<stepId>/cycle-<n>` — stamped on the record by the executor; names the
// step folder whose committed files are this step's deliverables.
function stepKeyOf(record: ActivityRecordRow | null): string | null {
  const key = record?.inputData?.['stepKey'];
  return typeof key === 'string' && key !== '' ? key : null;
}

// `phase_planner` is prose (a rendered `phase-plan.md`, already shown via
// `DeliverablePreview`) — it carries no `delivers` field of its own. That
// text lives one level up, on the release plan's row for this phase number
// (`phases[i] ↔ phase row phaseNumber === i + 1`, the same join key
// `plan-progress/derive.ts` uses).
interface PhasePlannerInfo {
  readonly phaseNumber: number;
  readonly total: number;
  readonly title: string;
  readonly delivers: readonly string[] | null;
}

function phasePlannerInfo(
  snapshot: CrSnapshot,
  record: ActivityRecordRow | null,
): PhasePlannerInfo | null {
  if (record?.phaseId == null) return null;
  const phaseEntry = snapshot.phases.find((p) => p.phase.id === record.phaseId);
  if (phaseEntry === undefined) return null;
  const releaseRecord =
    runTreeReader(snapshot)
      .currentRunRecords(null)
      .findLast((r) => r.activityType === 'release_planner') ?? null;
  const parsed = storedReleasePlanSchema.safeParse(contractPayload(releaseRecord));
  const planPhase = parsed.success
    ? parsed.data.phases[phaseEntry.phase.phaseNumber - 1]
    : undefined;
  return {
    phaseNumber: phaseEntry.phase.phaseNumber,
    total: snapshot.phases.length,
    title: phaseEntry.phase.phaseName,
    delivers: planPhase?.delivers ?? null,
  };
}

// The name of the agent a run ran as: the agents list when the page has one, else the step's
// resolved agent when it is that row, else the model the run names.
function agentNameFor(
  record: ActivityRecordRow,
  agents: readonly AgentName[] | undefined,
  resolved: { readonly agentId: string | null; readonly agentName: string | null } | undefined,
): string {
  const id = ranAsAgentId(record);
  const named = agents?.find((a) => a.id === id)?.name;
  if (named !== undefined) return named;
  if (id !== null && resolved?.agentId === id && resolved.agentName !== null) {
    return resolved.agentName;
  }
  const execution = record.inputData?.['execution'];
  const model =
    typeof execution === 'object' && execution !== null
      ? (execution as Record<string, unknown>)['model']
      : undefined;
  return typeof model === 'string' && model !== '' ? model : 'unknown agent';
}

// The card's state over the derived one: in line for a preview slot.
// A record a restart closed is no failure (activity-view-rework 4.4): its chip reads that the run
// stopped it, by the one rule the Summary's failure line reads (`closedByRestart`). Only the chips
// say so; the state the Summary and Detail read stays the record's own.
function stoppedByRestart(
  snapshot: CrSnapshot,
  record: ActivityRecordRow | null,
  state: StepState,
): StepState {
  if (state.kind !== 'failed' || !closedByRestart(snapshot, record)) return state;
  return { kind: 'ended', label: 'stopped by a restart', reasons: [], receipt: null };
}

function cardState(derived: StepState, over: { readonly queued: boolean }): StepState {
  if (over.queued) return queuedStepState();
  return derived;
}

interface AgentName {
  readonly id: string;
  readonly name: string;
}

interface ActivityDetailPanelProps {
  readonly snapshot: CrSnapshot;
  readonly activityType: string;
  // Which run of the step: the phase it ran in, `null` for a change-request
  // step. A phase step's activityType repeats in every phase, so without it
  // phase 2's Code review showed phase 1's runs as its cycles. `undefined`
  // reads every run of the activityType, as before the scope existed.
  readonly phaseId?: string | null | undefined;
  // The node the step was picked on (the rail's, the graph's, the live step's): which WORKFLOW
  // step's records to read when the activity type runs in more than one (an architect's own step
  // and its gate's revise; a final review's fixer) — the same records that node's row reads
  // (`runTree.ts`). Absent: the step that ran the type last in the current run.
  readonly nodeId?: string | null | undefined;
  readonly apiUrl: string;
  readonly accessToken: string;
  readonly onResolved?: () => void;
  // Threaded down to `GateSummary` — a reviewer word in the "Reviews this
  // cycle" row selects that validator's step, the same `onSelect(nodeId,
  // activityType)` contract `StepRail`/`WorkflowGraph` use.
  readonly onSelect?: ((nodeId: string, activityType: string) => void) | undefined;
  // The agents' names, when the page fetched them: the snapshot names only the
  // step's own agent, and a panel's members are other rows (review-panels 5.2).
  readonly agents?: readonly AgentName[] | undefined;
  // A panel member of this step, picked to read its own run (11.2); null or
  // absent shows the step. A selection naming no member record of this step
  // shows the step too.
  readonly member?: PanelMemberSelection | null | undefined;
  // Leaves the member's run for the step's card.
  readonly onBackToStep?: (() => void) | undefined;
  // The change request's redo requests (`useRedoRequests`): a round a person's redo opened is
  // named after them. Only the requests that opened a round of the run read are used.
  readonly redoRequests?: readonly RedoRequestView[] | undefined;
  // The run to read the step in (activity-view-rework 6.2): an earlier run's id opens that run's
  // step read-only — no ticket, no actions, no live step-in. Null or absent: the current run (its
  // round tabs the run shown's), as before.
  readonly runId?: string | null | undefined;
  // A functional area's name in this repository's code map, for the high-level design's parts.
  readonly designAreaLabel?: ((id: string) => string) | undefined;
}

function holdsRecord(option: CycleOption, recordId: string): boolean {
  return option.record.id === recordId || option.replaced.some((r) => r.id === recordId);
}

function pickedCycleKey(
  pick: {
    activityType: string;
    phaseId: string | null | undefined;
    key?: number;
    recordId?: string;
  } | null,
  cycles: readonly CycleOption[],
  activityType: string,
  phaseId: string | null | undefined,
): number | null {
  if (pick?.activityType !== activityType) return null;
  const recordId = pick.recordId;
  if (recordId !== undefined) return cycles.find((c) => holdsRecord(c, recordId))?.key ?? null;
  return pick.phaseId === phaseId ? (pick.key ?? null) : null;
}

// The run named, when it is an earlier one than the current; null for the current run or none.
function earlierRunOf(snapshot: CrSnapshot, runId: string | null | undefined): string | null {
  return runId != null && runId !== snapshot.currentRunId ? runId : null;
}

// What on a step's card needs the person: the open ticket, the preview wait, the gate that ran out
// of cycles and passed anyway — none on an earlier run's step, which is a read.
function currentRunAsks(
  snapshot: CrSnapshot,
  activityType: string,
  phaseId: string | null | undefined,
  earlierRunId: string | null,
) {
  if (earlierRunId !== null) return { ticket: null, previewWait: null, exhaustion: null };
  return {
    ticket:
      snapshot.openTickets.find(
        (t) => t.activityType === activityType && (phaseId === undefined || t.phaseId === phaseId),
      ) ?? null,
    previewWait: previewWaitOfActivity(activityType, snapshot),
    exhaustion: passedGateExhaustionFor(snapshot, activityType, phaseId),
  };
}

// Every record of the current run (`runTree.ts`), every phase's included, members in.
function allRecordsOf(snapshot: CrSnapshot): readonly ActivityRecordRow[] {
  return runTreeReader(snapshot).currentRunRecords();
}

function completionOutputOf(
  tab: TabKey,
  picked: ActivityRecordRow | null,
  latest: ActivityRecordRow | null,
): unknown {
  return (tab === 'detail' ? picked : latest)?.outputData;
}

function completionOutputsOf(snapshot: CrSnapshot): ReadonlyMap<string, unknown> {
  // Proof is resolved by its exact id, including a record from the earlier run being displayed.
  return new Map(
    [
      ...snapshot.crActivityRecords,
      ...snapshot.phases.flatMap((entry) => entry.activityRecords),
    ].map((entry) => [entry.id, entry.outputData]),
  );
}

// Every run of the step shown, a panel's members included. The base run's records are read by their
// own reader (early-lint-and-lint-limits 4.7), the one that wrote the CR's fact last.
function stepRuns(
  snapshot: CrSnapshot,
  activityType: string,
  phaseId: string | null | undefined,
  workflowStep: { readonly records: readonly ActivityRecordRow[] } | null,
): readonly ActivityRecordRow[] {
  if (activityType === BASE_VERIFICATION_ACTIVITY) return baseVerificationRecords(snapshot);
  if (workflowStep !== null)
    return workflowStep.records.filter((r) => r.activityType === activityType);
  return allRecordsOf(snapshot).filter(
    (r) => r.activityType === activityType && (phaseId === undefined || r.phaseId === phaseId),
  );
}

export function ActivityDetailPanel(props: ActivityDetailPanelProps) {
  const { snapshot, member } = props;
  const memberRecord =
    member === undefined || member === null
      ? null
      : panelMemberRecord(allRecordsOf(snapshot), member);
  if (memberRecord !== null) {
    return (
      <PanelMemberDetail
        snapshot={snapshot}
        member={memberRecord}
        apiUrl={props.apiUrl}
        accessToken={props.accessToken}
        agents={props.agents}
        onBackToStep={props.onBackToStep}
      />
    );
  }
  return <StepDetail {...props} />;
}

function StepDetail({
  snapshot,
  activityType,
  phaseId,
  nodeId,
  apiUrl,
  accessToken,
  onResolved,
  onSelect,
  agents,
  redoRequests,
  runId,
  designAreaLabel,
}: ActivityDetailPanelProps) {
  const [tab, setTab] = useState<TabKey>('summary');
  const crId = snapshot.changeRequest.id;
  const labels = activityLabels(snapshot);
  // An earlier run named: the card reads its step, and nothing on it acts.
  const earlierRunId = earlierRunOf(snapshot, runId);

  // The workflow step shown, and its records in the current run — the same `runTree.ts` call its
  // rail row and graph node read, so the card and the row never disagree. Null with no phase
  // named (every run of the type, as before the scope existed) or no step that runs the type.
  const workflowStep = useMemo(() => {
    if (phaseId === undefined) return null;
    const tree = runTreeReader(snapshot);
    const step = shownWorkflowStep(snapshot, { activityType, phaseId, nodeId }, tree);
    return step === null ? null : tree.step(step, phaseId, earlierRunId);
  }, [snapshot, activityType, phaseId, nodeId, earlierRunId]);
  // Every run of this step, a panel's members included — what the Panel
  // section reads.
  const runs = useMemo(
    () => stepRuns(snapshot, activityType, phaseId, workflowStep),
    [snapshot, activityType, phaseId, workflowStep],
  );
  // The step's own records — the single filter point for everything below
  // (header, cycles, tabs, Runs): a panel member's run is not the step's, and
  // a panel whose consolidator has not run speaks through its stand-in
  // (`stepRecords`, review-panels 5.1) — one per stored round when the run tree placed it.
  const records = useMemo(
    () =>
      workflowStep === null
        ? stepRecords(runs)
        : stepRecords(workflowStep).filter((r) => r.activityType === activityType),
    [runs, workflowStep, activityType],
  );
  const agent = snapshot.resolvedAgents.find((a) => a.activityType === activityType);
  // The most recent run drives the header + Summary.
  const latest = records.at(-1) ?? null;
  // …unless the reader picks an earlier one. `null` means "newest", which is
  // what every panel below showed unconditionally before the picker existed —
  // so a design sent back once had its first design and the reviews that
  // rejected it on the CR and unreachable.
  // The pick remembers WHICH step it was made on, so it goes stale by itself
  // when the selection moves: cycle 1 of the design review means nothing to
  // the release planner. An effect that reset it would fire a second render
  // to say what this says in one.
  // The phase too: cycle 3 of phase 1's Code review is not phase 2's.
  const [pick, setPick] = useState<{
    activityType: string;
    phaseId: string | null | undefined;
    key?: number;
    recordId?: string;
  } | null>(null);
  const cycles = useMemo(
    () => cycleOptions(records, workflowStep ?? undefined),
    [records, workflowStep],
  );
  // The gate cycles this step, as a gate's validator, was left out of — a lens the round did not
  // need, a review behind a failed check: in the picker in their place, so it shows every cycle
  // of its gate (in-session-doer-validation 11.7). Read in the step's own scope.
  const leftOut = useMemo(() => {
    // The gate's own rounds, when the step shown is that gate.
    if (workflowStep !== null && workflowStep.source === 'run_tree') {
      const table =
        phaseId === null
          ? snapshot.workflowDefinition.steps
          : snapshot.phaseWorkflowDefinition.steps;
      return leftOutCycles(activityType, table, workflowStep);
    }
    const scopePhaseId = latest?.phaseId ?? phaseId ?? null;
    if (scopePhaseId === null) {
      return leftOutCycles(
        activityType,
        snapshot.workflowDefinition.steps,
        snapshot.crActivityRecords,
      );
    }
    const scope = snapshot.phases.find((p: PhaseSnapshot) => p.phase.id === scopePhaseId);
    return scope === undefined
      ? []
      : leftOutCycles(activityType, snapshot.phaseWorkflowDefinition.steps, scope.activityRecords);
  }, [snapshot, activityType, phaseId, latest, workflowStep]);
  const current = cycles.at(-1) ?? null;
  const pickedKey = pickedCycleKey(pick, cycles, activityType, phaseId);
  const picked =
    pickedKey === null ? null : (cycles.find((c) => c.key === pickedKey)?.record ?? null);
  const record = picked ?? latest;
  // An earlier run is a READ. The ticket, its actions and Redo belong to the
  // run the step is actually on, not the one being looked at.
  const isPastCycle = picked !== null && picked !== latest;
  // activity-cards-rework Phase 4 — `/changes` rows merge into the
  // implementation/review cards here, once, so every panel below stays a
  // plain function of `record` + these two. A CR-level record (no phase)
  // gets neither: `/changes` is a per-phase concept. The page's one read
  // (`PhaseChangesProvider`), shared with the plan panel's Files changed tab.
  const phaseChanges = useSharedPhaseChanges(snapshot);
  const changesForRecord = useMemo(() => {
    if (record?.phaseId == null) return;
    const wire = phaseChanges.byPhase.get(record.phaseId);
    if (wire === undefined) return;
    return new Map<string, FileChangeFacts>(
      wire.files.map((f) => [f.path, { op: f.op, additions: f.additions, deletions: f.deletions }]),
    );
  }, [phaseChanges.byPhase, record]);
  const recordPhaseId = record?.phaseId ?? null;
  const loadDiffForRecord =
    recordPhaseId === null
      ? undefined
      : (path: string) => phaseChanges.loadDiff(recordPhaseId, path);
  // What needs the person — the open ticket, a preview wait, an exhausted gate: the current run's
  // alone, so an earlier run's step has none of them. A preview wait (`preview_deploy` in line for
  // a preview slot, rogo-preview-cap-and-build 4.4–4.5) has no run of this attempt yet: the step
  // reads `queued`, as the rail and the graph say, whatever Detail shows. An exhausted gate that
  // passed anyway (Phase 10) puts the reviewers' rejections above everything else.
  const { ticket, previewWait, exhaustion } = currentRunAsks(
    snapshot,
    activityType,
    phaseId,
    earlierRunId,
  );
  // The run Detail shows (the pick, else the latest) — its own state, never the ticket's when it
  // is an earlier one.
  const derived = deriveStepState(record, !isPastCycle && ticket !== null);
  // The header, Summary and the round tabs read the LATEST run (2.3); the picker changes Detail
  // and the Transcript only.
  const latestDerived = isPastCycle ? deriveStepState(latest, ticket !== null) : derived;
  const latestState = cardState(latestDerived, { queued: previewWait !== null });
  const state = isPastCycle ? derived : latestState;
  const rounds = useMemo(
    () => roundsOfStep(snapshot, activityType, phaseId, nodeId, earlierRunId),
    [snapshot, activityType, phaseId, nodeId, earlierRunId],
  );
  const tabs = stepTabs(rounds, record, records);
  // The panel the shown record belongs to — for a design the consolidator revised alone, the
  // panel that made it first (mvp-rework 09).
  // Read over the type's current-run records of the scope: a design the consolidator revised alone
  // in its gate's round comes from a panel in the producer's own step.
  const panelView = useMemo(
    () =>
      panelViewFor(
        record,
        workflowStep === null
          ? runs
          : workflowStep.scope.filter((r) => r.activityType === activityType),
      ),
    [record, runs, workflowStep, activityType],
  );
  const agentNameOf = (r: ActivityRecordRow): string => agentNameFor(r, agents, agent);
  const findRecord = useMemo(() => recordFinder(snapshot), [snapshot]);
  const openRecord = (recordId: string): (() => void) | null => {
    const here = cycles.find((c) => holdsRecord(c, recordId));
    if (here !== undefined) {
      return () => {
        setPick({ activityType, phaseId, key: here.key });
      };
    }
    const target = findRecord(recordId);
    if (target === null || onSelect === undefined || earlierRunId !== null) return null;
    const stepId = runTreeReader(snapshot).stepIdOfRecord(recordId);
    if (stepId === null) return null;
    const node = target.phaseId === null ? stepId : phaseStepNodeId(target.phaseId, stepId);
    return () => {
      setPick({ activityType: target.activityType, phaseId: target.phaseId, recordId });
      onSelect(node, target.activityType);
    };
  };
  const reviewFlow: ReviewFlowContext = {
    records: workflowStep === null ? runs : workflowStep.records,
    agentNameOf,
    openRecord,
  };
  const active = tabs.includes(tab) ? tab : 'summary';
  const labelOf = (key: TabKey): ReactNode => (
    <StepTabLabel tabKey={key} rounds={rounds} activityType={activityType} />
  );
  // The round the open tab is for; -1 on any other tab.
  const roundIndex = rounds.findIndex((r) => roundTabKey(r) === active);

  return (
    <div className="flex h-full flex-col" data-testid="step-card">
      <PanelHeader
        title={activityLabel(labels, activityType)}
        phase={phaseLabelOf(snapshot, phaseId)}
        record={latest}
        state={stoppedByRestart(snapshot, latest, latestState)}
      />
      <RecordedCheckWaivers output={record?.outputData} />
      <SavedCompletionPanel
        output={completionOutputOf(active, record, latest)}
        referenced={completionOutputsOf(snapshot)}
      />

      {/* Above the tabs: they need the person, whichever tab is open. */}
      {exhaustion !== null && (
        <div className="mt-3">
          <GateExhaustedBanner snapshot={snapshot} exhaustion={exhaustion} />
        </div>
      )}

      {/* The wait has no run yet, and the Summary of a step with no run is empty. */}
      {previewWait !== null && (
        <div className="mt-3">
          <PreviewWaitBanner wait={previewWait} />
        </div>
      )}

      {/* What the base's checks found: the CR's fact, whatever record the tabs show. */}
      {activityType === BASE_VERIFICATION_ACTIVITY && (
        <BaseVerificationResults
          fact={snapshot.baseVerification}
          deliveryError={baseVerificationDeliveryError(snapshot)}
        />
      )}

      <TabBar tabs={tabs} active={active} onPick={setTab} labelOf={labelOf} />

      <div key={active} className="rogo-fade-in min-h-0 flex-1 overflow-auto py-3">
        {active === 'summary' && (
          <StepSummary
            snapshot={snapshot}
            activityType={activityType}
            phaseId={phaseId}
            nodeId={nodeId}
            runId={earlierRunId}
            designAreaLabel={designAreaLabel}
            changes={changesForRecord}
            loadDiff={loadDiffForRecord}
            record={latest}
            state={latestState}
            ticket={ticket}
            crId={crId}
            apiUrl={apiUrl}
            accessToken={accessToken}
            onResolved={onResolved ?? noop}
          />
        )}
        {active === 'detail' && (
          <div className="space-y-3" data-testid="step-detail">
            <StepMetaLine
              activityType={activityType}
              agent={agent}
              record={record}
              state={stoppedByRestart(snapshot, record, state)}
            />
            <CyclePicker
              options={cycles}
              leftOut={leftOut}
              selected={pickedKey ?? current?.key ?? null}
              onSelect={(key) => {
                setPick({ activityType, phaseId, key });
              }}
            />
            {isPastCycle && current !== null && (
              <Banner tone="info" className="px-2 py-1 text-xs" data-testid="past-cycle-note">
                Showing an earlier run — the step is on {current.label}. Nothing here acts on it.
              </Banner>
            )}
            <SummaryBody
              snapshot={snapshot}
              activityType={activityType}
              record={record}
              records={records}
              state={state}
              ticket={isPastCycle ? null : ticket}
              cycleCount={cycles.length}
              crId={crId}
              apiUrl={apiUrl}
              accessToken={accessToken}
              onResolved={onResolved ?? noop}
              onSelect={onSelect}
              changes={changesForRecord}
              loadDiff={loadDiffForRecord}
              stepDone={derived.kind === 'done'}
              pastCycle={isPastCycle || earlierRunId !== null}
              panelView={panelView}
              agentNameOf={agentNameOf}
              reviewFlow={reviewFlow}
            />
            {/* The token bill is an operator's number — it trails everything. */}
            {record?.session != null && <SessionFooter session={record.session} />}
          </div>
        )}
        {roundIndex !== -1 && (
          <RoundTabBody
            rounds={rounds}
            index={roundIndex}
            activityType={activityType}
            phaseId={phaseId ?? null}
            snapshot={snapshot}
            redoRequests={redoRequests}
            agentNameOf={agentNameOf}
          />
        )}
        {active === 'comments' && <CommentsTab records={records} open={openRecord} />}
        {active === 'transcript' && <TranscriptTab record={record} />}
      </div>
    </div>
  );
}

// The card's tab row: Summary and Detail always, so it always shows.
function TabBar<K extends string>({
  tabs,
  active,
  onPick,
  labelOf,
}: {
  readonly tabs: readonly K[];
  readonly active: K;
  readonly onPick: (key: K) => void;
  readonly labelOf: (key: K) => ReactNode;
}) {
  return (
    <nav
      className="mt-3 flex gap-1 overflow-x-auto overflow-y-hidden shadow-[inset_0_-1px_0_var(--color-border)]"
      data-testid="step-tabs"
    >
      {tabs.map((key) => (
        <Button
          key={key}
          type="button"
          variant="ghost"
          size="sm"
          data-testid={`step-tab-${key}`}
          aria-current={active === key ? 'true' : undefined}
          onClick={() => {
            onPick(key);
          }}
          className={`shrink-0 rounded-none border-b-2 ${
            active === key
              ? 'border-accent text-foreground'
              : 'border-transparent text-muted-foreground'
          }`}
        >
          {labelOf(key)}
        </Button>
      ))}
    </nav>
  );
}

// What `/changes` knows of the member's phase, and how to fetch a diff there —
// the inputs every contract panel takes, as the step's card merges them. A
// CR-level record (no phase) gets neither: `/changes` is a per-phase concept.
function useRecordChanges(
  snapshot: CrSnapshot,
  record: ActivityRecordRow | null,
): Pick<PanelFileProps, 'changes' | 'loadDiff'> {
  const phaseChanges = useSharedPhaseChanges(snapshot);
  const recordPhaseId = record?.phaseId ?? null;
  const changes = useMemo(() => {
    if (recordPhaseId === null) return;
    const wire = phaseChanges.byPhase.get(recordPhaseId);
    if (wire === undefined) return;
    return new Map<string, FileChangeFacts>(
      wire.files.map((f) => [f.path, { op: f.op, additions: f.additions, deletions: f.deletions }]),
    );
  }, [phaseChanges.byPhase, recordPhaseId]);
  const loadDiff =
    recordPhaseId === null
      ? undefined
      : (path: string) => phaseChanges.loadDiff(recordPhaseId, path);
  return { changes, loadDiff };
}

// ── A panel member's own run (in-session-doer-validation 11.2) ─────────────
//
// Read-only by construction: no ticket, so no actions; no cycle picker, Redo
// or gate summary — those are the step's, and the step is the consolidator's.
// What it shows is the member's: its verdict, its contract panel, the
// documents and files of its own `~m<k>` step folder, its transcript, its
// technical details and its token bill. The same frame as the step's card
// (activity-view-rework 2.4): Summary (the member's result) and Detail (all of
// it); no round tabs of its own — a member holds a seat in each of its step's
// rounds, and the step's round tabs show it there.

type MemberTabKey = 'summary' | 'detail' | 'comments' | 'transcript';

function PanelMemberDetail({
  snapshot,
  member,
  apiUrl,
  accessToken,
  agents,
  onBackToStep,
}: {
  readonly snapshot: CrSnapshot;
  readonly member: ActivityRecordRow;
  readonly apiUrl: string;
  readonly accessToken: string;
  readonly agents?: readonly AgentName[] | undefined;
  readonly onBackToStep?: (() => void) | undefined;
}) {
  const [tab, setTab] = useState<MemberTabKey>('summary');
  const crId = snapshot.changeRequest.id;
  const stepLabel = activityLabel(activityLabels(snapshot), member.activityType);
  const key = panelMemberKey(member) ?? 'member';
  const agent = snapshot.resolvedAgents.find((a) => a.activityType === member.activityType);
  const state = deriveStepState(member, false);
  const { changes, loadDiff } = useRecordChanges(snapshot, member);
  const tabs: MemberTabKey[] = ['summary', 'detail', ...trailingTabs(member, [member])];
  const active = tabs.includes(tab) ? tab : 'summary';
  const family = ranOnFamily(member);
  const verdict = runVerdictOf(member);
  const cycle = cycleOf(member, runTreeReader(snapshot));
  const nowSec = useNowSeconds(isRunning(member));
  const duration = formatDuration(
    member.startedAt,
    member.completedAt,
    nowSec === null ? null : nowSec * 1000,
  );
  const finalText = finalTextOf(member);
  const contractPanel = stepPanelFor(
    member.activityType,
    member,
    changes,
    loadDiff,
    snapshot,
    crId,
    apiUrl,
    accessToken,
    { stepDone: state.kind === 'done', pastCycle: false },
  );
  return (
    <div className="flex h-full flex-col" data-testid="panel-member-card" data-member-key={key}>
      {onBackToStep !== undefined && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-auto self-start px-1 py-0.5 text-xs text-muted-foreground"
          data-testid="panel-member-back"
          onClick={onBackToStep}
        >
          ← Back to {stepLabel}
        </Button>
      )}
      <div className="flex items-baseline gap-3">
        <h2 className="shrink-0 font-semibold" data-testid="panel-member-title">
          Panel member <span className="font-mono">{key}</span> of {stepLabel}
        </h2>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <span>{duration ?? 'not started'}</span>
        </div>
        <span className="flex shrink-0 items-center gap-2">
          {verdict !== null && (
            <Pill className={reviewVerdictChip(verdict)} data-testid="panel-member-verdict">
              {reviewVerdictLabel(verdict)}
            </Pill>
          )}
          <StepStateChip state={state} />
        </span>
      </div>
      <Banner tone="info" className="mt-2 px-2 py-1 text-xs" data-testid="panel-member-note">
        One member's own run, read-only. The step's state and verdict are its consolidator's.
      </Banner>

      <SavedCompletionPanel output={member.outputData} referenced={completionOutputsOf(snapshot)} />
      <TabBar tabs={tabs} active={active} onPick={setTab} labelOf={fixedLabel} />

      <div key={active} className="rogo-fade-in min-h-0 flex-1 overflow-auto py-3">
        {/* The member's result: what needs saying about its state, then its contract's panel
            (or, with none, what it concluded). */}
        {active === 'summary' && (
          <div className="space-y-4 text-sm" data-testid="panel-member-summary">
            <StateNotice state={state} record={member} />
            {contractPanel ?? (finalText !== null && <ConcludedText text={finalText} />)}
          </div>
        )}
        {active === 'detail' && (
          <div className="space-y-4 text-sm" data-testid="panel-member-detail">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
              <span>{agentNameFor(member, agents, agent)}</span>
              <span>{family === null ? 'family not recorded' : `ran on ${family}`}</span>
              {cycle !== null && <span>cycle {cycle}</span>}
              {member.attemptNumber > 1 && <span>attempt {member.attemptNumber}</span>}
            </div>
            <StateNotice state={state} record={member} />
            {contractPanel}
            <DeliverablePreview docs={deliverablePreview(member)} />
            <Deliverables
              key={member.id}
              recordId={member.id}
              stepKey={stepKeyOf(member)}
              crId={crId}
              apiUrl={apiUrl}
              accessToken={accessToken}
              showResult={!hasStepPanelFor(member.activityType, member)}
            />
            {finalText !== null && <ConcludedText text={finalText} />}
            <TechnicalDetails record={member} />
            {member.session != null && <SessionFooter session={member.session} />}
          </div>
        )}
        {active === 'comments' && <CommentsTab records={[member]} />}
        {active === 'transcript' && <TranscriptTab record={member} />}
      </div>
    </div>
  );
}

// An interactive session's own last word.
function ConcludedText({ text }: { readonly text: string }) {
  return (
    <div className={AGENT_VOICE}>
      <div className="mb-1 text-xs font-medium text-muted-foreground">What the agent concluded</div>
      <Markdown source={text} />
    </div>
  );
}

function SessionFooter({ session }: { readonly session: ActivitySessionStats }) {
  const tokens = session.tokensInput + session.tokensOutput;
  const ranOn = subscriptionRunLine(session.subscription);
  // A free system or null agent writes a cost of 0 (base-agent.ts), which is not usage.
  const hasUsage = tokens > 0 || (session.model !== null && session.apiCostUsd !== null);
  const hasFollowUps = (session.followUpChecks?.length ?? 0) > 0;
  if (session.model === null && ranOn === null && !hasUsage && !hasFollowUps) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 border-t pt-2 text-xs text-muted-foreground">
      {session.model !== null && <span>model {session.model}</span>}
      {ranOn !== null && (
        <span
          className="text-warning"
          title={session.subscription?.lookOnlyWrite?.paths.join('\n')}
        >
          {ranOn}
        </span>
      )}
      {hasUsage && <SessionUsage session={session} tokens={tokens} />}
      {/* The run ended a turn unfinished and was told so on the same session. */}
      {hasFollowUps && (
        <span className="text-warning">{followUpsLabel(session.followUpChecks ?? [])}</span>
      )}
    </div>
  );
}

// The session's dollars and tokens in one line, with the ~ of an estimate and its split in the
// tooltip (tokens-and-cost-everywhere 5.3), from the `usage` the snapshot builds beside the amount.
// A snapshot from a server that carries none keeps the counts and amount it recorded, as they
// were: no ~ and no claim of a charge it never made.
function SessionUsage({
  session,
  tokens,
}: {
  readonly session: ActivitySessionStats;
  readonly tokens: number;
}) {
  if (session.usage !== undefined) {
    const { text, tooltip } = formatUsage(session.usage);
    return (
      <span data-testid="session-usage" title={tooltip}>
        {text}
      </span>
    );
  }
  return (
    <>
      <span>
        {tokens.toLocaleString()} tokens ({session.tokensInput.toLocaleString()} in /{' '}
        {session.tokensOutput.toLocaleString()} out)
      </span>
      <span>
        {session.apiCostUsd === null ? 'cost not reported' : `$${session.apiCostUsd.toFixed(4)}`}
      </span>
    </>
  );
}

export { subscriptionRunLine } from './subscriptionRunLine';

// "2 follow-ups: submit-called, developer.repo-checks-pass".
export function followUpsLabel(checks: readonly string[]): string {
  return `${countOf(checks.length, 'follow-up')}: ${checks.join(', ')}`;
}

// ── Summary: what the step owes you, what it delivered, then the plumbing ──

function SummaryBody({
  snapshot,
  activityType,
  record,
  records,
  state,
  ticket,
  crId,
  apiUrl,
  accessToken,
  onResolved,
  onSelect,
  changes,
  loadDiff,
  stepDone,
  pastCycle,
  cycleCount,
  panelView,
  agentNameOf,
  reviewFlow,
}: {
  readonly snapshot: CrSnapshot;
  readonly activityType: string;
  readonly record: ActivityRecordRow | null;
  readonly records: ActivityRecordRow[];
  readonly reviewFlow?: ReviewFlowContext | undefined;
  readonly state: StepState;
  readonly ticket: InteractiveTicketRow | null;
  readonly crId: string;
  readonly apiUrl: string;
  readonly accessToken: string;
  readonly onResolved: () => void;
  readonly cycleCount: number;
  readonly onSelect?: ((nodeId: string, activityType: string) => void) | undefined;
  // The panel the shown record belongs to; null for a single agent's run.
  readonly panelView: PanelView | null;
  readonly agentNameOf: (record: ActivityRecordRow) => string;
} & Pick<PanelFileProps, 'changes' | 'loadDiff' | 'stepDone' | 'pastCycle'>) {
  if (records.length === 0 && ticket === null) {
    return <p className="text-sm text-muted-foreground">No runs yet.</p>;
  }
  const hasStepPanel = hasStepPanelFor(activityType, record) || activityType === 'phase_planner';
  const finalText = finalTextOf(record);
  const preview = deliverablePreview(record);
  const gateSummary = deriveGateSummary(snapshot, record);
  const mapChange = deriveMapChange(snapshot, record);
  const phasePlanner = activityType === 'phase_planner' ? phasePlannerInfo(snapshot, record) : null;
  const planDoc = preview.find((d) => d.path.endsWith('phase-plan.md')) ?? preview[0] ?? null;
  // `deliverablePreview` is an in-memory projection populated only at
  // submission time (`core/structured-contract/build-config.ts`); a record
  // that predates it, or that never populated it, still names its document
  // via `documentPath` — `PhasePlannerPanel` fetches that as a fallback.
  const planDocPath = record?.outputData?.['documentPath'];
  const documentPath = typeof planDocPath === 'string' && planDocPath !== '' ? planDocPath : null;
  const panelBlock =
    panelView === null ? null : (
      <PanelBlock
        view={panelView}
        agentNameOf={agentNameOf}
        crId={crId}
        apiUrl={apiUrl}
        accessToken={accessToken}
      />
    );
  // A design's panel sits right under its agent's note, inside its step panel.
  const panelInStepPanel = DESIGN_STEPS.has(activityType) && hasStepPanel;
  return (
    <div className="space-y-4 text-sm">
      <StateNotice state={state} record={record} />

      {/* What the step waits on you for, first on the card: the decision is
          never below the documents, where it took a scroll to find
          (_plans/ui-consistency-pass.md). The documents it decides on follow. */}
      {ticket !== null && (
        <WaitingForYou
          snapshot={snapshot}
          ticket={ticket}
          crId={crId}
          apiUrl={apiUrl}
          accessToken={accessToken}
          onResolved={onResolved}
        />
      )}

      {/* A running headless run, and one a person stepped into: its thread, live, and what a
          person may do with it (04-join-any-session). Never on an earlier cycle: it acts. The
          run's view reads the rest from its conversation (conversation-windows 3.4). */}
      {!pastCycle && record !== null && steppableRun(record) && (
        <StepInPanel crId={crId} recordId={record.id} apiUrl={apiUrl} accessToken={accessToken} />
      )}

      {/* One row above any gate validator's panel (or a gate producer's, from
          cycle 2 on) — no reviewer panel knows this exists. */}
      {gateSummary !== null && <GateSummary model={gateSummary} onSelect={onSelect} />}

      {/* One line above the commit's ScopePanel when this phase landed in an
          area its OWN design proposed — the scope verdict alone reads that as
          a stray, unnamed area. */}
      {mapChange !== null && <MapChangeNote model={mapChange} />}

      {record?.reviewTurn?.role === 'publish' && (
        <ReviewerRevisionNote record={record} snapshot={snapshot} reviewFlow={reviewFlow} />
      )}
      {record?.reviewTurn?.role === 'review' && (
        <ReviewTurnNotes
          record={record}
          snapshot={snapshot}
          crId={crId}
          apiUrl={apiUrl}
          accessToken={accessToken}
          reviewFlow={reviewFlow}
        />
      )}

      {phasePlanner === null ? (
        stepPanelFor(activityType, record, changes, loadDiff, snapshot, crId, apiUrl, accessToken, {
          stepDone,
          pastCycle,
          afterNote: panelInStepPanel ? panelBlock : null,
          reviewFlow,
        })
      ) : (
        <PhasePlannerPanel
          phaseNumber={phasePlanner.phaseNumber}
          total={phasePlanner.total}
          title={phasePlanner.title}
          delivers={phasePlanner.delivers}
          doc={planDoc}
          documentPath={documentPath}
          changes={changes}
          loadDiff={loadDiff}
        />
      )}

      {/* The contract's own rendered documents. Shown for EVERY structured
          step, whether or not somebody wrote it a bespoke panel — which is
          the point: a new contract is readable the day it ships. The
          phase-planner's own document is already shown by its panel above. */}
      {phasePlanner === null && <DeliverablePreview docs={preview} />}

      {/* A panel's members and its consolidator, under the step they made
          (review-panels 5.2) — read-only, a past cycle's included. */}
      {!panelInStepPanel && panelBlock}

      <Deliverables
        key={record?.id}
        recordId={record?.id ?? null}
        stepKey={stepKeyOf(record)}
        crId={crId}
        apiUrl={apiUrl}
        accessToken={accessToken}
        showResult={!hasStepPanel}
      />

      {finalText !== null && (
        <div className={AGENT_VOICE}>
          <div className="mb-1 text-xs font-medium text-muted-foreground">
            What the agent concluded
          </div>
          <Markdown source={finalText} />
        </div>
      )}

      {records.length > 1 && cycleCount < 2 && <RunsList records={records} />}

      <TechnicalDetails record={record} />
    </div>
  );
}

// A headless run a person can watch and step into, or one they stepped into: the step-in panel's.
function steppableRun(record: ActivityRecordRow): boolean {
  const execution = record.inputData?.['execution'];
  const mode =
    execution !== null && typeof execution === 'object' && 'mode' in execution
      ? (execution as { mode?: unknown }).mode
      : undefined;
  return mode === 'headless' && (record.status === 'in_progress' || record.status === 'stepped_in');
}

// Every run of a step that has one cycle (a retry, or a reviewer's provisional verdict and the
// re-run that superseded it), oldest first.
function RunsList({ records }: { readonly records: readonly ActivityRecordRow[] }) {
  const superseded = supersededRecordIds(records);
  return (
    <Disclosure summaryClassName={FOLD_HEADING} summary={`Runs (${String(records.length)})`}>
      <ul className="mt-1 space-y-1">
        {records.map((r) => (
          <li key={r.id} className="flex items-center gap-2 text-xs">
            <StepStateChip state={deriveStepState(r, false)} />
            <span className="text-muted-foreground">
              attempt {r.attemptNumber} · <LocalTime iso={r.startedAt} style="datetime" />
            </span>
            <StandingPill standing={verdictStanding(r, superseded)} />
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

// A record's verdict that does not stand — superseded by its re-run, or provisional until the
// re-run delivers (8.4). Nothing for a final one.
function StandingPill({ standing }: { readonly standing: VerdictStanding }) {
  if (standing === 'final') return null;
  return (
    <Pill
      data-testid="verdict-standing-pill"
      className={
        standing === 'superseded' ? 'bg-muted text-muted-foreground' : 'bg-warning/10 text-warning'
      }
    >
      {standing}
    </Pill>
  );
}

// ── Deliverables: the committed files of the step folder ──────────────────
//
// A path here is a `_rogo/` step-folder artifact (result.md, changes.md, a
// trace log) — never rendered on the card (rule 3: no markdown wall). Every
// row is a `FileRow` (rule 2: always a real button); opening one lazily
// fetches its committed content and shows it in `DocumentDialog` (markdown,
// with a heading rail past three headings) or `FileDialog` (raw content,
// pretty-printed for `.json`) otherwise — one dialog controller shared by
// every row, result included, so nothing pre-opens on mount.

interface StepFilesResponse {
  data: { dir: string; files: string[] };
}

function isResultFile(name: string): boolean {
  return name === 'result.md' || name === 'result.json';
}

function prettyJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

type DeliverableFetch = { readonly state: 'loading' } | { readonly state: 'done'; content: string };

// `.json` gets pretty-printed for readability; everything else (including a
// `.md` document, read verbatim by `DocumentDialog`) is shown as fetched.
// `null` means the path named a file that never made it into git.
function deliverableContent(path: string, raw: string | null): string {
  if (raw === null) return 'Not in git.';
  return path.endsWith('.json') ? prettyJson(raw) : raw;
}

// The Panel section, with a dialog for the documents its runs wrote (a doer's panel links each
// member's own; mvp-rework 09).
function PanelBlock({
  view,
  agentNameOf,
  crId,
  apiUrl,
  accessToken,
}: {
  readonly view: PanelView;
  readonly agentNameOf: (record: ActivityRecordRow) => string;
  readonly crId: string;
  readonly apiUrl: string;
  readonly accessToken: string;
}) {
  const { open, dialog } = useDeliverableDialog(crId, apiUrl, accessToken);
  return (
    <>
      <PanelSection
        run={view.run}
        agentNameOf={agentNameOf}
        revisedBy={view.revisedBy}
        onOpenDocument={open}
      />
      {dialog}
    </>
  );
}

// One dialog for the whole card: opening a second row while the first is
// still loading simply retargets it, same as `useFileDialog`.
function useDeliverableDialog(
  crId: string,
  apiUrl: string,
  accessToken: string,
  defaultRecordId: string | null = null,
): { readonly open: (path: string, recordId?: string) => void; readonly dialog: ReactNode } {
  const [path, setPath] = useState<string | null>(null);
  const [recordId, setRecordId] = useState<string | null>(defaultRecordId);
  const [fetched, setFetched] = useState<DeliverableFetch>({ state: 'loading' });

  useEffect(() => {
    if (path === null) return;
    let cancelled = false;
    correlatedFetch(
      `${apiUrl}/api/change-requests/${crId}/file?committed=1&path=${encodeURIComponent(path)}${recordQuery(recordId)}`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
        credentials: 'include',
      },
    )
      .then(async (res) => {
        if (!res.ok) throw new Error('fetch failed');
        const body = (await res.json()) as { data: { content: string | null } };
        if (cancelled) return;
        setFetched({ state: 'done', content: deliverableContent(path, body.data.content) });
      })
      .catch(() => {
        if (!cancelled) setFetched({ state: 'done', content: `Could not load ${path}.` });
      });
    return () => {
      cancelled = true;
    };
  }, [path, apiUrl, accessToken, crId, recordId]);

  // Reset to 'loading' here (the click handler), not at the top of the effect
  // above — the effect's only job is running the fetch and reporting what it
  // found, never setting state synchronously the moment it starts.
  const open = (next: string, selectedRecordId?: string): void => {
    setRecordId(selectedRecordId ?? defaultRecordId);
    setPath(next);
    setFetched({ state: 'loading' });
  };

  if (path === null) return { open, dialog: null };

  const content = fetched.state === 'done' ? fetched.content : 'Loading…';
  const dialog = path.endsWith('.md') ? (
    <DocumentDialog
      open
      onClose={() => {
        setPath(null);
      }}
      path={path}
      content={content}
    />
  ) : (
    <FileDialog
      open
      onClose={() => {
        setPath(null);
      }}
      path={path}
      content={content}
    />
  );
  return { open, dialog };
}

function Deliverables({
  recordId,
  stepKey,
  crId,
  apiUrl,
  accessToken,
  showResult,
}: {
  readonly recordId: string | null;
  readonly stepKey: string | null;
  readonly crId: string;
  readonly apiUrl: string;
  readonly accessToken: string;
  // A bespoke panel already rendered the payload; then only the file list shows.
  readonly showResult: boolean;
}) {
  const [files, setFiles] = useState<{ dir: string; files: string[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const { open, dialog } = useDeliverableDialog(crId, apiUrl, accessToken, recordId);

  useEffect(() => {
    if (stepKey === null) return;
    const guard = { cancelled: false };
    void (async () => {
      try {
        const res = await correlatedFetch(
          `${apiUrl}/api/change-requests/${crId}/step-files?stepKey=${encodeURIComponent(stepKey)}${recordQuery(recordId)}`,
          { headers: { Authorization: `Bearer ${accessToken}` }, credentials: 'include' },
        );
        if (!res.ok) {
          if (!guard.cancelled) setFailed(true);
          return;
        }
        const body = (await res.json()) as StepFilesResponse;
        if (!guard.cancelled) setFiles(body.data);
      } catch {
        if (!guard.cancelled) setFailed(true);
      }
    })();
    return () => {
      guard.cancelled = true;
    };
  }, [apiUrl, accessToken, crId, stepKey, recordId]);

  if (stepKey === null) return null;
  if (failed) {
    return <p className="text-xs text-muted-foreground">Could not list this step's files.</p>;
  }
  if (files === null) return <p className="text-xs text-muted-foreground">Loading files…</p>;

  const names = files.files.map((f) => ({ path: f, name: f.slice(files.dir.length + 1) }));
  const result = names.find((f) => isResultFile(f.name)) ?? null;
  const others = names.filter((f) => !isResultFile(f.name));
  if (result === null && others.length === 0) return null;
  return (
    <div className="space-y-3" data-testid="deliverables">
      {result !== null && showResult && (
        <div>
          <div className={cn('mb-1', FOLD_HEADING)}>Result</div>
          <FileRow
            path={result.path}
            onOpen={() => {
              open(result.path);
            }}
          />
        </div>
      )}
      {/* Folded by default: a review step delivers a dozen of these, each a
          full `_rogo/change-requests/CR-n-.../steps/.../x.md` path, and open
          they push the verdict and its comments off the screen. The Result
          file above stays visible — that is the one anyone opens. */}
      {others.length > 0 && (
        <Disclosure summary={<span className={FOLD_HEADING}>Files ({others.length})</span>}>
          <div className="mt-1">
            {others.map((f) => (
              <FileRow
                key={f.path}
                path={f.path}
                onOpen={() => {
                  open(f.path);
                }}
              />
            ))}
          </div>
        </Disclosure>
      )}
      {dialog}
    </div>
  );
}

// ── The plumbing, one click down ──────────────────────────────────────────

function TechnicalDetails({ record }: { readonly record: ActivityRecordRow | null }) {
  const args = record?.inputData ?? null;
  const output = record?.outputData ?? null;
  if (args === null && output === null && record?.errorMessage == null) return null;

  const prompt = promptOf(record);
  return (
    <Disclosure className="pt-2" summaryClassName={FOLD_HEADING} summary="Technical details">
      <div className="mt-2 space-y-2">
        {record?.errorMessage != null && (
          <div>
            <div className="text-xs font-medium text-muted-foreground">Server error</div>
            <code className="text-xs text-destructive" data-testid="error-code">
              {record.errorMessage}
            </code>
          </div>
        )}
        <div className="text-xs text-muted-foreground">
          record status: <code>{record?.status ?? '—'}</code>
        </div>
        {prompt !== null && (
          <div>
            <div className="text-xs font-medium text-muted-foreground">
              Prompt given to the agent
            </div>
            <div className="mt-1 rounded border bg-muted p-2 text-xs">
              <Markdown source={prompt} />
            </div>
          </div>
        )}
        {args !== null && Object.keys(args).length > 0 && (
          <div>
            <div className="text-xs font-medium text-muted-foreground">Workflow arguments</div>
            <JsonBlock value={args} empty="No inputs recorded." />
          </div>
        )}
        {output !== null && Object.keys(output).length > 0 && (
          <div>
            <div className="text-xs font-medium text-muted-foreground">Raw output</div>
            <JsonBlock value={output} empty="No output recorded." />
          </div>
        )}
      </div>
    </Disclosure>
  );
}

// Reviewer/agent/system notes across every run of this activity (gate cycles
// produce several), oldest first.
function CommentsTab({
  records,
  open = () => null,
}: {
  readonly records: ActivityRecordRow[];
  readonly open?: ReviewFlowContext['openRecord'];
}) {
  const comments = records.flatMap((r) => r.comments ?? []);
  if (comments.length === 0) {
    return <p className="text-sm text-muted-foreground">No comments on this activity.</p>;
  }
  return (
    <ul className="space-y-2 text-sm">
      {comments.map((c) => (
        <li key={c.id} className="rounded border p-2">
          <div className="mb-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="font-medium">{c.authorType}</span>
            {c.isResolved && <span className="text-success">resolved</span>}
            {c.disposition?.kind === 'deferred' && (
              <span className="flex flex-wrap items-center gap-1" data-testid="comment-deferred">
                <Pill className={reviewTurnChip('deferred')}>left open</Pill>
                <RecordLink recordId={c.disposition.deliveryId} open={open}>
                  for a later stage, on the design reviewed
                </RecordLink>
              </span>
            )}
            <span>
              <LocalTime iso={c.createdAt} style="datetime" />
            </span>
          </div>
          <p className={cn('whitespace-pre-wrap', c.authorType === 'agent' && AGENT_VOICE)}>
            {c.commentText}
          </p>
        </li>
      ))}
    </ul>
  );
}

function JsonBlock({
  value,
  empty,
}: {
  readonly value: Record<string, unknown> | null;
  readonly empty: string;
}) {
  if (value === null || Object.keys(value).length === 0) {
    return <p className="text-sm text-muted-foreground">{empty}</p>;
  }
  return (
    <pre className="overflow-auto rounded bg-muted p-2 text-xs text-foreground">
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

function recordQuery(recordId: string | null): string {
  return recordId === null ? '' : `&activityRecordId=${encodeURIComponent(recordId)}`;
}
