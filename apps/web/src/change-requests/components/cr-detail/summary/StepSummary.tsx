'use client';

// The step card's Summary tab (_plans/activity-view-rework/implementation-plan.md 2.1, Phase 4):
// what the step needs from the person, first — the open ticket's ask with its actions, and what went
// wrong, in plain words — then the agreed layout for the step's moment. It always reads the step's
// LATEST run: the cycle picker changes Detail, never this.
//
// Built in layers, top to bottom; a layer with nothing to say renders nothing (the golden rule:
// no line from an empty field, no filler):
//   1. what went wrong (`failureOf`): a failure, a block, an invalid result or an end, in plain
//      words — the raw message stays in Detail; a record a restart closed reads "stopped by a
//      restart", never as a failure
//   2. `WaitingForYou` with the ticket's actions
//   3. the agreed layout for the moment (`agreedLayout`): before it runs, what is known in advance
//      (nothing known: nothing, the header's chip says "not started"); while it runs, G from the
//      run's conversation (`LiveProgress`); after it ran, the agreed idea — with the owner line
//      (cost · time · rounds, `OwnerLine`) right under its outcome.

import { isRecord } from '@rogo/api-schemas/primitives';
import { type ReactNode, useMemo } from 'react';
import type { FileChangeFacts, FileDiffFacts } from '@/change-requests/lib/fileChanges';
import { derivePreviewUrl } from '@/change-requests/lib/previewUrl';
import { runTreeReader, shownWorkflowStep } from '@/change-requests/lib/runTree';
import type { StepState } from '@/change-requests/lib/stepState';
import { isWorkflowStuck } from '@/change-requests/lib/workflowStuck';
import { Banner } from '@/shared/components/ui/banner';
import { Facts } from '@/shared/components/ui/facts';
import { formatDuration } from '@/shared/lib/formatDuration';
import type {
  ActivityRecordRow,
  CrSnapshot,
  InteractiveTicketRow,
  WorkflowStepRow,
} from '../../../lib/snapshotTypes';
import { DetailedDesign } from '../../detailed-design/DetailedDesign';
import {
  type DetailedDesignModel,
  fromDetailedDesign,
  partNamesOf,
} from '../../detailed-design/view-model';
import { HighLevelDesign } from '../../high-level-design/HighLevelDesign';
import { fromSolutionDesign, type HighLevelDesignModel } from '../../high-level-design/view-model';
import { agentLabelOf, plannedReviewFlow, recordFinder } from '../review/reviewFlowModel';
import { StepActions } from '../StepActions';
import { contractPayload } from '../stepPanelKit';
import { Outcome, UnderOutcome } from './blocks';
import { type DeveloperFile, DeveloperFiles } from './DeveloperFiles';
import { digestOf } from './digest';
import { failureOf, type SummaryFailure } from './failure';
import { LiveProgress } from './LiveProgress';
import { agreedLayout, Headline, type Live, renderLayout, Warnings } from './layouts';
import { summaryFor } from './minimal';
import { fileChangesOf, momentOf, type StepContext, stepViewOf, upstream } from './model';
import { OwnerLine } from './OwnerLine';
import { PlannedReviewFlowSummary, ReviewFlowSummary } from './rounds';

interface StepSummaryProps {
  readonly snapshot: CrSnapshot;
  // The step shown: its activity type, its scope (`undefined`: every run of the type) and the
  // node the page selected it by.
  readonly activityType: string;
  readonly phaseId: string | null | undefined;
  readonly nodeId?: string | null | undefined;
  // The run to read the step in: an earlier run the overview opened (no ticket, no actions on it).
  // Null or absent: the run shown.
  readonly runId?: string | null | undefined;
  // A functional area's name in this repository's code map, for the high-level design's parts.
  readonly designAreaLabel?: ((id: string) => string) | undefined;
  // What `/changes` knows of the step's phase and how to fetch a diff there: the developer's
  // files open as on Detail.
  readonly changes?: ReadonlyMap<string, FileChangeFacts> | undefined;
  readonly loadDiff?: ((path: string) => Promise<FileDiffFacts>) | undefined;
  // The step's latest run, and the state the header shows for it.
  readonly record: ActivityRecordRow | null;
  readonly state: StepState;
  // The step's open ticket; null when none is open.
  readonly ticket: InteractiveTicketRow | null;
  readonly crId: string;
  readonly apiUrl: string;
  readonly accessToken: string;
  readonly onResolved: () => void;
}

// The step as the Summary reads it: the workflow step that runs the type (a stand-in where the
// scope's table has none — the fallback), its rounds in the run shown, upstream as of the record.
interface SummaryView {
  readonly ctx: StepContext;
  // The workflow step's own row; null where the stand-in was used (no owner line then).
  readonly workflowStep: WorkflowStepRow | null;
}

function standIn(activityType: string): WorkflowStepRow {
  return {
    id: `step-${activityType}`,
    stepIndex: -1,
    nextStepIndex: null,
    kind: 'activity',
    activityType,
    config: {},
  };
}

export function summaryViewOf(
  snapshot: CrSnapshot,
  shown: {
    readonly activityType: string;
    readonly phaseId: string | null | undefined;
    readonly nodeId?: string | null | undefined;
    readonly runId?: string | null | undefined;
  },
  record: ActivityRecordRow | null,
): SummaryView {
  const phaseId = shown.phaseId ?? record?.phaseId ?? null;
  const reader = runTreeReader(snapshot);
  const workflowStep = shownWorkflowStep(
    snapshot,
    { activityType: shown.activityType, phaseId, nodeId: shown.nodeId ?? null },
    reader,
  );
  const step = stepViewOf(snapshot, {
    step: workflowStep ?? standIn(shown.activityType),
    activityType: shown.activityType,
    phaseId,
    runId: shown.runId ?? null,
  });
  return { ctx: { snapshot, step, record }, workflowStep };
}

export function StepSummary({
  snapshot,
  activityType,
  phaseId,
  nodeId,
  runId,
  designAreaLabel,
  changes,
  loadDiff,
  record,
  state,
  ticket,
  crId,
  apiUrl,
  accessToken,
  onResolved,
}: StepSummaryProps) {
  const view = useMemo(
    () => summaryViewOf(snapshot, { activityType, phaseId, nodeId, runId }, record),
    [snapshot, activityType, phaseId, nodeId, runId, record],
  );
  const { ctx, workflowStep } = view;
  const moment = momentOf(state);
  const failure = failureOf(snapshot, record, state);
  const planned = plannedReviewFlow(snapshot, ctx.step);
  const design = useMemo(
    () => (moment === 'after' ? designOf(view.ctx, designAreaLabel) : null),
    [moment, view.ctx, designAreaLabel],
  );
  // The owner line, on a step that has run: under the outcome, else last.
  const owner =
    record !== null && moment !== 'before' && workflowStep !== null ? (
      <OwnerLine
        rounds={ctx.step.rounds}
        scope={ctx.step.phaseId === null ? 'cr' : 'phase'}
        stepKey={workflowStep.id}
      />
    ) : null;
  const layout = (
    <MomentLayout
      ctx={ctx}
      state={state}
      failure={failure}
      design={design}
      files={
        moment === 'after' && activityType === 'developer' ? (
          <DeveloperFiles
            files={developerFilesOf(record)}
            areaOf={areaOfPath(ctx, designAreaLabel)}
            changes={changes}
            loadDiff={loadDiff}
          />
        ) : null
      }
      crId={crId}
      apiUrl={apiUrl}
      accessToken={accessToken}
    />
  );
  const outcomeShown = failure !== null || (design === null && hasOutcome(ctx, state, moment));
  return (
    <div className="space-y-4 text-sm" data-testid="step-summary">
      {failure !== null && <FailureLine failure={failure} under={owner} />}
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
      <UnderOutcome.Provider value={failure === null ? owner : null}>
        {layout}
      </UnderOutcome.Provider>
      {moment !== 'before' && (
        <ReviewFlowSummary
          records={flowRecordsOf(ctx)}
          agentNameOf={(r) => agentLabelOf(snapshot, r)}
          findRecord={recordFinder(snapshot)}
        />
      )}
      {planned !== null && <PlannedReviewFlowSummary planned={planned} />}
      {!outcomeShown && owner}
    </div>
  );
}

function flowRecordsOf(ctx: StepContext): readonly ActivityRecordRow[] {
  const own = ctx.step.rounds.flatMap((r) => r.records.map((s) => s.record));
  if (own.some((r) => r.reviewTurn !== undefined)) return own;
  const { runId, activityType, phaseId } = ctx.step;
  if (runId !== null && runId !== (ctx.snapshot.currentRunId ?? null)) return own;
  return runTreeReader(ctx.snapshot)
    .currentRunRecords(phaseId)
    .filter((r) => r.reviewTurn?.producer === activityType || r.activityType === activityType);
}

// A failure that left nothing to show: the layout of what it made is not drawn.
const NOTHING_MADE: ReadonlySet<SummaryFailure['kind']> = new Set(['restart', 'failed', 'ended']);

// A design step's design, the same view as the bottom panel's tab: what its run submitted — the
// architect's high-level design, the detailed design's files by area. Null for any other step,
// or a design without one.
type StepDesign =
  | { readonly kind: 'high-level'; readonly model: HighLevelDesignModel }
  | { readonly kind: 'detailed'; readonly model: DetailedDesignModel };

function designOf(
  ctx: StepContext,
  areaLabel: ((id: string) => string) | undefined,
): StepDesign | null {
  if (ctx.record === null) return null;
  const options = areaLabel === undefined ? {} : { areaLabel };
  const payload = contractPayload(ctx.record);
  if (ctx.step.activityType === 'solution_architect') {
    const model = fromSolutionDesign(payload, options);
    return model === null ? null : { kind: 'high-level', model };
  }
  if (ctx.step.activityType === 'detailed_design') {
    // The parts its files serve, by their names in the high-level design it details.
    const partName = partNamesOf(contractPayload(upstream(ctx, 'solution_architect', 'cr')));
    const model = fromDetailedDesign(payload, { ...options, partName });
    return model === null ? null : { kind: 'detailed', model };
  }
  return null;
}

// The developer's changed files, from its record.
function developerFilesOf(record: ActivityRecordRow | null): DeveloperFile[] {
  const rows = fileChangesOf(record);
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row: unknown) => {
    if (!isRecord(row) || typeof row['filePath'] !== 'string') return [];
    return [
      {
        path: row['filePath'],
        op: typeof row['operation'] === 'string' ? row['operation'] : 'modify',
        isTest: row['isTest'] === true,
      },
    ];
  });
}

// A path's functional area as the detailed design placed it — null for a path it does not list,
// or one it left unmapped (the folder groups it then).
function areaOfPath(
  ctx: StepContext,
  areaLabel: ((id: string) => string) | undefined,
): (path: string) => string | null {
  const design = contractPayload(upstream(ctx, 'detailed_design', 'cr'));
  const areas = new Map<string, string>();
  for (const file of Array.isArray(design?.['files']) ? design['files'] : []) {
    if (!isRecord(file) || typeof file['path'] !== 'string') continue;
    const first: unknown = Array.isArray(file['areas']) ? file['areas'][0] : undefined;
    if (typeof first === 'string' && first !== 'unmapped') {
      areas.set(file['path'], areaLabel?.(first) ?? first);
    }
  }
  return (path) => areas.get(path) ?? null;
}

function MomentLayout({
  ctx,
  state,
  failure,
  design,
  files,
  crId,
  apiUrl,
  accessToken,
}: {
  readonly ctx: StepContext;
  readonly state: StepState;
  readonly failure: SummaryFailure | null;
  readonly design: StepDesign | null;
  // The developer's files, clickable, in place of the layout's list.
  readonly files: ReactNode;
  readonly crId: string;
  readonly apiUrl: string;
  readonly accessToken: string;
}) {
  const moment = momentOf(state);
  if (failure !== null && NOTHING_MADE.has(failure.kind)) return null;
  // Waiting on the person: the ask above is the step's content.
  if (state.kind === 'waiting') return null;
  const d = digestOf(ctx);
  if (moment === 'during') {
    return (
      <LiveProgress
        crId={crId}
        record={ctx.record}
        rounds={ctx.step.rounds.length}
        digest={d}
        roleName={ctx.step.label}
        apiUrl={apiUrl}
        accessToken={accessToken}
      />
    );
  }
  if (design?.kind === 'high-level') return <HighLevelDesign model={design.model} />;
  if (design?.kind === 'detailed') return <DetailedDesign model={design.model} />;
  if (files !== null) {
    return (
      <>
        <Headline d={d} />
        <Warnings d={d} />
        {files}
      </>
    );
  }
  const id = agreedLayout(ctx.step.activityType, moment);
  return (
    <>
      {id === 'minimal' ? summaryFor(moment, ctx) : renderLayout(id, d, moment, settledLive(ctx))}
    </>
  );
}

// What the after layouts read of the run itself: how long it took, how many rounds.
function settledLive(ctx: StepContext): Live {
  return {
    now: null,
    duration: formatDuration(
      ctx.record?.startedAt ?? null,
      ctx.record?.completedAt ?? null,
      Date.now(),
    ),
    rounds: ctx.step.rounds.length,
    stages: [],
    feed: [],
  };
}

// Whether the layout drawn leads with an outcome line (the owner line then sits under it).
function hasOutcome(
  ctx: StepContext,
  state: StepState,
  moment: ReturnType<typeof momentOf>,
): boolean {
  if (moment !== 'after' || state.kind === 'waiting') return false;
  if (agreedLayout(ctx.step.activityType, 'after') === 'minimal') {
    return summaryFor('after', ctx) !== null;
  }
  return digestOf(ctx).headline !== null;
}

// What went wrong, first on the Summary, in plain words.
function FailureLine({
  failure,
  under,
}: {
  readonly failure: SummaryFailure;
  readonly under: ReactNode;
}) {
  return (
    <div data-testid="summary-failure" data-kind={failure.kind}>
      <UnderOutcome.Provider value={under}>
        <Outcome tone={failure.tone} sub={failure.why} testId="summary-failure-line">
          {failure.headline}
        </Outcome>
      </UnderOutcome.Provider>
    </div>
  );
}

// What the step waits on the person for: the ticket's ask and its actions (`StepActions`), in
// the "Waiting for you" banner. The same block on Summary and at the top of Detail's body.
export function WaitingForYou({
  snapshot,
  ticket,
  crId,
  apiUrl,
  accessToken,
  onResolved,
}: {
  readonly snapshot: CrSnapshot;
  readonly ticket: InteractiveTicketRow;
  readonly crId: string;
  readonly apiUrl: string;
  readonly accessToken: string;
  readonly onResolved: () => void;
}) {
  const actions = (
    <StepActions
      ticket={ticket}
      crId={crId}
      crNumber={snapshot.changeRequest.crNumber}
      apiUrl={apiUrl}
      accessToken={accessToken}
      onResolved={onResolved}
      stuck={isWorkflowStuck(snapshot)}
      preview={
        ticket.activityType === 'integration_review' ? derivePreviewUrl(snapshot) : undefined
      }
    />
  );
  // A run's ask says it waits itself — its question set is tagged "Waiting for you", in the run's
  // thread or alone — so no frame around it.
  if (ticket.kind === 'ask') return <div data-testid="waiting-for-you">{actions}</div>;
  return (
    <Banner tone="info" className="p-3" data-testid="waiting-for-you">
      <div className="mb-2 text-xs font-medium">Waiting for you</div>
      {actions}
    </Banner>
  );
}

// The states that need a sentence, not a chip: an invalid deliverable says
// why; a failure says it failed (the server's string lives in the details).
export function StateNotice({
  state,
  record,
}: {
  readonly state: StepState;
  readonly record: ActivityRecordRow | null;
}) {
  if (state.kind === 'delivered-invalid') {
    return (
      <div
        className="rounded border border-warning/30 bg-warning/10 p-2 text-xs text-warning"
        data-testid="delivered-invalid"
      >
        <div className="font-medium">The result is in git but does not pass this step's check.</div>
        <Facts items={state.reasons} className="mt-1" />
      </div>
    );
  }
  if (state.kind === 'ended') {
    return (
      <div className="rounded border bg-muted p-2 text-xs text-muted-foreground">
        This step {state.label}
        {state.receipt?.by !== null && state.receipt?.by !== undefined && ` (${state.receipt.by})`}
        {state.reasons.length > 0 && `: ${state.reasons.join('; ')}`}.
      </div>
    );
  }
  // Parked (failures-always-visible 3.2): a delivery that failed after the
  // agent's result was kept, a spent session cap. First on the card, with why.
  if (state.kind === 'blocked') {
    return (
      <div
        className="rounded border border-warning/30 bg-warning/10 p-2 text-xs text-warning"
        data-testid="step-blocked"
      >
        <div className="font-medium">This step is blocked.</div>
        <Facts items={state.reasons} className="mt-1" />
      </div>
    );
  }
  if (state.kind === 'failed') {
    return (
      <div
        className="rounded border border-destructive/30 bg-destructive/10 p-2 text-xs text-destructive"
        data-testid="step-failed"
      >
        This step failed.
        {record?.errorMessage != null && !looksLikeCode(record.errorMessage) && (
          <span> {record.errorMessage}</span>
        )}
        {record?.errorMessage != null && looksLikeCode(record.errorMessage) && (
          <span> See Technical details.</span>
        )}
      </div>
    );
  }
  // A headless step that is RUNNING shows nothing else on this card — no
  // stream, no partial output — so without a sentence here the panel reads as
  // a hung page. It is not hung; there is simply nothing to show until the
  // agent submits its deliverable.
  if (state.kind === 'running') {
    return (
      <div className="rounded border bg-muted p-2 text-xs text-muted-foreground">
        Working. A headless step has nothing to show until it submits its result — that lands here
        when it does.
      </div>
    );
  }
  return null;
}

// `INTERNAL_ERROR`, `WORKFLOW_SIGNAL_FAILED` — a server code, not a sentence.
function looksLikeCode(message: string): boolean {
  return /^[A-Z][A-Z0-9_]{2,}$/.test(message.trim());
}
