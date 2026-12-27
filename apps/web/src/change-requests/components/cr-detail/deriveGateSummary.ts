// A gate summary reads its projected allowance by the exact CR/phase step key.
// Historical records supply the selected cycle's validator results; they do not infer
// the current allowance. Frozen definition labels remain available before a gate runs.

import { phaseStepNodeId } from '@/change-requests/components/WorkflowGraph/stepMeta';
import { activityLabel, activityLabels } from '@/change-requests/lib/activityLabel';
import { verdictPartsOf } from '@/change-requests/lib/delivery';
import { type GateDisplayBudget, gateBudgetForRecord } from '@/change-requests/lib/gateBudget';
import {
  cycleOf,
  gateLevelFor,
  LENS_NOT_NEEDED,
  lensSkipReason,
  SKIPPED_BEHIND_CHECK,
  skippedBehindCheck,
  validatorsAtLevel,
} from '@/change-requests/lib/gateValidators';
import { stepRecords } from '@/change-requests/lib/panel';
import { questionsAsked } from '@/change-requests/lib/provisionalVerdict';
import { deriveRecordOutcomeDetail } from '@/change-requests/lib/recordOutcome';
import {
  recordsAtCycle,
  runTreeReader,
  type StepRecordsInput,
} from '@/change-requests/lib/runTree';
import type {
  ActivityRecordRow,
  CrSnapshot,
  GateOverride,
  WorkflowStepRow,
} from '@/change-requests/lib/snapshotTypes';
import { DEFAULT_STATUS_CHIP, reviewVerdictChip, reviewVerdictLabel } from '@/shared/lib/status';
import { correctedVerdictWords } from './review/reviewFlowModel';
import { contractPayload } from './stepPanelKit';

export interface GateValidatorVerdict {
  readonly activityType: string;
  readonly label: string;
  readonly verdictLabel: string;
  readonly tone: string;
  // Whether THIS validator, on its own, is why the round isn't clean — a
  // sibling reading "approved" must not carry the same visual weight as one
  // reading "revision requested" right next to it (CR-10: a reader saw the
  // pass and missed the block). Explicit per validator, not inferred in the
  // component from `tone`'s CSS string.
  readonly severity: 'pass' | 'blocking' | 'neutral';
  // The step's OWN node id — every validator in one gate cycle shares it (one
  // step, several possible activityTypes, same pattern `ticketableActivityTypes`
  // already uses for this same step). `onSelect(nodeId, activityType)` uses the
  // shared id to highlight the gate's node and the per-validator activityType
  // to choose which validator's record the detail panel shows.
  readonly nodeId: string;
}

export interface GateSummaryModel {
  readonly cycle: number;
  readonly maxCycles: number | null;
  readonly budget: GateDisplayBudget | null;
  readonly validators: readonly GateValidatorVerdict[];
  // An operator passed this round by hand (_plans/review-override.md): the
  // verdicts above stand, and this says who let the gate through, and why.
  readonly override: GateOverride | null;
}

type GateCycleStep = Extract<WorkflowStepRow, { kind: 'gate_cycle' }>;

// A CR-level gate reads the CR's own steps and records; a phase-level gate
// reads the phase workflow's steps and that one phase's records — the same
// scope join `plan-progress/derive.ts` and `deriveStepStatus.ts` use. The step
// records (`stepRecords`): one chip per validator, never one per panel member,
// and a panel with no consolidator yet reads through its stand-in. A record the run tree placed
// reads its own workflow step in the current run (`runTree.ts`): its gate's rounds and seats.
function scopeFor(
  snapshot: CrSnapshot,
  record: ActivityRecordRow,
): {
  steps: readonly WorkflowStepRow[];
  records: readonly ActivityRecordRow[];
  input: StepRecordsInput;
} | null {
  const placed = runTreeReader(snapshot).stepOfRecord(record.id);
  if (record.phaseId === null) {
    return {
      steps: snapshot.workflowDefinition.steps,
      records: stepRecords(placed ?? snapshot.crActivityRecords),
      input: placed ?? snapshot.crActivityRecords,
    };
  }
  const phase = snapshot.phases.find((p) => p.phase.id === record.phaseId);
  if (phase === undefined) return null;
  return {
    steps: snapshot.phaseWorkflowDefinition.steps,
    records: stepRecords(placed ?? phase.activityRecords),
    input: placed ?? phase.activityRecords,
  };
}

function gateStepFor(
  steps: readonly WorkflowStepRow[],
  activityType: string,
): { step: GateCycleStep; role: 'producer' | 'validator' } | null {
  for (const step of steps) {
    if (step.kind !== 'gate_cycle') continue;
    if (step.config.validatorActivityTypes.includes(activityType)) {
      return { step, role: 'validator' };
    }
    if (step.config.producerActivityType === activityType) {
      return { step, role: 'producer' };
    }
  }
  return null;
}

// The projection owns allowances, including grants; phase gates share step IDs.
// The verdict a sibling validator record carries, read generically across
// every contract this can face (design_review@1, plan_review@1,
// code_review@1, the prose merge gate): a contract's own verdict string when
// the payload has one, the hoisted `decision` otherwise. Never a
// re-derivation of a contract's full logic — this is a summary chip, not
// another panel.
function verdictOf(record: ActivityRecordRow): { key: string; decision: string } {
  const payload = contractPayload(record);
  const verdict = typeof payload?.['verdict'] === 'string' ? payload['verdict'] : '';
  const decision = verdictPartsOf(record)?.decision ?? '';
  return { key: verdict === '' ? decision : verdict, decision };
}

// `split_required` (code_review@1) is the one verdict outside design/plan
// review's shared vocabulary — `status.ts`'s `reviewVerdictChip` deliberately
// does not carry it, matching `CodeReviewPanel`'s own choice to keep that
// vocabulary local rather than shared. A summary chip still owes it a real
// tone rather than the muted default. No submit carries it since the review
// size limit was removed (cr-throughput-review-and-verification Phase 1);
// records of CRs run before that still do, so it keeps its label and tone.
//
// This row is a `Verdict`-weight word now, not a `Pill` — only the `text-*`
// half of the chip class applies; `reviewVerdictChip`'s `bg-*/15` half would
// paint an unwanted tint behind a button's own text.
function textTone(chipClass: string): string {
  return chipClass.split(' ').find((cls) => cls.startsWith('text-')) ?? 'text-muted-foreground';
}

function toneFor(key: string, decision: string): string {
  if (key === 'split_required') return 'text-destructive';
  if (key !== '') return textTone(reviewVerdictChip(key));
  if (decision !== '') return textTone(reviewVerdictChip(decision));
  return textTone(DEFAULT_STATUS_CHIP);
}

// Coarse severity behind the tone's colour — see `GateValidatorVerdict.severity`.
// `hold`/`kill` read as blocking same as `revise`/`rejected` (status.ts's own
// comments: hold "reads as blocked", kill "ends the change request outright");
// `defer` and an unrecorded verdict are neutral, not a pass and not a block.
const BLOCKING_KEYS = new Set(['split_required', 'revise', 'rejected', 'hold', 'kill']);
const PASSING_KEYS = new Set(['approve', 'approved', 'approve_with_conditions']);

function severityFor(key: string, decision: string): 'pass' | 'blocking' | 'neutral' {
  const effective = key === '' ? decision : key;
  if (BLOCKING_KEYS.has(effective)) return 'blocking';
  if (PASSING_KEYS.has(effective)) return 'pass';
  return 'neutral';
}

// The full display name ("Design Review — Cost", "Plan Review L2") is right
// everywhere else on the page, but four or five of them side by side as
// buttons ("Reviews this cycle") is the one place the shared prefix is pure
// noise — "Cost approved" reads at a glance, "Design Review — Cost approved"
// repeated four times does not.
const ROLE_PREFIX = /^(?:Design Review|Plan Review|Code Review)\s*[—-]?\s*/;

function shortLabel(label: string): string {
  return label.replace(ROLE_PREFIX, '');
}

function labelFor(key: string, decision: string): string {
  if (key === 'split_required') return 'split required';
  if (key !== '') return reviewVerdictLabel(key);
  if (decision !== '') return reviewVerdictLabel(decision);
  return 'pending';
}

export function deriveGateSummary(
  snapshot: CrSnapshot,
  record: ActivityRecordRow | null,
): GateSummaryModel | null {
  if (record === null) return null;
  const scope = scopeFor(snapshot, record);
  if (scope === null) return null;
  const found = gateStepFor(scope.steps, record.activityType);
  if (found === null) return null;
  const { step, role } = found;
  const cycle = cycleOf(record, 'rounds' in scope.input ? scope.input : undefined);
  if (cycle === null) return null;
  // A producer's OWN first output (cycle 1) is not a redo — nothing to
  // summarize yet. From cycle 2 on it is a revise turn, answering a round of
  // validators, which is exactly what this row is for.
  if (role === 'producer' && cycle < 2) return null;

  const budget = gateBudgetForRecord(snapshot, step, record.phaseId, cycle, record);
  const maxCycles = budget?.roundAllowance ?? null;
  const labels = activityLabels(snapshot);
  const nodeId = record.phaseId === null ? step.id : phaseStepNodeId(record.phaseId, step.id);
  const level = gateLevelFor(step, scope.steps, scope.input);
  // The round's step records: the placed gate's round at this gate cycle, else every record told it.
  const round = 'rounds' in scope.input ? stepRecords(recordsAtCycle(scope.input, cycle)) : null;
  const expected = validatorsAtLevel(step, level);
  const siblingFor = (activityType: string): ActivityRecordRow | undefined =>
    // The latest record for THIS validator at THIS cycle — a redo inside one
    // round would otherwise leave a stale duplicate in the snapshot.
    round === null
      ? scope.records.findLast((r) => r.activityType === activityType && cycleOf(r) === cycle)
      : round.findLast((r) => r.activityType === activityType);

  // A round where NOTHING has recorded yet has not started — every validator
  // is merely pending, and the caller's contract is an empty list. A round
  // where SOME recorded has run, and the ones that produced nothing are the
  // most load-bearing rows here: under `approvalPolicy: 'all'` a missing
  // verdict is exactly why the producer went round again. Dropping them
  // leaves a reader counting approvals and concluding the gate passed.
  const started = expected.some((activityType) => siblingFor(activityType) !== undefined);
  const validators: GateValidatorVerdict[] = started
    ? expected.map((activityType) => {
        const sibling = siblingFor(activityType);
        const base = {
          activityType,
          label: shortLabel(activityLabel(labels, activityType)),
          nodeId,
        };
        // "no result", not "did not run": a validator with no record may have
        // started and thrown before its row was written (CR-8's L3 hit
        // `IndependenceViolationError` there), and the snapshot cannot tell
        // that apart from never having been dispatched. The gate's own fact is
        // the one worth stating — it expected a verdict here and has none.
        // Left out on purpose: the round's check failed, so the gate never
        // asked this reviewer (`verify-before-review`). Owed nothing, it is
        // neither a pass nor the block.
        if (
          sibling === undefined &&
          skippedBehindCheck(expected, activityType, cycle, scope.input)
        ) {
          return {
            ...base,
            verdictLabel: SKIPPED_BEHIND_CHECK,
            tone: textTone(DEFAULT_STATUS_CHIP),
            severity: 'neutral',
          };
        }
        // A concern lens this change did not need (`lenses-by-change`): the
        // gate never asked it, so it is owed nothing. The reason is on the
        // lens's own row in the rail; here it is one word among the verdicts.
        if (
          sibling === undefined &&
          lensSkipReason(expected, activityType, cycle, scope.input) !== null
        ) {
          return {
            ...base,
            verdictLabel: LENS_NOT_NEEDED,
            tone: textTone(DEFAULT_STATUS_CHIP),
            severity: 'neutral',
          };
        }
        if (sibling === undefined) {
          return {
            ...base,
            verdictLabel: 'no result',
            tone: 'text-destructive',
            severity: 'blocking',
          };
        }
        // The validator's OWN submission failing its contract/schema
        // (git-derived, `deliverable.state`) is a different fact from a
        // negative verdict it renders ON the producer's work (`decision`,
        // read below) — without this check it reads as `labelFor('', '')`,
        // i.e. "pending", indistinguishable from a validator that has not
        // acted yet, when it actually acted and was refused.
        if (deriveRecordOutcomeDetail(sibling).outcome === 'delivered-invalid') {
          return {
            ...base,
            verdictLabel: 'rejected',
            tone: 'text-destructive',
            severity: 'blocking',
          };
        }
        // A verdict that asked the doer questions is provisional (design-review-convergence 8.4):
        // the gate is getting the answers and runs this reviewer again, and that verdict
        // replaces it. Neither a pass nor the block yet.
        const corrected = correctedVerdictWords(sibling);
        if (corrected !== null) {
          return {
            ...base,
            verdictLabel: corrected,
            tone: textTone(DEFAULT_STATUS_CHIP),
            severity: 'neutral',
          };
        }
        const { key, decision } = verdictOf(sibling);
        if (questionsAsked(sibling) > 0) {
          return {
            ...base,
            verdictLabel: `${labelFor(key, decision)} (provisional)`,
            tone: 'text-warning',
            severity: 'neutral',
          };
        }
        return {
          ...base,
          verdictLabel: labelFor(key, decision),
          tone: toneFor(key, decision),
          severity: severityFor(key, decision),
        };
      })
    : [];

  return { cycle, maxCycles, budget, validators, override: overrideOf(snapshot, step, record) };
}

// The override of THIS gate that came after this record — the round the
// record belongs to is the one that parked and was passed by hand. A redo of
// the gate after an override writes newer records, which it does not cover.
function overrideOf(
  snapshot: CrSnapshot,
  step: GateCycleStep,
  record: ActivityRecordRow,
): GateOverride | null {
  return (
    snapshot.gateOverrides.findLast(
      (o) =>
        o.producer === step.config.producerActivityType &&
        o.phaseId === record.phaseId &&
        o.occurredAt >= (record.startedAt ?? record.completedAt ?? ''),
    ) ?? null
  );
}
