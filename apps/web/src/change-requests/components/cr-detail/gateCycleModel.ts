import type { FindingHistoryRow } from '@rogo/api-schemas';
import { gateState, projectedPhases, stepKey } from '@/change-requests/lib/projectedState';
// One gate cycle, in the order things happened (in-session-doer-validation 11.3) — the data behind
// `<GateCycleView>`, read from the CR snapshot, never fetched.
//
// A gate cycle is a sequence: the doer's run (and the checks inside its session — refused submits,
// the ready-for-review turn, the obligation judge's rounds), the validators, and the gate's
// decision. Each lives in its own record; nothing on the page lined them up until this. A past
// CR's cycle may also hold the round that put the reviewers' questions to the doer and the
// reviewers' re-runs with the answers: that round is gone (obligation-list-review-and-scoped-
// revision 5.3), its records stay, and the view still draws them.
//
// Read off the gate's definition (`producerActivityType`, `validatorActivityTypes`, the budget the
// api worked out, `gateBudgets`) and the step records (`stepRecords`: a panel's members are not a
// step's run; they come back through `panelRunFor`). The verdicts of a round are
// `deriveGateSummary`'s — the summary row on every gate card — so the two never disagree. Where a
// record stands in the cycle:
//   - the doer: the producer's record stamped with the cycle; cycle 1's is the producer's own step,
//     which runs before the gate loop and carries no cycle (`CyclePicker`'s note on CR-8);
//   - a validator: its records at the cycle — the first one is the verdict; on a past record, a
//     later one naming it in `supersedesRecordId` is its re-run with the doer's answers
//     (design-review-convergence 8.4);
//   - the answer round (past records only): the `answer_review_questions` record at the cycle
//     whose `doerActivityType` is the producer.
//
// A past record's validator may be a review panel, its members run beside a consolidator; a new
// review is one reviewer per level (obligation-list-review-and-scoped-revision Phase 1).
//
// Every record of the cycle — the doer, each validator and panel member, a past record's answer
// round and re-runs — carries its own refused submits, and the header counts them all, saying how many were
// a reviewer's ("3 refused submits (1 by a reviewer)"): a reviewer refused on its attestation is
// as much the cycle's story as a doer refused on its citations. An accepted submit's number is the
// run's own count of its submits (`submitAttempts`, `submitCountOf`), never the refusals + 1.

import {
  correctionExecutionSchema,
  DOER_ACTIVITY_TYPE_PARAMETER,
  type FailedEntryRecord,
  failedEntrySchema,
  type JudgedEntryRead,
  type ObligationText,
  REVIEW_QUESTIONS_PARAMETER,
  readValidationRecord,
  readyCheckItemSchema,
  roundQuestionSchema,
  SUPERSEDES_RECORD_PARAMETER,
  submitReviewAnswersSchema,
  type ValidationRecordRead,
} from '@rogo/api-schemas';
import type { z } from 'zod';

import { activityLabel, activityLabels } from '@/change-requests/lib/activityLabel';
import { doerPartsOf, levelRecordOf, verdictPartsOf } from '@/change-requests/lib/delivery';
import { type GateDisplayBudget, gateBudgetForRecord } from '@/change-requests/lib/gateBudget';
import { cycleOf } from '@/change-requests/lib/gateValidators';
import {
  type PanelMemberSelection,
  panelMemberKey,
  panelMemberSelection,
  panelRunFor,
  ranAsAgentId,
  runVerdictOf,
  stepRecords,
} from '@/change-requests/lib/panel';
import { questionsAsked } from '@/change-requests/lib/provisionalVerdict';
import { type RevisedParts, revisedPartsOf } from '@/change-requests/lib/reviseStamps';
import { recordsAtCycle, runTreeReader } from '@/change-requests/lib/runTree';
import type {
  ActivityRecordRow,
  CrSnapshot,
  GateOverride,
  WorkflowStepRow,
} from '@/change-requests/lib/snapshotTypes';
import { deriveStepState, type StepState } from '@/change-requests/lib/stepState';
import { formatDuration } from '@/shared/lib/formatDuration';
import {
  DEFAULT_STATUS_CHIP,
  gateVerdictChip,
  reviewVerdictChip,
  reviewVerdictLabel,
} from '@/shared/lib/status';

import {
  gateReviewerNodeId,
  panelConsolidatorNodeId,
  panelMemberNodeId,
  phaseStepNodeId,
} from '../WorkflowGraph/stepMeta';
import { deriveGateSummary, type GateValidatorVerdict } from './deriveGateSummary';
import { producersAttestedBy, reviewerOf } from './obligationLedgerModel';
import { ledgerObligationsOf, obligationTextOf, obligationTitlesOf } from './obligationTitles';
import {
  CORRECTED_BY_REVIEWER,
  correctedByReviewer,
  correctedVerdictWords,
} from './review/reviewFlowModel';
import { asRecord, contractPayload } from './stepPanelKit';
import { type SubmitCount, submitCountOf } from './validationTimelineModel';

type GateCycleStep = Extract<WorkflowStepRow, { kind: 'gate_cycle' }>;

export const ANSWER_ACTIVITY_TYPE = 'answer_review_questions';

// ── The gates that ran ──────────────────────────────────────────────────────

/** One gate that has run at least one cycle-stamped record. */
export interface GateRef {
  // The gate's node id — `step.id` for a change-request gate, `phaseStepNodeId` in a phase. The
  // view's key for the gate, and the node `onSelect` highlights.
  readonly key: string;
  readonly label: string;
  readonly step: GateCycleStep;
  readonly phaseId: string | null;
  // The highest cycle any of its records names: cycles 1…cycles ran.
  readonly cycles: number;
}

interface Scope {
  readonly steps: readonly WorkflowStepRow[];
  // Members in — `panelRunFor` reads them.
  readonly records: readonly ActivityRecordRow[];
  // `stepRecords(records)` — every per-step pick reads these.
  readonly stepRecs: readonly ActivityRecordRow[];
  readonly correction: CrSnapshot['projection']['state']['designCorrection'];
  // A gate's step records at one gate cycle: its stored round in the current run (`runTree.ts`),
  // else every step record told that cycle.
  gateRound(gate: GateRef, cycle: number): readonly ActivityRecordRow[];
}

// The current run's records of the change request or one phase (`runTree.ts`), as before when
// the snapshot carries no run tree.
function scopeOf(snapshot: CrSnapshot, phaseId: string | null): Scope | null {
  const tree = runTreeReader(snapshot);
  const phase = phaseId === null ? undefined : snapshot.phases.find((p) => p.phase.id === phaseId);
  if (phaseId !== null && phase === undefined) return null;
  const records = tree.currentRunRecords(phaseId);
  const stepRecs = stepRecords(records);
  return {
    steps:
      phaseId === null ? snapshot.workflowDefinition.steps : snapshot.phaseWorkflowDefinition.steps,
    records,
    stepRecs,
    correction: phaseId === null ? snapshot.projection.state.designCorrection : undefined,
    gateRound: (gate, cycle) =>
      tree.placed
        ? stepRecords(recordsAtCycle(tree.step(gate.step, gate.phaseId), cycle))
        : stepRecs.filter((r) => cycleOf(r) === cycle),
  };
}

function gateSteps(steps: readonly WorkflowStepRow[]): GateCycleStep[] {
  return steps.filter((s): s is GateCycleStep => s.kind === 'gate_cycle');
}

function gateName(snapshot: CrSnapshot, step: GateCycleStep): string {
  const authored = step.config.label;
  if (authored !== undefined && authored !== '') return authored;
  return `${activityLabel(activityLabels(snapshot), step.config.producerActivityType)} gate`;
}

function gateRefsIn(
  snapshot: CrSnapshot,
  phaseId: string | null,
  prefix: string,
): readonly GateRef[] {
  const scope = scopeOf(snapshot, phaseId);
  if (scope === null) return [];
  return gateSteps(scope.steps).flatMap((step) => {
    const cycles = gateState(snapshot.projection.state, stepKey(step, phaseId))?.cycle ?? 0;
    if (cycles < 1) return [];
    return [
      {
        key: phaseId === null ? step.id : phaseStepNodeId(phaseId, step.id),
        label: `${prefix}${gateName(snapshot, step)}`,
        step,
        phaseId,
        cycles,
      },
    ];
  });
}

/**
 * Every gate with a cycle-stamped record, in run order: the change request's gates in the order
 * its workflow lists them (design, then plan), then each phase's, phase by phase. Empty before
 * any gate ran — the tab is not shown then.
 */
export function gatesWithCycles(snapshot: CrSnapshot): GateRef[] {
  const phases = projectedPhases(snapshot).toSorted(
    (a, b) => a.phase.phaseNumber - b.phase.phaseNumber,
  );
  return [
    ...gateRefsIn(snapshot, null, ''),
    ...phases.flatMap((p) =>
      gateRefsIn(snapshot, p.phase.id, `Phase ${String(p.phase.phaseNumber)} · `),
    ),
  ];
}

/** The gate a step belongs to — as its producer or one of its validators — among `gates`. */
export function gateOfStep(
  gates: readonly GateRef[],
  activityType: string | null,
  phaseId: string | null,
): GateRef | null {
  if (activityType === null) return null;
  return (
    gates.find(
      (g) =>
        g.phaseId === phaseId &&
        (g.step.config.producerActivityType === activityType ||
          g.step.config.validatorActivityTypes.includes(activityType)),
    ) ?? null
  );
}

/** What the view is asked to show: one gate, one cycle. */
export interface GateCyclePick {
  readonly gateKey: string;
  readonly cycle: number;
}

/**
 * The pick the view shows: the one asked for while that gate and cycle exist, else the cycle's
 * latest; with no pick (or a stale gate) the gate that ran last, at its latest cycle.
 */
export function resolvePick(
  gates: readonly GateRef[],
  pick: GateCyclePick | null,
): { readonly gate: GateRef; readonly cycle: number } | null {
  const gate = gates.find((g) => g.key === pick?.gateKey) ?? gates.at(-1);
  if (gate === undefined) return null;
  const cycle =
    pick !== null && pick.gateKey === gate.key && pick.cycle >= 1 && pick.cycle <= gate.cycles
      ? pick.cycle
      : gate.cycles;
  return { gate, cycle };
}

// ── What one record says ───────────────────────────────────────────────────

/** A verdict as a stage shows it: the word, its chip, and whether it holds the gate. */
export interface VerdictView {
  readonly label: string;
  readonly chip: string;
  readonly severity: GateValidatorVerdict['severity'];
}

function verdictFromSummary(entry: GateValidatorVerdict): VerdictView {
  return { label: entry.verdictLabel, chip: gateVerdictChip(entry.tone), severity: entry.severity };
}

// A run's own word, for a record the summary does not speak for: a panel member, or a verdict
// its re-run replaced — that one was provisional, and the stage says so.
function verdictOfRun(record: ActivityRecordRow, provisional: boolean): VerdictView {
  const verdict = runVerdictOf(record);
  if (verdict === null) {
    const label = correctedVerdictWords(record) ?? deriveStepState(record, false).label;
    return { label, chip: DEFAULT_STATUS_CHIP, severity: 'neutral' };
  }
  if (provisional) {
    return {
      label: `${reviewVerdictLabel(verdict)} (provisional)`,
      chip: gateVerdictChip('text-warning'),
      severity: 'neutral',
    };
  }
  return {
    label: reviewVerdictLabel(verdict),
    chip: reviewVerdictChip(verdict),
    severity: 'neutral',
  };
}

function parametersOf(record: ActivityRecordRow): ReadonlyMap<string, unknown> {
  return new Map(Object.entries(asRecord(record.inputData?.['parameters']) ?? {}));
}

function supersedes(record: ActivityRecordRow): string | null {
  const id = parametersOf(record).get(SUPERSEDES_RECORD_PARAMETER);
  return typeof id === 'string' && id !== '' ? id : null;
}

// ── A panel, as one line ───────────────────────────────────────────────────

export interface PanelMemberLine {
  readonly key: string;
  readonly record: ActivityRecordRow;
  readonly nodeId: string;
  readonly selection: PanelMemberSelection;
  readonly verdict: VerdictView;
  // The member's own refused submits, in order.
  readonly refusals: readonly RefusedSubmit[];
  readonly submits: SubmitCount;
}

export interface PanelLine {
  readonly members: readonly PanelMemberLine[];
  // The consolidator's run, and the node its row has; null while the members run.
  readonly consolidator: {
    readonly record: ActivityRecordRow;
    readonly nodeId: string;
    readonly verdict: VerdictView;
  } | null;
  // The members' disputes of the producer's obligations the consolidator confirmed (7.1).
  readonly overruledDisputes: number;
}

function panelLineOf(
  record: ActivityRecordRow,
  scope: Scope,
  ownerNodeId: string,
  verdict: VerdictView,
): PanelLine | null {
  const run = panelRunFor(
    record,
    scope.records.filter((r) => r.activityType === record.activityType),
  );
  if (run === null || run.members.length === 0) return null;
  return {
    members: run.members.map((m) => ({
      key: panelMemberKey(m) ?? 'member',
      record: m,
      nodeId: panelMemberNodeId(ownerNodeId, m.id),
      selection: panelMemberSelection(m),
      verdict: verdictOfRun(m, false),
      ...runSubmitsOf(m),
    })),
    consolidator:
      run.consolidator === null
        ? null
        : {
            record: run.consolidator,
            nodeId: panelConsolidatorNodeId(ownerNodeId),
            verdict,
          },
    overruledDisputes: run.overruledDisputes.length,
  };
}

// ── The doer's run and its in-session checks ───────────────────────────────

/** One refused submit, in the order the gate refused them. */
export interface RefusedSubmit {
  // 1-based: "submit 1 refused".
  readonly n: number;
  readonly kind: 'schema' | 'gate';
  // The rule codes the refusal named, else its field codes.
  readonly codes: readonly string[];
  readonly issues: readonly { readonly path: string; readonly code: string }[];
  // The refusal's text as the model was shown it — kept for the last refusal only.
  readonly text: string | null;
}

/** One ready-for-review turn the run was sent (Phase 4). */
export interface ReadyCheckLine {
  readonly issuedAt: string;
  readonly asked: number;
  readonly must: number;
  // The items the doer's answer says it fixed (`readyCheck[].outcome === 'changed'` on the
  // delivered payload) — the latest turn's answer only; null on an earlier turn.
  readonly changed: number | null;
}

export type JudgeResolution = 'fixed' | 'answered' | 'dropped' | 'open';

/** One of the judge's results in a round. */
export interface JudgeCallView {
  readonly obligationId: string;
  readonly level: string;
  // The obligation's title and the rest of its rule (Markdown), from the doer's ledger — a
  // record stored before obligations carried a title is split from its text; both null when the
  // ledger does not carry the obligation.
  readonly title: string | null;
  readonly body: string | null;
  readonly result: string;
  readonly call: string | null;
  readonly sentence: string | null;
  readonly quote: string | null;
  readonly reason: string | null;
  readonly model: string | null;
  // The doer's reply to this round's call on it.
  readonly reply: string | null;
  // What became of a contradicts / unsupported call (or one a bound dropped); null for others.
  readonly resolution: JudgeResolution | null;
  // A revise carried the call from its base (obligation-list-review-and-scoped-revision 3.3):
  // the record whose run made it; null for this run's own.
  readonly carriedFrom: string | null;
}

export interface JudgeRoundView {
  readonly round: number;
  readonly calls: number;
  readonly results: readonly JudgeCallView[];
}

// The judge's calls a revise carried from one base record (3.3) — never a round of this run.
export interface JudgeCarriedView {
  readonly from: string;
  readonly results: readonly JudgeCallView[];
}

export type StageOutcome = 'passed' | 'blocking' | 'failed' | 'open' | 'running' | 'none';

export interface DoerStage {
  readonly outcome: StageOutcome;
  readonly record: ActivityRecordRow | null;
  readonly nodeId: string;
  readonly activityType: string;
  readonly title: string;
  readonly agent: string | null;
  readonly model: string | null;
  readonly duration: string | null;
  readonly state: StepState | null;
  readonly refusals: readonly RefusedSubmit[];
  readonly readyChecks: readonly ReadyCheckLine[];
  readonly judgeRounds: readonly JudgeRoundView[];
  // The calls a revise started from, by the record they came from; `[]` for any other run.
  readonly judgeCarried: readonly JudgeCarriedView[];
  // What a revise changed — each part, the failed entries it fixes, any part outside the failed
  // list (obligation-list-review-and-scoped-revision 3.4); null for any other run.
  readonly revised: RevisedParts | null;
  // The accepted submit's number — the run's last attempt (`submitAttempts`) — or null when no
  // submit was accepted or its number is not known (`submits.accepted`; `accepted` says which).
  readonly acceptedSubmit: number | null;
  readonly accepted: boolean;
  readonly submits: SubmitCount;
  readonly panel: PanelLine | null;
  // The gate's producer is also its reviewer (the final review): no separate doer run.
  readonly producerReviews: boolean;
}

// Each entry of a stored list that reads; the rest are left out.
function parsedEach<T>(schema: z.ZodType<T>, raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry: unknown) => {
    const parsed = schema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

// The validation record (5.6, the `run` part's `validationRecord`), through the one stored schema
// (`readValidationRecord`, which the api writes it by): a record from before it reads as no
// in-session checks, an entry that does not parse is left out — never an error.
function validationRecordOf(record: ActivityRecordRow): ValidationRecordRead | null {
  return readValidationRecord(levelRecordOf(record)?.run.validationRecord);
}

function refusalsOf(record: ActivityRecordRow): RefusedSubmit[] {
  const raw = record.submitRejections ?? [];
  return raw.map((refusal, i) => ({
    n: i + 1,
    kind: refusal.kind,
    codes:
      refusal.codes !== undefined && refusal.codes.length > 0
        ? refusal.codes
        : [...new Set(refusal.issues.map((issue) => issue.code))],
    issues: refusal.issues,
    text: i === raw.length - 1 ? (record.lastRejection ?? null) : null,
  }));
}

const PROBLEM_RESULTS = new Set(['contradicts', 'unsupported']);

function isProblem(entry: JudgedEntryRead): boolean {
  return (
    PROBLEM_RESULTS.has(entry.result) || (entry.result === 'dropped' && entry.call !== undefined)
  );
}

function resolutionOf(
  entry: JudgedEntryRead,
  record: ValidationRecordRead,
  reply: string | null,
): JudgeResolution | null {
  if (!isProblem(entry)) return null;
  if (entry.result === 'dropped') return 'dropped';
  const later = record.judge.results.some(
    (other) =>
      other.obligationId === entry.obligationId &&
      other.round > entry.round &&
      other.result === 'supports',
  );
  if (later) return 'fixed';
  return reply === null ? 'open' : 'answered';
}

// Each obligation of the record's ledger by id: its title (stamped, else split from its text)
// and its body.
function obligationTexts(record: ActivityRecordRow): ReadonlyMap<string, ObligationText> {
  return new Map(ledgerObligationsOf(record).map((o) => [o.id, obligationTextOf(o)]));
}

function judgeCallOf(
  entry: JudgedEntryRead,
  validation: ValidationRecordRead,
  texts: ReadonlyMap<string, ObligationText>,
): JudgeCallView {
  const reply =
    validation.judge.replies.find(
      (r) => r.obligationId === entry.obligationId && r.round === entry.round,
    )?.reply ?? null;
  return {
    obligationId: entry.obligationId,
    level: entry.level,
    title: texts.get(entry.obligationId)?.title ?? null,
    body: texts.get(entry.obligationId)?.body ?? null,
    result: entry.result,
    call: entry.call ?? null,
    sentence: entry.sentence ?? null,
    quote: entry.quote ?? null,
    reason: entry.reason ?? null,
    model: entry.model ?? null,
    reply,
    resolution: resolutionOf(entry, validation, reply),
    carriedFrom: entry.carriedFrom ?? null,
  };
}

// This run's rounds, each with its own calls — never a call a revise carried.
function judgeRoundsOf(record: ActivityRecordRow): JudgeRoundView[] {
  const validation = validationRecordOf(record);
  if (validation === null) return [];
  const texts = obligationTexts(record);
  return validation.judge.rounds.map(({ round, calls }) => ({
    round,
    calls,
    results: validation.judge.results
      .filter((entry) => entry.round === round && entry.carriedFrom === undefined)
      .map((entry) => judgeCallOf(entry, validation, texts)),
  }));
}

// The calls a revise carried from its base (3.3), by the record they came from.
function judgeCarriedOf(record: ActivityRecordRow): JudgeCarriedView[] {
  const validation = validationRecordOf(record);
  if (validation === null) return [];
  const texts = obligationTexts(record);
  const bySource = new Map<string, JudgeCallView[]>();
  for (const entry of validation.judge.results) {
    if (entry.carriedFrom === undefined) continue;
    bySource.set(entry.carriedFrom, [
      ...(bySource.get(entry.carriedFrom) ?? []),
      judgeCallOf(entry, validation, texts),
    ]);
  }
  return [...bySource].map(([from, results]) => ({ from, results }));
}

function readyChecksOf(record: ActivityRecordRow): ReadyCheckLine[] {
  const turns = validationRecordOf(record)?.readyCheck ?? [];
  const answers = parsedEach(readyCheckItemSchema, contractPayload(record)?.['readyCheck']);
  return turns.map((turn, i) => ({
    // A turn kept with no time reads with '' (`readValidationRecord`): named by its place instead.
    issuedAt: turn.issuedAt === '' ? `turn-${String(i + 1)}` : turn.issuedAt,
    asked: turn.questions.length,
    must: turn.questions.filter((q) => q.level === 'must').length,
    changed: i === turns.length - 1 ? answers.filter((a) => a.outcome === 'changed').length : null,
  }));
}

/** A run's refused submits and the count of all its submits. */
export interface RunSubmits {
  readonly refusals: readonly RefusedSubmit[];
  readonly submits: SubmitCount;
}

// The run went through an in-session check that may have led to a resubmit: a ready-for-review
// turn (issued, or only answered on a record from before the validation record), a judge round.
function wentThroughChecks(record: ActivityRecordRow): boolean {
  const validation = validationRecordOf(record);
  if (
    validation !== null &&
    (validation.readyCheck.length > 0 || validation.judge.rounds.length > 0)
  ) {
    return true;
  }
  return parsedEach(readyCheckItemSchema, contractPayload(record)?.['readyCheck']).length > 0;
}

function runSubmitsOf(record: ActivityRecordRow): RunSubmits {
  const refusals = refusalsOf(record);
  return {
    refusals,
    submits: submitCountOf(record, {
      refused: refusals.length,
      accepted: deriveStepState(record, false).kind === 'done',
      checked: wentThroughChecks(record),
    }),
  };
}

function modelOf(record: ActivityRecordRow): string | null {
  const fromSession = record.session?.model;
  if (typeof fromSession === 'string' && fromSession !== '') return fromSession;
  const fromExecution = asRecord(record.inputData?.['execution'])?.['model'];
  return typeof fromExecution === 'string' && fromExecution !== '' ? fromExecution : null;
}

/** An agent row's name, as the page's agents list has it. */
export interface AgentName {
  readonly id: string;
  readonly name: string;
}

function agentOf(
  snapshot: CrSnapshot,
  record: ActivityRecordRow,
  agents: readonly AgentName[],
): string | null {
  const id = ranAsAgentId(record);
  if (id === null) return null;
  return (
    agents.find((a) => a.id === id)?.name ??
    snapshot.resolvedAgents.find((a) => a.agentId === id)?.agentName ??
    null
  );
}

function doerOutcome(state: StepState | null): StageOutcome {
  switch (state?.kind) {
    case 'done': {
      return 'passed';
    }
    case 'delivered-invalid':
    case 'blocked': {
      return 'blocking';
    }
    case 'failed':
    case 'ended': {
      return 'failed';
    }
    case 'running':
    case 'waiting':
    case 'queued': {
      return 'running';
    }
    default: {
      return 'none';
    }
  }
}

function correctionDoerFor(
  gate: GateRef,
  scope: Scope,
  cycle: number,
): ActivityRecordRow | null | undefined {
  const validators = new Set(gate.step.config.validatorActivityTypes);
  const reviewerIds = new Set(
    scope
      .gateRound(gate, cycle)
      .filter((record) => validators.has(record.activityType))
      .map((record) => record.id),
  );
  const targets = Object.entries(scope.correction?.progress ?? {}).filter(
    ([, target]) =>
      target.reviewGateKey === stepKey(gate.step, gate.phaseId) &&
      target.reviewRefs?.some((ref) => reviewerIds.has(ref.id)),
  );
  if (targets.length === 0) return undefined;
  const target = targets[0];
  if (targets.length !== 1 || target === undefined) return null;
  const [openingKey, progress] = target;
  if (
    progress.stage !== 'resolved' ||
    progress.minimumReviewCycle > cycle ||
    progress.deliveryRef?.kind !== 'activity_record' ||
    !progress.reviewRefs?.every((ref) => ref.kind === 'activity_record' && reviewerIds.has(ref.id))
  )
    return null;
  const record = scope.stepRecs.find((entry) => entry.id === progress.deliveryRef?.id);
  // The correction's base, through the one delivery-reference schema the api refuses it by.
  const correction = correctionExecutionSchema.safeParse(record?.inputData?.['designCorrection']);
  const base = correction.success ? correction.data.base : null;
  return record?.activityType === gate.step.config.producerActivityType &&
    base?.stepKey === openingKey &&
    base.activityType === record.activityType
    ? record
    : null;
}

// The producer's record for a cycle: the one stamped with it; for cycle 1, the producer's own
// step — unstamped, before the gate loop — the last one before the cycle's last validator record.
function doerRecordFor(gate: GateRef, scope: Scope, cycle: number): ActivityRecordRow | null {
  const correction = correctionDoerFor(gate, scope, cycle);
  if (correction !== undefined) return correction;
  const producer = gate.step.config.producerActivityType;
  const stamped = scope
    .gateRound(gate, cycle)
    .findLast((r) => r.activityType === producer && r.inputData?.['designCorrection'] == null);
  if (stamped !== undefined || cycle !== 1) return stamped ?? null;
  const validators = new Set(gate.step.config.validatorActivityTypes);
  const lastOfRound = scope.gateRound(gate, 1).findLast((r) => validators.has(r.activityType));
  const lastValidator =
    lastOfRound === undefined ? -1 : scope.stepRecs.findLastIndex((r) => r.id === lastOfRound.id);
  const before = lastValidator === -1 ? scope.stepRecs : scope.stepRecs.slice(0, lastValidator);
  return (
    before.findLast(
      (r) =>
        r.activityType === producer &&
        r.inputData?.['designCorrection'] == null &&
        cycleOf(r) === null,
    ) ?? null
  );
}

// The node the doer's link opens: the step whose run it is, by its `stepKey`
// (`[phase-<n>--]<stepId>--<type>/cycle-<n>`) — cycle 1's run is the producer's own step, before
// the gate, and a card opened on the gate's node finds none of the producer's there; a revise's
// run is the gate's. The gate's node when the key names no step.
function doerNodeIdOf(gate: GateRef, record: ActivityRecordRow | null): string {
  const key = record?.inputData?.['stepKey'];
  if (record === null || typeof key !== 'string') return gate.key;
  const own = key.replace(/\/cycle-\d+$/u, '').replace(/^phase-\d+--/u, '');
  const suffix = `--${record.activityType}`;
  const stepId = own.endsWith(suffix) ? own.slice(0, -suffix.length) : own;
  if (stepId === '' || stepId === gate.step.id) return gate.key;
  return gate.phaseId === null ? stepId : phaseStepNodeId(gate.phaseId, stepId);
}

function doerStageOf(
  snapshot: CrSnapshot,
  gate: GateRef,
  scope: Scope,
  cycle: number,
  agents: readonly AgentName[],
): DoerStage {
  const producer = gate.step.config.producerActivityType;
  const producerReviews = gate.step.config.validatorActivityTypes.includes(producer);
  const record = producerReviews ? null : doerRecordFor(gate, scope, cycle);
  const state = record === null ? null : deriveStepState(record, false);
  const refusals = record === null ? [] : refusalsOf(record);
  const accepted = record !== null && state?.kind === 'done';
  const submits = submitCountOf(record, {
    refused: refusals.length,
    accepted,
    checked: record !== null && wentThroughChecks(record),
  });
  return {
    outcome: doerOutcome(state),
    record,
    nodeId: doerNodeIdOf(gate, record),
    activityType: producer,
    title: activityLabel(activityLabels(snapshot), producer),
    agent: record === null ? null : agentOf(snapshot, record, agents),
    model: record === null ? null : modelOf(record),
    duration: record === null ? null : formatDuration(record.startedAt, record.completedAt, null),
    state,
    refusals,
    readyChecks: record === null ? [] : readyChecksOf(record),
    judgeRounds: record === null ? [] : judgeRoundsOf(record),
    judgeCarried: record === null ? [] : judgeCarriedOf(record),
    revised: revisedPartsOf(record),
    acceptedSubmit: submits.accepted,
    accepted,
    submits,
    panel:
      record === null ? null : panelLineOf(record, scope, gate.key, verdictOfRun(record, false)),
    producerReviews,
  };
}

// ── The reviewers ──────────────────────────────────────────────────────────

export interface ReviewerEntry {
  readonly activityType: string;
  readonly label: string;
  readonly nodeId: string;
  readonly record: ActivityRecordRow | null;
  readonly verdict: VerdictView;
  // A verdict that asked the doer questions and has no re-run yet: it does not stand.
  readonly provisional: boolean;
  readonly panel: PanelLine | null;
  // The reviewer's own refused submits (a panel's: its consolidator's; each member's are on its
  // `panel` line), and its count of submits.
  readonly refusals: readonly RefusedSubmit[];
  readonly submits: SubmitCount;
}

export interface ReviewersStage {
  readonly outcome: StageOutcome;
  readonly entries: readonly ReviewerEntry[];
}

function reviewersOutcome(entries: readonly ReviewerEntry[]): StageOutcome {
  if (entries.length === 0) return 'none';
  const running = entries.some((e) => {
    const kind = e.record === null ? null : deriveStepState(e.record, false).kind;
    return kind === 'running' || kind === 'waiting';
  });
  if (running) return 'running';
  if (entries.some((e) => e.verdict.severity === 'blocking')) return 'blocking';
  if (entries.every((e) => e.verdict.severity === 'pass')) return 'passed';
  return 'open';
}

// The node a reviewer's panel rows hang off — the gate's reviewer row when it lists several
// (`panelGroupsFor`), else the gate's own.
function reviewerOwnerNode(gateKey: string, activityType: string, expected: number): string {
  return expected >= 2 ? gateReviewerNodeId(gateKey, activityType) : gateKey;
}

interface RoundRecords {
  // Per validator: the verdict it first gave this cycle, and its re-run with the answers.
  readonly first: ReadonlyMap<string, ActivityRecordRow>;
  readonly rerun: ReadonlyMap<string, ActivityRecordRow>;
}

function roundRecords(gate: GateRef, scope: Scope, cycle: number): RoundRecords {
  const validators = new Set(gate.step.config.validatorActivityTypes);
  const round = scope.gateRound(gate, cycle).filter((r) => validators.has(r.activityType));
  const first = new Map<string, ActivityRecordRow>();
  const rerun = new Map<string, ActivityRecordRow>();
  for (const record of round) {
    if (supersedes(record) === null) first.set(record.activityType, record);
    else rerun.set(record.activityType, record);
  }
  return { first, rerun };
}

// The record a cycle's summary is anchored on: any of its validators', else the doer's from
// cycle 2 on (`deriveGateSummary` speaks for no producer's first run).
function summaryAnchor(
  gate: GateRef,
  scope: Scope,
  cycle: number,
  doer: ActivityRecordRow | null,
): ActivityRecordRow | null {
  const validators = new Set(gate.step.config.validatorActivityTypes);
  const validator = scope.gateRound(gate, cycle).find((r) => validators.has(r.activityType));
  if (validator !== undefined) return validator;
  return cycle >= 2 ? doer : null;
}

function reviewerEntry(
  verdict: GateValidatorVerdict,
  record: ActivityRecordRow | null,
  view: VerdictView,
  where: { readonly scope: Scope; readonly ownerNodeId: string; readonly provisional: boolean },
): ReviewerEntry {
  return {
    activityType: verdict.activityType,
    label: verdict.label,
    nodeId: verdict.nodeId,
    record,
    verdict: view,
    provisional: where.provisional,
    panel: record === null ? null : panelLineOf(record, where.scope, where.ownerNodeId, view),
    ...(record === null
      ? {
          refusals: [],
          submits: submitCountOf(null, { refused: 0, accepted: false, checked: false }),
        }
      : runSubmitsOf(record)),
  };
}

function reviewerStages(
  summary: readonly GateValidatorVerdict[],
  round: RoundRecords,
  scope: Scope,
  gateKey: string,
): { readonly validators: ReviewersStage; readonly reruns: ReviewersStage } {
  const validators: ReviewerEntry[] = [];
  const reruns: ReviewerEntry[] = [];
  for (const verdict of summary) {
    const owner = reviewerOwnerNode(gateKey, verdict.activityType, summary.length);
    const first = round.first.get(verdict.activityType) ?? null;
    const rerun = round.rerun.get(verdict.activityType) ?? null;
    // The summary speaks for the verdict that stands — the re-run's, when there is one.
    const standing = verdictFromSummary(verdict);
    const firstView = rerun === null || first === null ? standing : verdictOfRun(first, true);
    const provisional = rerun === null && first !== null && questionsAsked(first) > 0;
    validators.push(
      reviewerEntry(verdict, first, firstView, { scope, ownerNodeId: owner, provisional }),
    );
    if (rerun !== null) {
      reruns.push(
        reviewerEntry(verdict, rerun, standing, { scope, ownerNodeId: owner, provisional: false }),
      );
    }
  }
  return {
    validators: { outcome: reviewersOutcome(validators), entries: validators },
    reruns: { outcome: reviewersOutcome(reruns), entries: reruns },
  };
}

// ── The answer round ───────────────────────────────────────────────────────

export interface AnswerStage {
  readonly outcome: StageOutcome;
  readonly record: ActivityRecordRow | null;
  readonly nodeId: string;
  readonly questions: number;
  readonly answered: number;
  // Who asked, by label, in the order the gate numbered their questions.
  readonly askers: readonly string[];
}

function answerStageOf(
  snapshot: CrSnapshot,
  gate: GateRef,
  scope: Scope,
  cycle: number,
): AnswerStage {
  const producer = gate.step.config.producerActivityType;
  const record =
    scope
      .gateRound(gate, cycle)
      .findLast(
        (r) =>
          r.activityType === ANSWER_ACTIVITY_TYPE &&
          parametersOf(r).get(DOER_ACTIVITY_TYPE_PARAMETER) === producer,
      ) ?? null;
  if (record === null) {
    return { outcome: 'none', record, nodeId: gate.key, questions: 0, answered: 0, askers: [] };
  }
  const raw = parametersOf(record).get(REVIEW_QUESTIONS_PARAMETER);
  const questions = (Array.isArray(raw) ? raw : []).flatMap((q: unknown) => {
    const parsed = roundQuestionSchema.safeParse(q);
    return parsed.success ? [parsed.data] : [];
  });
  const answers = submitReviewAnswersSchema.safeParse(contractPayload(record));
  const answered = answers.success ? answers.data.answers.length : 0;
  const labels = activityLabels(snapshot);
  const state = deriveStepState(record, false);
  let outcome: StageOutcome = answered >= questions.length ? 'passed' : 'open';
  if (state.kind === 'running' || state.kind === 'waiting') outcome = 'running';
  else if (state.kind === 'failed' || state.kind === 'ended') outcome = 'failed';
  return {
    outcome,
    record,
    nodeId: gate.key,
    questions: questions.length,
    answered,
    askers: [...new Set(questions.map((q) => activityLabel(labels, q.reviewer)))],
  };
}

// ── The decision ───────────────────────────────────────────────────────────

export type CycleDecision =
  | 'approved'
  | 'revise'
  | 'corrected'
  | 'exhausted'
  | 'overridden'
  | 'in_progress';

export interface DecisionStage {
  readonly outcome: StageOutcome;
  readonly decision: CycleDecision;
  // The cycle a revise, or the reviewer's own fix, sent the work to; null otherwise.
  readonly nextCycle: number | null;
  readonly disputes: number;
  readonly disputedObligations: number;
  readonly override: GateOverride | null;
  // The gate ran out of cycles and its policy let the work through (`gateExhaustions`).
  readonly passedOnExhaustion: boolean;
}

interface Attested {
  readonly disputes: number;
  readonly disputedObligations: number;
  readonly reasonlessConfirms: number;
}

// The standing reviewers' words on the producer's list: each validator's re-run when it has one,
// else its first verdict. A member's word is its consolidator's to carry.
function attestedBy(standing: readonly ActivityRecordRow[], producer: string): Attested {
  const disputed = new Set<string>();
  let disputes = 0;
  let reasonlessConfirms = 0;
  for (const record of standing) {
    // A phase's producer is attested under `<producer>@phase-<n>` (design-review-convergence 7.6).
    const keys = producersAttestedBy(record).filter(
      (key) => key === producer || key.startsWith(`${producer}@`),
    );
    const rows = keys.flatMap((key) => reviewerOf(record, key, '').attestations);
    for (const row of rows) {
      if (row.assessment === 'disputed') {
        disputes += 1;
        disputed.add(row.obligationId ?? row.documentId);
      } else if ((row.reason ?? '').trim() === '') {
        reasonlessConfirms += 1;
      }
    }
  }
  return { disputes, disputedObligations: disputed.size, reasonlessConfirms };
}

function approvedBy(gate: GateRef, summary: readonly GateValidatorVerdict[]): boolean {
  const pass = summary.filter((v) => v.severity === 'pass').length;
  const blocking = summary.filter((v) => v.severity === 'blocking').length;
  if (gate.step.config.approvalPolicy === 'majority') return pass > blocking;
  return blocking === 0 && pass > 0;
}

interface DecisionInput {
  readonly gate: GateRef;
  readonly cycle: number;
  readonly canonicalOutcome: 'open' | 'passed' | 'overridden' | 'exhausted' | null;
  readonly canonicalRevise: boolean;
  readonly summary: readonly GateValidatorVerdict[];
  readonly override: GateOverride | null;
  readonly settled: boolean;
  readonly attested: Attested;
  readonly passedOnExhaustion: boolean;
  readonly corrected: boolean;
}

function decisionOf(input: DecisionInput): CycleDecision {
  const { gate, summary } = input;
  const again = input.corrected ? 'corrected' : 'revise';
  // A later correction can reopen a passed gate. Its newer cycle does not change the
  // selected historical cycle's verdict; only the exact current cycle has canonical outcome.
  if (input.canonicalOutcome === 'passed') return 'approved';
  if (input.canonicalOutcome === 'overridden') return 'overridden';
  if (input.canonicalOutcome === 'exhausted') return 'exhausted';
  if (input.canonicalOutcome === 'open') return input.canonicalRevise ? again : 'in_progress';
  if (!input.settled || summary.length === 0) return 'in_progress';
  if (!input.corrected && approvedBy(gate, summary)) return 'approved';
  if (input.override !== null) return 'overridden';
  return input.passedOnExhaustion ? 'exhausted' : again;
}

const DECISION_OUTCOME = new Map<CycleDecision, StageOutcome>([
  ['approved', 'passed'],
  ['revise', 'blocking'],
  ['corrected', 'open'],
  ['exhausted', 'failed'],
  ['overridden', 'open'],
  ['in_progress', 'running'],
]);

function decisionStageOf(input: DecisionInput): DecisionStage {
  const decision = decisionOf(input);
  return {
    outcome: DECISION_OUTCOME.get(decision) ?? 'none',
    decision,
    nextCycle: decision === 'revise' || decision === 'corrected' ? input.cycle + 1 : null,
    disputes: input.attested.disputes,
    disputedObligations: input.attested.disputedObligations,
    override: decision === 'overridden' ? input.override : null,
    passedOnExhaustion: decision === 'exhausted' && input.passedOnExhaustion,
  };
}

// ── The round's failed list ────────────────────────────────────────────────
//
// Every rejection of a round, as the next doer is handed it (obligation-list-review-and-scoped-
// revision 2.2): each rejecting reviewer's disputes, a failed verification's output, a person's
// send-back comment by comment. The workflow builds the round's whole list and the executor
// writes it on the next doer's revise record (`inputData.failedList`); each reviewer also stamps
// its own disputes on its verdict (its `failedList` part, `[]` on approve), read through the
// delivery reader (`lib/delivery.ts`). The api's type is `FailedEntry`
// (`change-requests/core/review-protocol/failed-list.ts`), its schema the shared
// `failedEntrySchema` (`@rogo/api-schemas`); read entry by entry, so a record from before it has no
// list and a shape this side has not caught up with drops that entry rather than the page.

export interface ReviewerFailedEntry {
  readonly history?: FindingHistoryRow;
  readonly reconcile?: boolean;
  readonly origin?: Extract<FailedEntryRecord, { source: 'reviewer' }>['origin'];
  readonly files?: readonly string[];
  readonly problem?: string;
  readonly source: 'reviewer';
  // The reviewer's activity type, e.g. `design_review_l2`.
  readonly reviewer: string;
  // The attested producer key: an activity type, `<type>@phase-<n>` in a phase.
  readonly producer: string;
  readonly obligationId: string | null;
  readonly basis?: 'requirement' | 'regression';
  readonly ledgerDigest: string | null;
  readonly deliveryRecordId: string | null;
  readonly reason: string;
  readonly toHold: string | null;
  readonly anchor: string | null;
  readonly findingId: string | null;
}

export interface VerifierFailedEntry {
  readonly source: 'verifier';
  readonly reviewer: string;
  readonly recordId: string | null;
  // The failing output, as the verifier reported it.
  readonly output: string;
  // Repo-relative paths named in the failing output; may be empty.
  readonly files: readonly string[];
}

export interface PersonFailedEntry {
  readonly source: 'person';
  // The validator the person answered for.
  readonly reviewer: string;
  readonly recordId: string | null;
  readonly comment: string;
  readonly anchor: string | null;
  readonly toHold: string | null;
}

export interface PlanFailedEntry {
  readonly source: 'plan';
  readonly phaseId: string;
  readonly stepId: string;
  readonly deliveryRecordId: string;
  readonly reason: string;
  readonly files: readonly string[];
}

export type FailedEntry =
  | ReviewerFailedEntry
  | VerifierFailedEntry
  | PersonFailedEntry
  | PlanFailedEntry;

// A stored entry as the view reads it: the shared schema (`failedEntrySchema`, `@rogo/api-schemas`)
// decides what reads, the view keeps the fields it shows.
function failedEntryView(entry: FailedEntryRecord): FailedEntry {
  switch (entry.source) {
    case 'plan': {
      return {
        source: 'plan',
        phaseId: entry.phaseId,
        stepId: entry.stepId,
        deliveryRecordId: entry.deliveryRecordId,
        reason: entry.reason,
        files: entry.files,
      };
    }
    case 'reviewer': {
      return {
        source: 'reviewer',
        reviewer: entry.reviewer,
        producer: entry.producer,
        obligationId: entry.obligationId,
        ledgerDigest: entry.ledgerDigest,
        deliveryRecordId: entry.deliveryRecordId,
        reason: entry.reason,
        toHold: entry.toHold,
        anchor: entry.anchor,
        findingId: entry.findingId,
        ...(entry.origin !== undefined && { origin: entry.origin }),
        ...(entry.files !== undefined && { files: entry.files }),
        ...(entry.problem !== undefined && { problem: entry.problem }),
        ...(entry.basis !== undefined && { basis: entry.basis }),
      };
    }
    case 'verifier': {
      return {
        source: 'verifier',
        reviewer: entry.reviewer,
        recordId: entry.recordId,
        output: entry.output,
        files: entry.files,
      };
    }
    case 'person': {
      return {
        source: 'person',
        reviewer: entry.reviewer,
        recordId: entry.recordId,
        comment: entry.comment,
        anchor: entry.anchor,
        toHold: entry.toHold,
      };
    }
  }
}

function failedEntriesOf(raw: readonly unknown[]): FailedEntry[] {
  return parsedEach(failedEntrySchema, [...raw]).map((entry) => failedEntryView(entry));
}

/**
 * The failed list stored on a record's input or output (`failedList`), entry by entry: null when
 * it holds none (a record from before it); an entry that does not read is left out.
 */
export function failedListIn(
  data: Record<string, unknown> | null | undefined,
): FailedEntry[] | null {
  const raw = data?.['failedList'];
  if (!Array.isArray(raw)) return null;
  return failedEntriesOf(raw);
}

/** A reviewer's own disputes, stamped on its verdict (`failedList`): null when it stamped none. */
function withHistory(
  entries: FailedEntry[],
  snapshot?: CrSnapshot,
  recordId?: string,
): FailedEntry[] {
  const gates = snapshot?.gateCheckpoints ?? [];
  const rows = new Map(gates.flatMap((g) => g.findingHistory ?? []).map((row) => [row.id, row]));
  const gap =
    recordId !== undefined && gates.some((gate) => gate.reconciliation?.includes(recordId));
  return entries.map((entry) => {
    if (entry.source !== 'reviewer') return entry;
    if (!entry.origin) return gap ? { ...entry, reconcile: true } : entry;
    const history = rows.get(entry.origin.id);
    return history ? { ...entry, history } : { ...entry, reconcile: true };
  });
}

export function stampedFailedListOf(
  record: ActivityRecordRow,
  snapshot?: CrSnapshot,
): FailedEntry[] | null {
  const stamped = verdictPartsOf(record)?.failedList ?? null;
  return stamped === null ? null : withHistory(failedEntriesOf(stamped), snapshot, record.id);
}

// The plan-sourced entries a doer's revise was handed (its `revise` part): null when it was handed
// none — the engine stamps the part only when a plan entry is among them.
function reviseFailedListOf(record: ActivityRecordRow): FailedEntry[] | null {
  const handed = doerPartsOf(record)?.revise.failedList ?? [];
  return handed.length === 0 ? null : failedEntriesOf(handed);
}

/** The failed list of one round, and where it was read. */
export interface RoundFailedList {
  // `revise_record`: the next doer's revise record — the round's whole list. `reviewers`: no
  // revise record carries one yet, so the rejecting reviewers' own stamps — their disputes only;
  // a verification or a person's entries arrive with the revise record.
  readonly from: 'revise_record' | 'reviewers';
  readonly entries: readonly FailedEntry[];
}

// The round's list for a cycle: off the doer record of the next cycle (the revise turn it fed),
// else the standing reviewers' stamps; null when neither carries one. An explicit design
// correction carries another gate's findings, rather than a rejection of this preceding cycle.
function roundFailedList(
  snapshot: CrSnapshot,
  gate: GateRef,
  scope: Scope,
  cycle: number,
  round: RoundRecords,
): RoundFailedList | null {
  const revise = doerRecordFor(gate, scope, cycle + 1);
  const handed =
    revise === null || revise.inputData?.['designCorrection'] != null
      ? null
      : (reviseFailedListOf(revise) ?? failedListIn(revise.inputData));
  if (handed !== null) return { from: 'revise_record', entries: withHistory(handed, snapshot) };
  const stamps = [...round.first.entries()].map(([type, record]) =>
    stampedFailedListOf(round.rerun.get(type) ?? record, snapshot),
  );
  if (stamps.every((stamp) => stamp === null)) return null;
  return { from: 'reviewers', entries: stamps.flatMap((stamp) => stamp ?? []) };
}

/**
 * The failed list of the round that judged this doer record — its gate's validators at its
 * cycle — or null: the record is no gate's doer run for that cycle, or nothing stored a list.
 */
export function roundFailedListFor(
  record: ActivityRecordRow,
  snapshot: CrSnapshot,
): RoundFailedList | null {
  const scope = scopeOf(snapshot, record.phaseId);
  if (scope === null) return null;
  const gate = gatesWithCycles(snapshot).find(
    (g) =>
      g.phaseId === record.phaseId && g.step.config.producerActivityType === record.activityType,
  );
  if (gate === undefined) return null;
  const cycle = cycleOf(record, runTreeReader(snapshot)) ?? 1;
  if (doerRecordFor(gate, scope, cycle)?.id !== record.id) return null;
  return roundFailedList(snapshot, gate, scope, cycle, roundRecords(gate, scope, cycle));
}

// ── One cycle ──────────────────────────────────────────────────────────────

export interface GateCycleCounts {
  // Every refused submit of the cycle's records — the doer's, each validator's and panel
  // member's, the answer round's, each re-run's — and of those, the reviewers'.
  readonly refusedSubmits: number;
  readonly reviewerRefusedSubmits: number;
  // Obligations the judge made a call on; of those it called against, fixed in the work, or
  // answered by the doer's reply.
  readonly judged: number;
  readonly fixed: number;
  readonly answered: number;
  // Calls a revise carried from its base (3.3) — none of them this cycle's judging.
  readonly carried: number;
  readonly disputes: number;
  readonly reasonlessConfirms: number;
}

export type StageKey = 'doer' | 'validators' | 'answers' | 'reruns' | 'decision';

export interface GateCycleModel {
  readonly gate: GateRef;
  readonly cycle: number;
  readonly maxCycles: number | null;
  readonly budget: GateDisplayBudget | null;
  readonly counts: GateCycleCounts;
  readonly doer: DoerStage;
  readonly validators: ReviewersStage;
  readonly answers: AnswerStage;
  readonly reruns: ReviewersStage;
  readonly decision: DecisionStage;
  // The stage whose disputes the decision names, and how it is marked; null when nothing held
  // the gate (approved, still running).
  readonly deciding: { readonly stage: StageKey; readonly tone: 'warning' | 'destructive' } | null;
  // Every rejection of this cycle's round, as the next doer is handed it; null on records from
  // before the failed list.
  readonly failedList: RoundFailedList | null;
  // Obligation id → title over the ledgers of the producer records the cycle's failed list is
  // about (obligation-readability 3.2), so an entry reads by its rule's title beside its id. Empty
  // when nothing carries a ledger.
  readonly obligationTitles: ReadonlyMap<string, string>;
}

function judgeCounts(
  rounds: readonly JudgeRoundView[],
): Pick<GateCycleCounts, 'judged' | 'fixed' | 'answered'> {
  const judged = new Set<string>();
  const fixed = new Set<string>();
  const answered = new Set<string>();
  for (const call of rounds.flatMap((r) => r.results)) {
    if (call.call !== null || ['supports', 'contradicts', 'unsupported'].includes(call.result)) {
      judged.add(call.obligationId);
    }
    if (call.resolution === 'fixed') fixed.add(call.obligationId);
    if (call.resolution === 'answered') answered.add(call.obligationId);
  }
  for (const id of fixed) answered.delete(id);
  return { judged: judged.size, fixed: fixed.size, answered: answered.size };
}

function panelRefusals(panel: PanelLine | null): number {
  return (panel?.members ?? []).reduce((n, m) => n + m.refusals.length, 0);
}

function reviewerRefusals(stage: ReviewersStage): number {
  return stage.entries.reduce((n, e) => n + e.refusals.length + panelRefusals(e.panel), 0);
}

function refusedCounts(
  doer: DoerStage,
  answers: AnswerStage,
  validators: ReviewersStage,
  reruns: ReviewersStage,
): Pick<GateCycleCounts, 'refusedSubmits' | 'reviewerRefusedSubmits'> {
  const byDoer =
    doer.refusals.length +
    panelRefusals(doer.panel) +
    (answers.record === null ? 0 : refusalsOf(answers.record).length);
  const byReviewers = reviewerRefusals(validators) + reviewerRefusals(reruns);
  return { refusedSubmits: byDoer + byReviewers, reviewerRefusedSubmits: byReviewers };
}

function decidingOf(decision: DecisionStage, reruns: ReviewersStage): GateCycleModel['deciding'] {
  if (decision.decision !== 'revise' && decision.decision !== 'exhausted') return null;
  const stage: StageKey = reruns.entries.some((e) => e.verdict.severity === 'blocking')
    ? 'reruns'
    : 'validators';
  return { stage, tone: decision.decision === 'exhausted' ? 'destructive' : 'warning' };
}

function settledRound(
  validators: ReviewersStage,
  answers: AnswerStage,
  reruns: ReviewersStage,
): boolean {
  if ([validators, reruns].some((s) => s.outcome === 'running')) return false;
  if (answers.outcome === 'running') return false;
  // A verdict that asked the doer questions stands only once its re-run delivered.
  return !validators.entries.some((e) => e.provisional);
}

// The producer key's records, latest last: an activity type in the CR's records, or
// `<type>@phase-<n>` in that phase's.
function producerRecordsOf(snapshot: CrSnapshot, producer: string): ActivityRecordRow[] {
  const at = producer.indexOf(PHASE_KEY_SEPARATOR);
  const type = at === -1 ? producer : producer.slice(0, at);
  const phase =
    at === -1
      ? null
      : snapshot.phases.find(
          (p) => String(p.phase.phaseNumber) === producer.slice(at + PHASE_KEY_SEPARATOR.length),
        );
  // The current run's (`runTree.ts`).
  const records =
    phase === undefined ? [] : runTreeReader(snapshot).currentRunRecords(phase?.phase.id ?? null);
  return records.filter((record) => record.activityType === type);
}

const PHASE_KEY_SEPARATOR = '@phase-';

// The ledgers the cycle's failed list is about, as one obligation id → title map: each
// reviewer entry's producer records, the cycle's doer record, and the delivery each entry
// disputed — later ones win, so the exact delivery says the wording.
function failedListTitles(
  snapshot: CrSnapshot,
  doer: ActivityRecordRow | null,
  list: RoundFailedList | null,
): ReadonlyMap<string, string> {
  const reviewerEntries = (list?.entries ?? []).filter(
    (entry): entry is ReviewerFailedEntry => entry.source === 'reviewer',
  );
  const byId = new Map(
    [...snapshot.crActivityRecords, ...snapshot.phases.flatMap((p) => p.activityRecords)].map(
      (record) => [record.id, record],
    ),
  );
  const producers = [...new Set(reviewerEntries.map((entry) => entry.producer))].flatMap(
    (producer) => producerRecordsOf(snapshot, producer),
  );
  const deliveries = reviewerEntries
    .map((entry) =>
      entry.deliveryRecordId === null ? undefined : byId.get(entry.deliveryRecordId),
    )
    .filter((record): record is ActivityRecordRow => record !== undefined);
  return obligationTitlesOf([...producers, ...(doer === null ? [] : [doer]), ...deliveries]);
}

/** The model of one gate cycle, in the order it happened. */
export function deriveGateCycle(
  snapshot: CrSnapshot,
  gate: GateRef,
  cycle: number,
  agents: readonly AgentName[] = [],
): GateCycleModel | null {
  const scope = scopeOf(snapshot, gate.phaseId);
  if (scope === null) return null;
  const producer = gate.step.config.producerActivityType;
  const doer = doerStageOf(snapshot, gate, scope, cycle, agents);
  const anchor = summaryAnchor(gate, scope, cycle, doer.record);
  const summary = anchor === null ? null : deriveGateSummary(snapshot, anchor);
  const budget = gateBudgetForRecord(snapshot, gate.step, gate.phaseId, cycle, anchor);
  const maxCycles = budget?.roundAllowance ?? null;
  const canonical = gateState(snapshot.projection.state, stepKey(gate.step, gate.phaseId));
  const round = roundRecords(gate, scope, cycle);
  const { validators, reruns } = reviewerStages(summary?.validators ?? [], round, scope, gate.key);
  const answers = answerStageOf(snapshot, gate, scope, cycle);
  const standing = [...round.first.entries()].map(
    ([type, record]) => round.rerun.get(type) ?? record,
  );
  const attested = attestedBy(standing, producer);
  const failedList = roundFailedList(snapshot, gate, scope, cycle, round);
  const decision = decisionStageOf({
    gate,
    cycle,
    canonicalOutcome: canonical?.cycle === cycle ? canonical.outcome : null,
    canonicalRevise: canonical?.cycle === cycle && canonical.at === 'revise',
    summary: summary?.validators ?? [],
    override: summary?.override ?? null,
    settled: settledRound(validators, answers, reruns),
    attested,
    passedOnExhaustion: snapshot.gateExhaustions.some(
      (g) => g.passed && g.producer === producer && g.phaseId === gate.phaseId,
    ),
    corrected: standing.some((record) => correctedByReviewer(record)),
  });
  return {
    gate,
    cycle,
    maxCycles,
    budget,
    counts: {
      ...refusedCounts(doer, answers, validators, reruns),
      ...judgeCounts(doer.judgeRounds),
      carried: doer.judgeCarried.reduce((n, carried) => n + carried.results.length, 0),
      disputes: attested.disputes,
      reasonlessConfirms: attested.reasonlessConfirms,
    },
    doer,
    validators,
    answers,
    reruns,
    decision,
    deciding: decidingOf(decision, reruns),
    failedList,
    obligationTitles: failedListTitles(snapshot, doer.record, failedList),
  };
}

const DECISION_LABEL = new Map<CycleDecision, string>([
  ['approved', 'approved'],
  ['revise', 'revise'],
  ['corrected', CORRECTED_BY_REVIEWER.toLowerCase()],
  ['exhausted', 'exhausted'],
  ['overridden', 'passed by hand'],
  ['in_progress', 'in progress'],
]);

/** The decision's word, as the header Pill and the decision stage say it. */
export function decisionLabel(decision: CycleDecision): string {
  return DECISION_LABEL.get(decision) ?? decision;
}
