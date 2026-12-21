'use client';

// The CR page: renders the WorkflowGraph/rail + detail panel over the live
// snapshot. The live wiring itself — socket subscription, the pure reducer,
// the coalesced refetch and its revision watermark — lives in
// `useLiveCrSnapshot`, which the standalone plan page shares.

import type { LinkedWorkItem } from '@rogo/api-schemas';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  crWindowName,
  crWindowPath,
  openWindow,
} from '@/agent-execution/components/agent-session/popout';
import { SessionPeek } from '@/agent-execution/components/agent-session/SessionPeek';
import { AskButton } from '@/agent-execution/components/assist/AskButton';
import { CrProvider } from '@/change-requests/components/CrContext';
import { midSentence } from '@/change-requests/components/RedoDialog';
import { PhaseChangesProvider } from '@/change-requests/features/changes/api';
import {
  CrFollowUpsProvider,
  recordsFingerprint,
} from '@/change-requests/features/review-follow-ups/api';
import { RunBaselinesProvider } from '@/change-requests/features/run-baselines/api';
import { LiveCrSnapshotProvider } from '@/change-requests/hooks/useCrRead';
import { useLiveCrSnapshot } from '@/change-requests/hooks/useLiveCrSnapshot';
import { activityLabel, activityLabels } from '@/change-requests/lib/activityLabel';
import { baseVerificationDeliveryError } from '@/change-requests/lib/baseVerification';
import type { ControlAct, RedoAsk } from '@/change-requests/lib/controlAct';
import { abbreviatedBranch, closeSentence } from '@/change-requests/lib/crHeader';
import { developmentDone } from '@/change-requests/lib/developmentDone';
import {
  type PanelMemberSelection,
  panelMemberRecord,
  stepRecords,
} from '@/change-requests/lib/panel';
import { projectedTickets } from '@/change-requests/lib/projectedState';
import { runTreeReader } from '@/change-requests/lib/runTree';
import type { DispatchLookups } from '@/dispatch/components/dispatchWords';
import { FindingMarks, findingMarksOf } from '@/dispatch/components/FindingMark';
import { InputsCheck } from '@/dispatch/components/InputsCheck';
import { HeldNote } from '@/dispatch/components/WaitsNote';
import { CrAreaTags } from '@/governance/components/areas/CrAreaTags';
import { useFunctionalAreas } from '@/governance/components/functional-areas/useFunctionalAreas';
import { RunAuditPanel } from '@/run-insights/components/run-audit/RunAuditPanel';
import { RetrospectiveOffer } from '@/run-insights/components/run-retrospectives/RetrospectiveOffer';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { FittedPage, REGION_MARK } from '@/shared/components/ui/fitted-page';
import { Pill } from '@/shared/components/ui/pill';
import { useStoredString } from '@/shared/hooks/useStoredString';
import { formatStamp } from '@/shared/lib/formatDuration';
import {
  crStatusChip,
  crStatusLabel,
  requestKindChip,
  requestKindLabel,
} from '@/shared/lib/status';
import type { CrExecutionData } from '../../../../app/(authed)/(change-requests)/change-requests/[id]/activities/data';
import { deriveClose, derivePlanProgress } from '../../features/plan-progress/derive';
import {
  type LiveStep,
  latestPhaseStep,
  liveStepOf,
  phasesStageId,
  stageOfStep,
} from '../../features/plan-progress/live-step';
import { PlanChecklist } from '../../features/plan-progress/PlanChecklist';
import { StageStrip } from '../../features/plan-progress/StageStrip';
import type { ActivityRecordRow, CrSnapshot, ParkedGateView } from '../../lib/snapshotTypes';
import { DetailedDesign } from '../detailed-design/DetailedDesign';
import type { DetailedDesignModel } from '../detailed-design/view-model';
import { HighLevelDesign } from '../high-level-design/HighLevelDesign';
import type { HighLevelDesignModel } from '../high-level-design/view-model';
import { panelOwnerNodeId, phaseIdOfNode } from '../WorkflowGraph/stepMeta';
import { WorkflowGraph } from '../WorkflowGraph/WorkflowGraph';
import { ActivityDetailPanel } from './ActivityDetailPanel';
import { CrControlBar } from './CrControlBar';
import { CrFilesChanged, FilesChangedLabel } from './CrFilesChanged';
import { useCrDetailedDesign, useCrHighLevelDesign } from './CrHighLevelDesign';
import { type BottomPanelTab, DetailPlanSplit, useOpenBottomTab } from './DetailPlanSplit';
import {
  GATE_CYCLES_TAB,
  type GateCycleLink,
  GateCycleLinkContext,
  GateCycleView,
} from './GateCycleView';
import { GateExhaustedBanner, gateLabelFor, passedGateExhaustions } from './GateExhaustedBanner';
import {
  type AgentName,
  type GateCyclePick,
  type GateRef,
  gateOfStep,
  gatesWithCycles,
} from './gateCycleModel';
import { IntakeOrigin, originKeyOf, useIntakeOrigin } from './IntakeOrigin';
import { CrKnownFacts } from './KnownFacts';
import { MergeOrderNote } from './MergeOrderNote';
import { DoerObligationsTab } from './ObligationLedger';
import { doerRecordsByType } from './obligationLedgerModel';
import { snapshotObligationTitles } from './obligationTitles';
import { CrAbout } from './overview/CrAbout';
import { CrOverview } from './overview/CrOverview';
import { openTargetOf } from './overview/facts';
import { currentParkAt, ParkSuggestion, useParkSuggestion } from './ParkSuggestion';
import { PausedByNote } from './PausedByNote';
import { problemStepLabel } from './ProblemBanner';
import { RedoHistory } from './RedoHistory';
import {
  judgementWords,
  RedoScope,
  restartOffer,
  useRedoHost,
  useRedoRequests,
  useRedoSteps,
} from './RedoHost';
import { StepRail } from './StepRail';
import { UnblockPanel } from './UnblockPanel';
import { useCrDispatch } from './useCrDispatch';
import { type CrView, GRID_FOR_VIEW, isCrView, VIEW_STORAGE_KEY, ViewSwitch } from './ViewSwitch';

// What the detail panel was asked to show: a step a person clicked (its
// activityType), or the phases stage, which follows the live phase step until
// something else is picked (cr-focus-view-declutter 3.3).
type ShownPick = string | { readonly live: 'phases' };

// The step the panel shows and the phase the control bar's Redo rewinds in.
interface ShownStep {
  readonly activityType: string;
  readonly phaseId: string | null;
}

interface CrLiveViewProps {
  readonly snapshot: CrSnapshot;
  readonly accessToken: string;
  readonly apiUrl: string;
  // The CR's assignments and agents (the detail panel names agents from it);
  // null when the fetch failed (best-effort).
  readonly executionData: CrExecutionData | null;
  // `?step=<activityType>` — the step to open on first paint, so a link can
  // land on a specific card (the checklist's "Plan document →" points at
  // `release_planner`). Seeds `picked`; a click still wins from then on.
  readonly initialStep?: string | null;
  // `?act=override|resume|redo` — the Dashboard's buttons land on the action
  // they name, opened in the control bar when it is offered (stage 3, 6d).
  readonly initialAct?: ControlAct | null;
  // `?act=redo&step=&from=&note=` — the redo dialog, opened filled in (stage 4,
  // 9a: a Dispatcher's suggestion, a reworked plan's note). Null otherwise.
  readonly redoAsk?: RedoAsk | null;
  // The work item it belongs to ("from RQ-22", stage 2 chunk 4d); null when it
  // has none or it could not be read. A CR intake made also names that intake
  // (4f), which the page reads once for the details fold and the overview.
  readonly workItem?: LinkedWorkItem | null;
}

export function CrLiveView({
  snapshot,
  accessToken,
  apiUrl,
  executionData,
  initialStep = null,
  initialAct = null,
  redoAsk = null,
  workItem = null,
}: CrLiveViewProps) {
  const router = useRouter();
  const { state, connected, lastFoldedAt, refetchNow } = useLiveCrSnapshot(
    snapshot,
    apiUrl,
    accessToken,
  );
  // `picked` is the activityType the owner clicked, if any; `selectedNodeId`
  // is the graph node highlighted. They differ because a gate node and its
  // producer activity share an activityType but are distinct nodes.
  const [picked, setPicked] = useState<ShownPick | null>(initialStep);
  // The phase of the clicked step: a phase step's activityType repeats in
  // every phase, so the activityType alone cannot say whose runs to show.
  // `undefined` when the click named no phase (`shownStepOf` falls back).
  const [pickedPhaseId, setPickedPhaseId] = useState<string | null>();
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  // A panel member picked in the rail or the graph (in-session-doer-validation
  // 11.2): the panel shows that member's own run, read-only, beside the step
  // `picked` names. Every other selection clears it.
  const [pickedMember, setPickedMember] = useState<PanelMemberSelection | null>(null);
  // The gate and cycle the gate cycles tab shows (in-session-doer-validation
  // 11.3); null shows the gate that ran last, at its latest cycle.
  const [gateCyclePick, setGateCyclePick] = useState<GateCyclePick | null>(null);
  // The view: the overview by default; the last view picked is remembered, the
  // overview included, and only if it names a view we actually have. A link to
  // a step (`initialStep`) opens on the Steps view instead, so the step is on
  // screen, until another view is picked.
  const [storedView, setStoredView] = useStoredString(VIEW_STORAGE_KEY, 'local');
  const remembered: CrView = storedView !== null && isCrView(storedView) ? storedView : 'overview';
  const [stepLinked, setStepLinked] = useState(initialStep !== null);
  const view: CrView = remembered === 'overview' && stepLinked ? 'rail' : remembered;
  // The run of the step the card shows when it was opened from the overview's
  // earlier runs; null is the run the page shows. Every other selection clears it.
  const [pickedRunId, setPickedRunId] = useState<string | null>(null);
  // The header's "details" fold (slug, full branch, worktree, stamps) —
  // closed by default; nothing from the old header is gone, it is ranked.
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailRef = useRef<HTMLElement>(null);

  // An empty detail pane that says "select a step" is a dead first screen: the
  // step that is happening now (`liveStepOf` — the one resolver behind the
  // panel, the phases stage, the strip's chip and its shown mark) is shown by
  // default, but a click (`picked`) always wins over it.
  const live = useMemo(() => liveStepOf(state, state.openTickets), [state]);
  const waitingType = projectedTickets(state)[0]?.activityType ?? null;
  const shownStep = useMemo(
    () => shownStepOf(state, picked, pickedPhaseId, live),
    [state, picked, pickedPhaseId, live],
  );
  const shown = shownStep?.activityType ?? null;
  const shownPhaseId = shownStep?.phaseId ?? null;
  const shownNodeId = shownNodeIdOf(picked, selectedNodeId, live, shownStep);
  const shownMember = useMemo(
    () => shownMemberOf(state, shownStep, pickedMember),
    [state, shownStep, pickedMember],
  );

  const changeView = useCallback(
    (next: CrView) => {
      setStepLinked(false);
      setStoredView(next);
    },
    [setStoredView],
  );
  // A step picked from the overview or the primary action: a step view shows it.
  const showStepView = (): void => {
    if (view === 'overview') changeView('rail');
  };

  // An earlier run's step from the overview: the Steps view with that step in
  // the card (its run held in `pickedRunId`).
  const openRunStep = (runId: string, stepKey: string, phaseId: string | null): void => {
    const target = openTargetOf(state, runId, stepKey, phaseId);
    if (target === null) return;
    setSelectedNodeId(target.nodeId);
    setPicked(target.activityType);
    setPickedPhaseId(phaseId);
    setPickedMember(null);
    setPickedRunId(runId);
    showStepView();
  };

  // Shared by the rail, the graph and the plan-progress strip: whichever view
  // is on screen, clicking a node is the same act — select it, follow it in
  // the detail panel.
  const handleSelect = (nodeId: string, activityType: string | null): void => {
    setSelectedNodeId(nodeId);
    setPicked(activityType);
    setPickedPhaseId(
      phaseIdOfNode(
        nodeId,
        state.phases.map((p) => p.phase.id),
      ),
    );
    setPickedMember(null);
    setPickedRunId(null);
  };
  // A panel member's row: its step, in the phase it ran in, and the member.
  const handleSelectMember = (nodeId: string, member: PanelMemberSelection): void => {
    setSelectedNodeId(nodeId);
    setPicked(member.activityType);
    setPickedPhaseId(member.phaseId);
    setPickedMember(member);
    setPickedRunId(null);
  };
  // From a member's run back to its step: the row the member hangs off.
  const backToStep = (): void => {
    setPickedMember(null);
    setSelectedNodeId((id) => (id === null ? null : panelOwnerNodeId(id)));
  };
  // The strip's own: the phases stage names no single step, so it picks
  // whatever the phases are doing — re-resolved on every render.
  const handleStageSelect = (nodeId: string, activityType: string | null): void => {
    if (activityType === null && nodeId === phasesStageId(state)) {
      setSelectedNodeId(nodeId);
      setPicked({ live: 'phases' });
      setPickedMember(null);
      setPickedRunId(null);
      return;
    }
    handleSelect(nodeId, activityType);
  };

  // C1 — the parity-oracle hook. Mirror the live reducer's bug-class state onto
  // window.__ROGO_DEBUG so the interactive-session e2e can assert the client's
  // openTickets/status equals GET /:id/snapshot after every action — encoding
  // the incident's root cause (stale openTickets ⇒ wrong panel) as a standing
  // invariant. A CURATED, non-sensitive projection only (ids + status +
  // stamps), behind the page's auth — never the full reducer slice.
  // `lastFoldedAt` is the plan checklist's latency gate: `foldedAt −
  // occurredAt` on a `cr.activity.completed` is publish-to-fold.
  useEffect(() => {
    (globalThis as unknown as { __ROGO_DEBUG?: unknown }).__ROGO_DEBUG = {
      crId: state.changeRequest.id,
      status: state.changeRequest.status,
      openTicketIds: state.openTickets.map((t) => t.id),
      openTicketsLen: state.openTickets.length,
      lastFoldedAt,
    };
  }, [state.changeRequest.id, state.changeRequest.status, state.openTickets, lastFoldedAt]);

  const cr = state.changeRequest;
  const openTicket = projectedTickets(state)[0];
  // The open ticket a session belongs to: never a run's ask (05-asking-the-person).
  const sessionTicket = sessionTicketOf(openTicket);
  const api = useMemo(() => ({ apiUrl, accessToken }), [apiUrl, accessToken]);
  const intakeOrigin = useIntakeOrigin(api, cr.id, snapshot.changeRequest.metadata);

  // Stage 4: the redo requests (the history, the kept head's ref), the redo
  // dialog every Redo on the page opens, and the Dispatcher's word on this
  // change request — its marks, and whether anything landed under a waiting
  // step (the inputs check, R16).
  const redoMoved = `${cr.status}:${String(state.crActivityRecords.length)}:${String(state.phases.length)}:${String(state.openTickets.length)}`;
  const { requests: redoRequests, reload: reloadRedoRequests } = useRedoRequests(
    api,
    cr.id,
    redoMoved,
  );
  // The suggestion beside a park (_plans/jev/jev-pilots-implementation.md 4.5): read for the
  // current park, again whenever the change request moves — the triage bumps it when it answers.
  const parkSuggestion = useParkSuggestion(
    api,
    cr.id,
    currentParkAt(cr.status, state.problem ?? null),
    String(cr.revision),
  );
  // Every step's redo refusal and the run a redo would replace, read again whenever the
  // projection moves (a step, a park, the next generation's run).
  const redoSteps = useRedoSteps(
    api,
    cr.id,
    `${cr.status}:${String(state.projection.generation)}:${String(state.projection.seq)}`,
  );
  const [freshRedo, setFreshRedo] = useState<number | null>(null);
  const { redo, dialog: redoDialog } = useRedoHost({
    api,
    snapshot: state,
    redoSteps: redoSteps.view,
    requests: redoRequests,
    initialAsk: redoAsk,
    workItemNumber: workItem?.displayNumber ?? null,
    onRedone: (done) => {
      setFreshRedo(done.requestNumber);
      reloadRedoRequests();
      refetchNow();
    },
  });
  const {
    report: dispatchReport,
    reload: reloadDispatch,
    allow: allowTogether,
  } = useCrDispatch(
    api,
    cr.id,
    workItem?.customerId ?? null,
    `${cr.status}:${state.inFlight.state ?? 'none'}:${String(state.openTickets.length)}`,
  );
  const functionalAreas = useFunctionalAreas(api, [cr.repositoryId]);
  const dispatchLookups: DispatchLookups = useMemo(() => {
    const repositoryOf = (id: string) =>
      functionalAreas.repositories.find((r) => r.repositoryId === id);
    return {
      functionalAreaName: (repositoryId, functionalAreaId) =>
        repositoryOf(repositoryId)?.areas.find((a) => a.id === functionalAreaId)?.name ??
        functionalAreaId,
      repositoryName: (repositoryId) => repositoryOf(repositoryId)?.repositoryName ?? null,
      workItemNumber: (workItemId) =>
        workItem !== null && workItem.id === workItemId ? workItem.displayNumber : null,
    };
  }, [functionalAreas.repositories, workItem]);
  // The high-level design's component areas, by name in this repository's code map (8.1).
  const designAreaLabel = useCallback(
    (id: string) => dispatchLookups.functionalAreaName(cr.repositoryId, id),
    [dispatchLookups, cr.repositoryId],
  );
  const currentRecords = useMemo(() => runTreeReader(state).currentRunRecords(null), [state]);
  const highLevelDesign = useCrHighLevelDesign(currentRecords, designAreaLabel);
  const detailedDesign = useCrDetailedDesign(currentRecords, designAreaLabel);
  const gates = useMemo(() => gatesWithCycles(state), [state]);
  // Obligation id → title over the CR's ledgers, for the run audit's obligations (whose wire
  // carries the id alone; obligation-readability 3.3).
  const obligationTitles = useMemo(() => snapshotObligationTitles(state), [state]);
  const openBottomTab = useOpenBottomTab();
  // "Show cycle N" on the shown step's gate card: the gate cycles tab, at that
  // gate and cycle. None for a step that is no gate's, or a gate not yet run.
  const gateCycleLink = gateCycleLinkFor(gateOfStep(gates, shown, shownPhaseId), (pick) => {
    setGateCyclePick(pick);
    openBottomTab(GATE_CYCLES_TAB);
  });
  const bottomTabs = bottomTabsOf(
    state,
    highLevelDesign,
    detailedDesign,
    { crId: cr.id, apiUrl, accessToken },
    {
      gates,
      agents: executionData?.agents,
      pick: gateCyclePick,
      onPick: setGateCyclePick,
      onSelect: handleSelect,
      onSelectMember: handleSelectMember,
    },
  );
  const findingMarks = findingMarksOf(dispatchReport, cr.id, dispatchLookups);
  // Held (Phase 5): what started work it waits for, under the header, with Allow together.
  const held = findingMarks.find((mark) => mark.kind === 'held')?.held ?? null;
  // Whether it waits for a person is PipelineView's (stage 3, 6a), the one
  // derivation the Dashboard and the Work Items chips read too: an open
  // ticket on a CR that is not paused and not over. The status alone never
  // said it (a CR sat on its intake ticket for six minutes showing `design ·
  // live`), and a ticket a closed CR left pending is no one's turn.
  const awaitingHuman = state.inFlight.state === 'yours';
  const close = useMemo(() => deriveClose(state), [state]);
  // `focus` view hosts the CR-level stage strip up here (`StageStrip` is the
  // plan checklist's own; only `focus` needs the stages half of the model).
  const planProgress = useMemo(() => derivePlanProgress(state), [state]);
  // The stage holding the step the panel shows, by the resolver's mapping (a
  // phase step → the phases stage). `selectedNodeId` only tells a gate node
  // from its producer: a clicked stage whose activity is the one shown.
  const shownStageId = useMemo(() => {
    if (shownStep === null) return null;
    const clicked =
      typeof picked === 'string'
        ? planProgress.stages.find((s) => s.nodeId === selectedNodeId && s.activityType === picked)
        : undefined;
    return clicked?.id ?? stageOfStep(state, shownStep.activityType, shownStep.phaseId).stageId;
  }, [state, planProgress.stages, picked, selectedNodeId, shownStep]);
  // Redo on the control bar: from the step shown, or — for a step with
  // nothing to redo from yet — a plain Redo… that opens on the release plan.
  const shownTarget = shown === null ? null : redo.targetOf(shown, shownPhaseId);
  const closerGate = state.parkedGate?.closer === undefined ? null : state.parkedGate;
  const redoLabel = controlRedoLabel(redo.offered, closerGate, shownTarget);

  // Before a person continues the step that waits for them: what landed since
  // its base (8, R16). Above that step's panel only; it never blocks it.
  const inputsCheck =
    awaitingHuman && shown !== null && shown === waitingType ? (
      <InputsCheck
        key={openTicket?.id ?? 'waiting'}
        api={api}
        changeRequestId={cr.id}
        lookups={dispatchLookups}
        judged={dispatchReport?.judged ?? null}
        redoLabel={(step) => {
          const label = redo.dispatchLabel(step);
          return label === null ? null : midSentence(label);
        }}
        {...(redo.offered && {
          onRedo: (fill) => {
            redo.open({
              dispatchStep: fill.step,
              instructions: fill.note ?? '',
              updateBase: true,
              filledFrom: fill.judgedAt === null ? null : judgementWords(fill.judgedAt),
            });
          },
        })}
        onDismissed={reloadDispatch}
      />
    ) : null;
  const primary = (
    <CrPrimaryAction
      state={state}
      awaitingHuman={awaitingHuman}
      prUrl={close.prUrl}
      onGo={(activityType, phaseId) => {
        setPicked(activityType);
        setPickedPhaseId(phaseId);
        setPickedMember(null);
        setPickedRunId(null);
        showStepView();
        detailRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }}
    />
  );

  // The run an overview pick named, when it is not the run the page shows: the card reads that
  // run's step, read-only (`runId`, activity-view-rework 6.2), and this line names it.
  const pickedEarlierRun =
    pickedRunId === null
      ? null
      : (state.runs?.find((r) => r.id === pickedRunId && !r.current) ?? null);

  const activityDetail =
    shown === null ? (
      <p className="text-sm text-muted-foreground">Select a step in the timeline to inspect it.</p>
    ) : (
      <>
        {pickedEarlierRun !== null && (
          <Banner
            tone="info"
            className="flex flex-wrap items-center gap-2 text-xs"
            data-testid="earlier-run-note"
          >
            Run {pickedEarlierRun.number}, an earlier run: read-only.
            <Button
              type="button"
              variant="link"
              className="h-auto p-0 text-xs"
              onClick={() => {
                setPickedRunId(null);
              }}
            >
              Back to the run shown
            </Button>
          </Banner>
        )}
        <ActivityDetailPanel
          snapshot={state}
          activityType={shown}
          phaseId={shownPhaseId}
          nodeId={shownNodeId}
          apiUrl={apiUrl}
          accessToken={accessToken}
          onResolved={refetchNow}
          onSelect={handleSelect}
          agents={executionData?.agents}
          member={shownMember}
          onBackToStep={backToStep}
          redoRequests={redoRequests}
          runId={pickedRunId}
          designAreaLabel={designAreaLabel}
        />
      </>
    );

  return (
    <CrProvider crId={cr.id} apiUrl={apiUrl} accessToken={accessToken}>
      {/* The page's live snapshot for the conversation views docked on it (`useCrRead`): they
          read it instead of reading the CR again. */}
      <LiveCrSnapshotProvider snapshot={state} refetchNow={refetchNow}>
        {/* The page's one read of every phase's files, below `CrProvider` (it
          reads `useCr()`): the step card and the Files changed tab share it,
          and it stays mounted whichever tab is shown. With it, the page's one
          read of the review follow-ups every review card lists. */}
        <CrPageReads snapshot={state}>
          <FittedPage>
            {/* Measured at 1440x900 on the bare smoke fixture: shell chrome 57px
          plus main padding 64px leaves 779px. The 448px (28rem) row floor
          allows 331px of CR chrome, including margins and a session bar.
          Steps/Graph use 145px and Focus 219px before details open (its
          stage strip wraps to two rows), and details add 110px, which leaves
          Focus 2px inside the budget.
          Above the 331px budget the row keeps its floor and the document
          scrolls. R4-AC1 and R4-AC3 hold only within this budget: the smoke
          fixtures seed a bare draft without functional area tags;
          a banner, wrapped header or extra CR chrome reduces the budget. */}
            {/* The header, ranked (activity-cards-rework Phase 1). Primary: the
          number, the title, then the state word, the live dot and the
          lifecycle controls on the same line — never a row of their own.
          Everything else the old header showed is one muted line below
          (inside the sticky block) or behind "details". */}
            <header className="flex shrink-0 flex-col gap-1" data-testid="cr-header">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-mono text-xs text-muted-foreground">CR-{cr.crNumber}</span>
                {snapshot.project !== undefined && (
                  <Pill
                    className="bg-muted text-foreground"
                    data-testid="cr-project"
                    title="Project"
                  >
                    {snapshot.project.name}
                  </Pill>
                )}
                {/* A 32rem basis, not 0: when the title and the controls do not fit one line,
                    the controls wrap below and the title keeps the width — with a 0 basis the
                    title gave way instead and stacked one word per line. */}
                <h1 className="min-w-0 flex-[1_1_32rem] text-xl font-semibold leading-tight">
                  {cr.title}
                </h1>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={awaitingHuman ? 'awaiting_human' : cr.status} />
                  {/* The Dispatcher's marks, ink: held, out of date, overlaps (7c; Phase 5). */}
                  <FindingMarks marks={findingMarks} />
                  {cr.kind !== null && (
                    <Pill className={requestKindChip(cr.kind)}>{requestKindLabel(cr.kind)}</Pill>
                  )}
                  <span
                    className={`text-xs ${connected ? 'text-success' : 'text-warning'}`}
                    data-testid="cr-live"
                  >
                    {connected ? '● live' : '○ reconnecting…'}
                  </span>
                </div>
                {/* "Ask about this CR": the Ask framework's `cr` start (intake-reruns-and-ask-about-
                intake 4.7). It reads, and asks to act on cards, in its own window. */}
                <AskButton
                  kind="cr"
                  subjectId={cr.id}
                  label="Ask about this CR"
                  title={`Ask about CR-${String(cr.crNumber)}`}
                  apiUrl={apiUrl}
                  accessToken={accessToken}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Open CR-${String(cr.crNumber)} in window`}
                  title="Open in another window"
                  onClick={() => {
                    openWindow(crWindowPath(cr.id), crWindowName(cr.id));
                  }}
                >
                  ⧉
                </Button>
                {/* In the page's redo scope: a merge conflict's panel opens its Redo… (3.3). */}
                <RedoScope redo={redo}>
                  <CrControlBar
                    status={cr.status}
                    projection={state.projection}
                    crId={cr.id}
                    apiUrl={apiUrl}
                    accessToken={accessToken}
                    health={state.health}
                    problem={state.problem ?? null}
                    problemStepLabel={problemStepLabel(state)}
                    problemReviewerLabel={(activityType) =>
                      activityLabel(activityLabels(state), activityType)
                    }
                    awaitingHuman={awaitingHuman}
                    ticketOpen={openTicket !== undefined}
                    parkedGateLabel={parkedGateLabel(state)}
                    parkedGate={state.parkedGate}
                    redoLabel={redoLabel}
                    onRedo={() => {
                      redo.open(controlRedoTarget(closerGate, shown, shownPhaseId));
                    }}
                    initialAct={initialAct}
                    primary={primary}
                    stop={state.stop ?? null}
                    steppedInNote={steppedInNoteOf(state)}
                    parkSuggestion={
                      <ParkSuggestion
                        suggestion={parkSuggestion}
                        activityName={(activityType) =>
                          activityLabel(activityLabels(state), activityType)
                        }
                      />
                    }
                    unblock={
                      <UnblockPanel
                        api={api}
                        crId={cr.id}
                        stuck={readsUnblock(cr.status, state.inFlight.state, awaitingHuman)}
                        moved={`${cr.status}:${String(cr.revision)}`}
                      />
                    }
                    pausedBy={
                      <PausedByNote
                        api={api}
                        crId={cr.id}
                        paused={cr.status === 'paused'}
                        moved={`${cr.status}:${String(cr.revision)}`}
                      />
                    }
                    restart={restartOffer(state, redoSteps)}
                    crNumber={cr.crNumber}
                    // The high-level design (high-level-design 8.1) and the retrospectives
                    // (cr-retro §5.4) are in the bar's More menu, with Redo, Restart and Delete.
                    highLevelDesign={highLevelDesign}
                    onRedone={refetchNow}
                    onDeleted={() => {
                      router.push('/change-requests');
                    }}
                  />
                </RedoScope>
              </div>
              <MergeOrderNote orders={state.mergeOrders ?? []} />
              {/* Held (Phase 5): the started work it waits for, and Allow together. */}
              {held === null ? null : (
                <HeldNote
                  held={held}
                  subject={`CR-${String(cr.crNumber)}`}
                  onAllow={allowTogether}
                />
              )}
              {/* The functional areas the analyst classified this request into —
            what read scope, document selection and the scope verdict all run
            on. Editable here because a misfiled area is worth fixing late.
            The "details" fold sits at the end of this row: where the CR came
            from, the branch line and the stamps are behind it. */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <CrAreaTags
                  cr={cr}
                  apiUrl={apiUrl}
                  accessToken={accessToken}
                  editable
                  rollUp
                  onSaved={refetchNow}
                />
                {/* A native disclosure for its keyboard and aria semantics; its
                content renders in the sticky block, not inside this row. */}
                <Disclosure
                  open={detailsOpen}
                  onToggle={setDetailsOpen}
                  summary="details"
                  summaryClassName="select-none text-xs text-muted-foreground"
                  data-testid="cr-details-toggle"
                >
                  {null}
                </Disclosure>
              </div>
              {/* The facts a document gave when it showed a claim wrong, for a person to accept
            or decline, and the ones a run found contradicted by their own source
            (verified-review-cycle 10). Renders nothing while there is none. */}
              <CrKnownFacts
                api={{ apiUrl, accessToken }}
                changeRequestId={cr.id}
                refreshKey={recordsFingerprint(state)}
              />
            </header>

            {/* The sticky block: in Focus the stage strip, then the secondary line — one
          border under it, not three, and capped so five expanded phases
          cannot take the viewport (the full plan page has no cap). Always
          mounted, every view: it is the one place that answers "where are
          we" without opening any step. */}
            <div
              className="sticky top-0 z-10 -mx-1 mt-2 max-h-[40vh] shrink-0 overflow-auto border-b bg-background px-1 py-2"
              data-testid="cr-sticky"
            >
              {/* One flow list per view: the rail in Steps, the canvas in Graph,
            the stage strip up here in Focus — first in the sticky block, the
            flow above everything said about it (cr-focus-view-declutter 4.4).
            Never two lists of the same steps on one screen. The checklist is
            not one of these — it sits under the detail panel, the same place
            in every view. */}
              {view === 'focus' && (
                <div className="mb-2">
                  <StageStrip
                    stages={planProgress.stages}
                    currentStage={planProgress.currentStage}
                    shownStageId={shownStageId}
                    onSelect={handleStageSelect}
                  />
                </div>
              )}
              {/* Behind "details", kept mounted so its reads are not redone on
              every open: where it came from — its work item (4d) and, for a CR
              intake made, that intake and what the analyst understood (4f) —
              then the branch line. */}
              <div hidden={!detailsOpen} className="flex flex-col gap-1" data-testid="cr-fold">
                <IntakeOrigin origin={intakeOrigin} workItem={workItem} />
                <div
                  className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground"
                  data-testid="cr-secondary"
                >
                  <span className="font-mono">
                    {abbreviatedBranch(cr.featureBranchName)} → {cr.targetBranch}
                  </span>
                  {close.prUrl !== null && (
                    <a
                      href={close.prUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="hover:underline"
                    >
                      {closeSentence(close)}
                    </a>
                  )}
                  {close.prUrl === null && close.integrated === false && (
                    <span data-testid="cr-close-declined">{closeSentence(close)}</span>
                  )}
                  <Link
                    href={`/change-requests/${cr.id}/plan`}
                    className="text-info hover:underline"
                  >
                    Full plan
                  </Link>
                </div>
              </div>
              {detailsOpen && (
                <dl
                  className="mt-1 grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs"
                  data-testid="cr-details"
                >
                  <dt className="text-muted-foreground">slug</dt>
                  <dd className="break-all font-mono">{cr.slug}</dd>
                  <dt className="text-muted-foreground">branch</dt>
                  <dd className="break-all font-mono">{cr.featureBranchName ?? '(not created)'}</dd>
                  <dt className="text-muted-foreground">target</dt>
                  <dd className="font-mono">{cr.targetBranch}</dd>
                  <dt className="text-muted-foreground">worktree</dt>
                  <dd className="break-all font-mono">{cr.worktreePath ?? '—'}</dd>
                  <dt className="text-muted-foreground">created</dt>
                  <dd>{formatStamp(cr.createdAt)}</dd>
                  <dt className="text-muted-foreground">updated</dt>
                  <dd>{formatStamp(cr.updatedAt)}</dd>
                </dl>
              )}
              {/* A failed or cancelled CR is retro'd when the person says so (cr-retro §0). */}
              <RetrospectiveOffer
                crId={cr.id}
                status={cr.status}
                apiUrl={apiUrl}
                accessToken={accessToken}
              />
              {/* The run audit, once the CR has ended (run-audit-service 5.2). */}
              <RunAuditPanel
                crId={cr.id}
                status={cr.status}
                apiUrl={apiUrl}
                accessToken={accessToken}
                obligationTitles={obligationTitles}
              />
              {/* Phase 10 — a gate that ran out of cycles and passed anyway. The
            reviewers' rejections are the list of what the pipeline went on
            without; directly under the secondary line, not in a tab. */}
              {passedGateExhaustions(state).map((g) => (
                <div key={`${g.phaseId ?? 'cr'}-${g.producer}`} className="mt-2">
                  <GateExhaustedBanner snapshot={state} exhaustion={g} />
                </div>
              ))}
            </div>

            <div className="mt-2 flex shrink-0 items-center gap-3">
              <ViewSwitch view={view} onChange={changeView} />
              <Link
                href={`/change-requests/${cr.id}/activities`}
                className="text-sm text-muted-foreground hover:text-foreground hover:underline"
              >
                Activities
              </Link>
            </div>

            <div
              className={`mt-3 grid grid-cols-1 gap-6 lg:min-h-[28rem] lg:grow lg:basis-0 lg:grid-rows-[minmax(0,1fr)] ${
                // eslint-disable-next-line security/detect-object-injection -- typed CrView
                GRID_FOR_VIEW[view]
              }`}
              {...REGION_MARK}
            >
              {view === 'rail' && (
                <section
                  aria-label="Workflow steps"
                  className="min-w-0 overflow-auto rounded-lg border border-border p-2"
                >
                  {/* In the page's redo scope: "Redo from here" on every step row. */}
                  <RedoScope redo={redo}>
                    <StepRail
                      snapshot={state}
                      selectedNodeId={selectedNodeId}
                      onSelect={handleSelect}
                      onSelectMember={handleSelectMember}
                    />
                  </RedoScope>
                </section>
              )}

              {view === 'graph' && (
                <section aria-label="Workflow graph" className="min-w-0">
                  <WorkflowGraph
                    projection={state.projection}
                    crDefinition={state.workflowDefinition}
                    phaseDefinition={state.phaseWorkflowDefinition}
                    crActivityRecords={state.crActivityRecords}
                    runHistory={state}
                    phases={state.phases}
                    resolvedAgents={state.resolvedAgents}
                    openTickets={state.openTickets}
                    previewWait={state.previewWait}
                    baseVerification={state.baseVerification}
                    baseVerificationDeliveryError={baseVerificationDeliveryError(state)}
                    labels={activityLabels(state)}
                    selectedNodeId={selectedNodeId}
                    onSelect={handleSelect}
                    onSelectMember={handleSelectMember}
                  />
                </section>
              )}

              {/* The overview (activity-view-rework 6.3): the whole row, in
            place of the step view and the detail panel. */}
              {view === 'overview' && (
                <CrOverview
                  snapshot={state}
                  onOpenStep={openRunStep}
                  about={
                    <CrAbout
                      origin={intakeOrigin}
                      originKey={originKeyOf(snapshot.changeRequest.metadata)}
                      workItem={workItem}
                    />
                  }
                />
              )}

              {/* The detail panel and the plan, one column, in every step view: the
            plan is not a property of the Steps view, so it does not come and
            go with it. The operator's own split decides how much of each.
            Hidden, not unmounted, behind the overview: the card keeps its tab. */}
              <aside
                ref={detailRef}
                aria-label="Detail"
                hidden={view === 'overview'}
                className="min-h-[28rem] min-w-0 rounded-lg border p-4"
              >
                <GateCycleLinkContext.Provider value={gateCycleLink}>
                  <DetailPlanSplit
                    className="h-full"
                    detail={
                      // The step's card and the history open the page's redo dialog.
                      <RedoScope redo={redo}>
                        <div className="flex flex-col gap-4">
                          {inputsCheck}
                          {activityDetail}
                          <RedoHistory
                            requests={redoRequests}
                            runTree={state}
                            crId={cr.id}
                            crNumber={cr.crNumber}
                            freshNumber={freshRedo}
                          />
                        </div>
                      </RedoScope>
                    }
                    tabs={bottomTabs}
                  />
                </GateCycleLinkContext.Provider>
              </aside>
            </div>

            {/* ONE fixed spot, pinned to the bottom of the page, for whichever
          ticket is open — not nested in the selected step's panel, where it
          sat at a different height for every step and disappeared when you
          clicked another one. Same place every time is the whole point: you
          should never have to look for the way into the conversation. */}
            <SessionPeek
              className="mt-3 shrink-0"
              apiUrl={apiUrl}
              accessToken={accessToken}
              crId={cr.id}
              // A run's ask holds no session of its own: its panel is on the step (05).
              ticketId={sessionTicket?.id ?? null}
              kind={sessionTicket?.kind}
              roleName={(sessionTicket?.activityType ?? '').replaceAll('_', ' ')}
              vscodeDeepLink={sessionTicket?.vscodeDeepLink}
            />
          </FittedPage>
          {redoDialog}
        </CrPageReads>
      </LiveCrSnapshotProvider>
    </CrProvider>
  );
}

// The page's shared reads, below `CrProvider` (each reads `useCr()`): every phase's files, the
// review follow-ups each review card lists (design-review-convergence 8.5), and the run baselines.
function CrPageReads({
  snapshot,
  children,
}: {
  readonly snapshot: CrSnapshot;
  readonly children: ReactNode;
}) {
  return (
    <PhaseChangesProvider snapshot={snapshot}>
      <CrFollowUpsProvider snapshot={snapshot}>
        {/* The page's one read of the run baselines: the overview and the step
          cards' owner lines share it (activity-view-rework 5.2, 6.2). */}
        <RunBaselinesProvider>{children}</RunBaselinesProvider>
      </CrFollowUpsProvider>
    </PhaseChangesProvider>
  );
}

// The bottom panel's tabs: the plan always; the files the change request
// changed once development is done (`developmentDone`); the high-level
// design once the architect has submitted one; then one obligations tab per
// doer that answered a list (design, plan, developer — one list per phase),
// its doer's answers beside every reviewer's word. Each tab's content mounts
// only while it is selected (`DetailPlanSplit`), which keeps Mermaid/ELK
// lazy; the files' reads are the page's (`PhaseChangesProvider`), so they
// stay whichever tab shows. Last, the gate cycles once some gate has a
// cycle-stamped record (in-session-doer-validation 11.3): one gate cycle in
// the order it happened, each stage a way into its card.
function bottomTabsOf(
  state: CrSnapshot,
  highLevelDesign: HighLevelDesignModel | null,
  detailedDesign: DetailedDesignModel | null,
  fileAccess: { readonly crId: string; readonly apiUrl: string; readonly accessToken: string },
  gateCycles: {
    readonly gates: readonly GateRef[];
    readonly agents: readonly AgentName[] | undefined;
    readonly pick: GateCyclePick | null;
    readonly onPick: (pick: GateCyclePick) => void;
    readonly onSelect: (nodeId: string, activityType: string) => void;
    readonly onSelectMember: (nodeId: string, member: PanelMemberSelection) => void;
  },
): readonly [BottomPanelTab, ...BottomPanelTab[]] {
  const tabs: [BottomPanelTab, ...BottomPanelTab[]] = [
    {
      id: 'plan',
      label: 'Plan',
      content: <PlanChecklist snapshot={state} layout="top" skippable />,
    },
  ];
  if (developmentDone(state)) {
    tabs.push({
      id: 'files-changed',
      label: <FilesChangedLabel snapshot={state} />,
      content: <CrFilesChanged snapshot={state} />,
    });
  }
  if (highLevelDesign !== null) {
    tabs.push({
      id: 'high-level-design',
      label: 'High-level design',
      content: <HighLevelDesign model={highLevelDesign} />,
    });
  }
  if (detailedDesign !== null) {
    tabs.push({
      id: 'detailed-design',
      label: 'Detailed design',
      content: <DetailedDesign model={detailedDesign} />,
    });
  }
  const labels = activityLabels(state);
  for (const [activityType, records] of doerRecordsByType(state)) {
    tabs.push({
      id: `obligations-${activityType}`,
      label: `${activityLabel(labels, activityType)} obligations`,
      content: <DoerObligationsTab records={records} snapshot={state} {...fileAccess} />,
    });
  }
  if (gateCycles.gates.length > 0) {
    tabs.push({
      id: GATE_CYCLES_TAB,
      label: 'Gate cycles',
      content: <GateCycleView snapshot={state} {...gateCycles} />,
    });
  }
  return tabs;
}

// What "Show cycle N" on a gate card reaches: the gate cycles tab at `gate`.
function gateCycleLinkFor(
  gate: GateRef | null,
  open: (pick: GateCyclePick) => void,
): GateCycleLink | null {
  if (gate === null) return null;
  return {
    canShow: (cycle) => cycle >= 1 && cycle <= gate.cycles,
    show: (cycle) => {
      open({ gateKey: gate.key, cycle });
    },
  };
}

// `unblock_cr` is read for a change request the page shows blocked (not on a person's turn) or
// stuck in its column (_plans/dispatcher-keeps-work-moving.md 4.4).
function readsUnblock(status: string, inFlight: string | null, awaitingHuman: boolean): boolean {
  return (status === 'blocked' && !awaitingHuman) || inFlight === 'stuck';
}

function StatusBadge({ status }: { readonly status: string }) {
  return <Pill className={crStatusChip(status)}>{crStatusLabel(status)}</Pill>;
}

// The step the panel shows: a clicked step, in the phase it was clicked in;
// a change-request step's (one the CR's own table runs: `local_verification`
// checks the final review and a phase's code review alike) at no phase; else
// with the phase of its latest run (a step run, never a panel member's);
// the phases stage's pick, which follows the live step while it is a phase
// step, else the latest phase's last record; else the live step itself. A
// phases pick before any phase started shows the live step, as before.
function shownStepOf(
  state: CrSnapshot,
  picked: ShownPick | null,
  pickedPhaseId: string | null | undefined,
  live: LiveStep | null,
): ShownStep | null {
  if (typeof picked === 'string') {
    if (pickedPhaseId !== undefined) return { activityType: picked, phaseId: pickedPhaseId };
    if (runsAtCrLevel(state, picked)) return { activityType: picked, phaseId: null };
    const runs = stepRecords(runTreeReader(state).currentRunRecords()).filter(
      (r) => r.activityType === picked,
    );
    return { activityType: picked, phaseId: runs.at(-1)?.phaseId ?? null };
  }
  if (picked !== null) {
    const followed = live !== null && live.phaseId !== null ? live : latestPhaseStep(state);
    if (followed !== null) {
      return { activityType: followed.activityType, phaseId: followed.phaseId };
    }
  }
  return live === null ? null : { activityType: live.activityType, phaseId: live.phaseId };
}

// The node the shown step was picked on, so the card reads the same workflow step's records as
// that row (`runTree.ts`): the clicked one, or the live step's while the card follows it.
function shownNodeIdOf(
  picked: ShownPick | null,
  selectedNodeId: string | null,
  live: LiveStep | null,
  shownStep: ShownStep | null,
): string | null {
  if (typeof picked === 'string') return selectedNodeId;
  const following =
    live !== null &&
    live.activityType === shownStep?.activityType &&
    live.phaseId === shownStep.phaseId;
  return following ? live.nodeId : null;
}

// Whether the CR's own table runs `activityType`: an activity step, or a gate's producer or
// validator.
function runsAtCrLevel(state: CrSnapshot, activityType: string): boolean {
  return state.workflowDefinition.steps.some((step) =>
    step.kind === 'gate_cycle'
      ? step.config.producerActivityType === activityType ||
        step.config.validatorActivityTypes.includes(activityType)
      : step.activityType === activityType,
  );
}

// The member the panel shows: the picked one while the panel is on its step
// and the member's record is still in the snapshot, else none — the step's
// own card. A pick the live step moved away from is not shown.
function shownMemberOf(
  state: CrSnapshot,
  shownStep: ShownStep | null,
  member: PanelMemberSelection | null,
): PanelMemberSelection | null {
  if (member === null || shownStep === null) return null;
  if (shownStep.activityType !== member.activityType || shownStep.phaseId !== member.phaseId) {
    return null;
  }
  return panelMemberRecord(runTreeReader(state).currentRunRecords(), member) === null
    ? null
    : member;
}

function steppedInRecordOf(state: CrSnapshot): ActivityRecordRow | null {
  if (state.projection.state.park?.kind !== 'stepped_in') return null;
  const ids = new Set(state.projection.state.park.recordIds);
  return (
    [...state.crActivityRecords, ...state.phases.flatMap((phase) => phase.activityRecords)].find(
      (record) => ids.has(record.id),
    ) ?? null
  );
}

// "<name> stepped in on <step>." — the live event's words, or the stepped-in record's step.
function steppedInNoteOf(state: CrSnapshot): string | null {
  if (state.changeRequest.status !== 'stepped_in') return null;
  const activityType =
    state.projection.state.position.activityType ?? steppedInRecordOf(state)?.activityType ?? null;
  const step =
    activityType === null ? 'a step' : activityLabel(activityLabels(state), activityType);
  return `${state.steppedIn?.by ?? 'A person'} stepped in on ${step}.`;
}

// The page's main action, the dark button at the right end of the title row
// (_plans/ui-consistency-pass.md): the step waiting on you, or the pull
// request once it is done. Resume is the control bar's own.
function CrPrimaryAction({
  state,
  awaitingHuman,
  prUrl,
  onGo,
}: {
  readonly state: CrSnapshot;
  readonly awaitingHuman: boolean;
  readonly prUrl: string | null;
  readonly onGo: (activityType: string, phaseId: string | null) => void;
}) {
  const openTicket = projectedTickets(state)[0];
  if (awaitingHuman && openTicket !== undefined) {
    const step =
      state.activities.find((a) => a.activityType === openTicket.activityType)?.displayName ??
      openTicket.activityType.replaceAll('_', ' ');
    return (
      <Button
        type="button"
        size="sm"
        onClick={() => {
          onGo(openTicket.activityType, openTicket.phaseId);
        }}
      >
        {`Go to ${step}`}
      </Button>
    );
  }
  // Stepped in (04-join-any-session): the main action is Carry on, from the stepped-in step's card,
  // where the chat and the carry-on message are — never a plain Resume.
  const stepped = steppedInRecordOf(state);
  if (state.changeRequest.status === 'stepped_in' && stepped !== null) {
    return (
      <Button
        type="button"
        size="sm"
        data-testid="carry-on-go"
        onClick={() => {
          onGo(stepped.activityType, stepped.phaseId);
        }}
      >
        Carry on
      </Button>
    );
  }
  if (state.changeRequest.status === 'completed' && prUrl !== null) {
    return (
      <Button asChild size="sm">
        <a href={prUrl} target="_blank" rel="noreferrer">
          Open PR
        </a>
      </Button>
    );
  }
  return null;
}

// The open ticket a session belongs to: never a run's ask (05-asking-the-person), which holds none.
function sessionTicketOf<T extends { kind: string }>(
  ticket: T | undefined,
): (T & { kind: Exclude<T['kind'], 'ask'> }) | undefined {
  if (ticket === undefined || ticket.kind === 'ask') return undefined;
  return ticket as T & { kind: Exclude<T['kind'], 'ask'> };
}

function controlRedoLabel(
  offered: boolean,
  closer: ParkedGateView | null,
  shown: { label: string } | null,
): string | null {
  if (!offered) return null;
  if (closer !== null) return 'Redo from Developer…';
  return shown === null ? 'Redo…' : `Redo from ${midSentence(shown.label)}…`;
}

function controlRedoTarget(
  closer: ParkedGateView | null,
  shown: string | null,
  phaseId: string | null,
) {
  if (closer !== null) return { step: { activityType: 'developer', phaseId: closer.phaseId } };
  if (shown === null) return {};
  return { step: { activityType: shown, phaseId } };
}

function parkedGateLabel(state: CrSnapshot): string | null {
  const gate = state.parkedGate;
  if (gate === null) return null;
  if (gate.closer !== undefined) return 'Phase completion';
  return gateLabelFor(state, gate.producer, gate.phaseId);
}
