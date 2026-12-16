// The typed output every activity produces — a discriminated union over a
// small base, replacing the untyped `Record<string, unknown>` blob.
//
// Why: the CR history context renders prior outputs GENERICALLY via the base
// (`shape` + `summary`); specific consumers narrow by `shape`. New activity
// kinds extend the union without touching the generic path (OCP); any member
// substitutes for the base (LSP).
//
// Persisted as JSON (activity_records.output_data) and crosses the Temporal
// payload boundary as plain JSON — workflow-side code keeps reading it as an
// opaque `Record<string, unknown>` and never imports this union.
//
// The verdict readers below read a record's decision part through the delivery reader
// (`@rogo/api-schemas`, plan-review-on-the-shared-doer-reviewer-base 2.6): either layout.

import type {
  CrIntegrationDecision,
  DoerDeliveryRecord,
  ReviewerVerdictRecord,
  StepOutput,
} from '@rogo/api-schemas';
import {
  CR_INTEGRATION_COMMENTS_MAX,
  isDeliveryLayout,
  readReviewerVerdict,
} from '@rogo/api-schemas';
import { truncate } from '@rogo/api-schemas/primitives';
import type { ZodRawShape } from 'zod';

export type ActivityOutputShape =
  | 'document'
  | 'code_change'
  | 'review_decision'
  | 'system_result'
  | 'human_task'
  | 'human_verdict'
  | 'auto_approved'
  | 'structured'
  | 'raw';

// The base every output satisfies: what kind of thing it is, and a short
// human-readable line the generic history composer can always render.
export interface BaseActivityOutput {
  shape: ActivityOutputShape;
  summary: string;
}

export interface FileChange {
  filePath: string;
  operation: 'create' | 'modify' | 'delete';
  isTest: boolean;
  // A list of facts since 2026-09-25. A record written before, and the fenced
  // block the old developer parser scraped, hold a string — read it with
  // `asFacts`.
  summary: readonly string[] | string;
}

// A produced document (design.md / phase-plan.md / …), referenced by path.
export interface DocumentOutput extends BaseActivityOutput {
  shape: 'document';
  documentPath: string;
}

// A code-change summary — Claude wrote the source via its tools.
export interface CodeChangeOutput extends BaseActivityOutput {
  shape: 'code_change';
  fileChanges: FileChange[];
  // Hoisted by the coder's adapter (review-levels Phase 2), top-level because
  // the gate reads them out of plain JSON past the Temporal payload boundary.
  // The declared area ids the change landed in, plus `unclaimed` for any file
  // no area covers.
  touchedAreas?: string[];
  // The level the touched code alone demands — present only when the code map
  // demands one. Absent means "nothing to say", never a de-escalation.
  assuranceLevel?: 1 | 2 | 3;
}

// G3 — a single piece of grounding a reviewer cites for a finding/approval:
// a file (+ optional line) and a verifiable claim. The false-success guard
// uses the COUNT of these (evidence density) to flag ungrounded approvals.
export interface ReviewEvidence {
  file: string;
  line?: number;
  // The finding, one fact per entry. A string on records written before
  // 2026-09-25 and from the fenced-block parser.
  claim: readonly string[] | string;
}

// A reviewer's verdict. `decision`/`comments` stay top-level — the gate
// (inferVerdict / accumulateRejectComments) and the web UI read those keys
// from the serialized JSON.
export interface ReviewDecisionOutput extends BaseActivityOutput {
  shape: 'review_decision';
  decision: 'approved' | 'rejected';
  comments: string;
  issues: unknown[];
  // G3 — structured grounding for the verdict. Optional for back-compat; an
  // approval with zero evidence is structurally detectable as ungrounded.
  evidence?: ReviewEvidence[];
}

// A system activity's result (verify / commit / close-phase / close-cr).
// Payload keys are heterogeneous per activity and stay top-level (verify even
// emits `decision`/`comments` so it can act as a gate validator — P8-D4), so
// this member carries an open index alongside the base.
export interface SystemResultOutput extends BaseActivityOutput {
  shape: 'system_result';
  [key: string]: unknown;
}

// Placeholder output of the notify step for a human/interactive activity —
// the real outcome arrives later via the verdict signal.
export interface HumanTaskOutput extends BaseActivityOutput {
  shape: 'human_task';
  ticketId: string;
  waitingFor: string;
  // The resolved prompt + context the interactive session actually opens with
  // (null for plain `human` tickets, which have no agent). This is the step's
  // REAL input — the workflow's own `inputData` is just the plumbing args
  // (activityType, changeRequestId, phaseId) and tells a reader nothing.
  prompt?: string | null;
}

// The SAME record once the human has answered: the notify step's placeholder
// is overwritten with the verdict as it was actually given. Without this the
// record says "waiting on human verdict" forever, and the UI has nothing but
// a placeholder to show for a step the operator personally decided.
export interface HumanVerdictOutput extends BaseActivityOutput {
  shape: 'human_verdict';
  ticketId: string;
  // `answered`: an `ask` ticket's (05-asking-the-person); never projected as a verdict.
  outcome: 'approved' | 'rejected' | 'completed' | 'abandoned' | 'answered';
  comments: string | null;
  resolvedAt: string;
  resolvedByUserId: string | null;
}

// Null agent standing in for an inactive activity (e.g. review level off).
export interface AutoApprovedOutput extends BaseActivityOutput {
  shape: 'auto_approved';
  reason: string;
}

// A structured activity's output (design-stage machinery §1.3): what its contract's `toOutput`
// writes, through the one writer (plan-review-on-the-shared-doer-reviewer-base 2.2,
// `doer-reviewer/delivery.ts`) — one of three record types, each declared in `@rogo/api-schemas`
// beside its schema and its reader:
//
//   - a level doer's delivery (`DoerDeliveryRecord`): the base parts in the delivery layout —
//     identity, upstream, payload, obligations, …, its documents under `delivered`, its routing
//     facts under `forWorkflow` — and its pair's extension parts;
//   - a level reviewer's verdict (`ReviewerVerdictRecord`): its decision part, attestations and
//     failed list, in the same layout;
//   - a step output (`StepOutput`): a contract that is no level's doer or reviewer (the triages,
//     the intakes, the merge resolution), flat — its documents and the routing fields the workflow
//     branches on hoisted to the TOP LEVEL, because `runBranch` matches `out[whenField]`.
//
// The generic history path renders each via the base `shape` + `summary`, unchanged. A level
// record written before the delivery layout is its own member (`LegacyStructuredOutput`): flat,
// read through the reader's legacy rule. The workflow never imports this union: it reads every one
// of them as opaque JSON (`projectStepOutput` for the routing facts).

/** A level doer's record in the delivery layout. */
export type DoerDeliveryOutput = DoerDeliveryRecord;

/** A level reviewer's record in the delivery layout. */
export type ReviewerVerdictOutput = ReviewerVerdictRecord;

/** A non-level contract's step output: flat, its hoisted fields beside the base. */
export type StepOutputRecord = StepOutput<Record<string, unknown>, ZodRawShape>;

/** What a structured contract writes: a doer's delivery, a reviewer's verdict, or a step output. */
export type StructuredOutput = DoerDeliveryOutput | ReviewerVerdictOutput | StepOutputRecord;

/** Whether a structured output is a level's record (the delivery layout), not a step output. */
export function isLevelRecord(
  output: StructuredOutput,
): output is DoerDeliveryOutput | ReviewerVerdictOutput {
  return isDeliveryLayout(output);
}

// A level's record written before the delivery layout (2.6): the validated submit payload, the
// documents code rendered from it and its routing fields, each a top-level key. Never written
// today; read through the contract reader's legacy rule, which knows every key it held.
export interface LegacyStructuredOutput extends BaseActivityOutput {
  shape: 'structured';
  contractId: string;
  payload: Record<string, unknown>;
  documents?: string[];
  [routingField: string]: unknown;
}

// Fallback: unparseable / unknown-shape / failure diagnostics.
export interface RawOutput extends BaseActivityOutput {
  shape: 'raw';
  rawOutput: string;
  reason?: string;
  error?: string;
}

export type ActivityOutput =
  | DocumentOutput
  | CodeChangeOutput
  | ReviewDecisionOutput
  | SystemResultOutput
  | HumanTaskOutput
  | HumanVerdictOutput
  | AutoApprovedOutput
  | DoerDeliveryOutput
  | ReviewerVerdictOutput
  | StepOutputRecord
  | LegacyStructuredOutput
  | RawOutput;

// Narrows any output to a review verdict when it carries one. Covers both
// real reviewers (`review_decision`) and system validators like verify, which
// emit `decision`/`comments` under `system_result` (P8-D4).
export function reviewDecisionOf(
  output: ActivityOutput | null,
): { decision: 'approved' | 'rejected'; comments: string } | null {
  if (!output) return null;
  if (output.shape === 'review_decision') {
    return { decision: output.decision, comments: output.comments };
  }
  // A system validator, and a STRUCTURED reviewer (design review, plan
  // review, code review, the merge gate): each hoists `decision` and
  // `comments` to the top level precisely so this reads them without opening
  // the payload. Before `structured` was listed here, an engine-finalized
  // review counted as no verdict at all — and the decision promotion an
  // approved design review is supposed to trigger never fired.
  if (output.shape === 'system_result' || output.shape === 'structured') {
    const verdict = readReviewerVerdict(output);
    if (verdict.decision !== null) {
      return { decision: verdict.decision, comments: verdict.comments ?? '' };
    }
  }
  return null;
}

/** What `integration_review` gave, as the workflow keeps it and tells `cr_closer`. */
export type IntegrationDecision = CrIntegrationDecision;

/** A step's result as the workflow holds it, before anything is projected. */
export interface IntegrationReviewResult {
  readonly outputData: Record<string, unknown> | null;
  // Set when a person's verdict settled the step (`settle` in shared-steps.ts).
  readonly byPerson?: true;
}

// The merge gate is OPT-IN, and this is its one owner: the workflow calls it on the RAW result
// `integration_review` returned (`retainResult`), keeps the answer on the step entry and tells
// `cr_closer` (its `integration` parameter). Nothing reads the decision off the activity record:
// that record is a read model, projected after the workflow moved on (prod nexus-pipeline CR-5's
// closer read "no approval" there 70 ms before the reconciler wrote the person's approve).
//
// Exactly two things approve an integration:
//   - a person's verdict (`mapVerdict`'s `decision: 'approved'`, settled with `byPerson`);
//   - the Null agent's `auto_approved`, the seat deliberately left unstaffed in the hermetic
//     (sample-repo) pipeline.
// A decline is an explicit `decision: 'rejected'`, a person's or a headless reviewer's, with its
// reason (comments, else summary) through the delivery reader, either layout.
// Everything else is `none` and DOES NOT MERGE: no result, no output, a person's `completed`, a
// failed or unreadable output, and — the case that matters — a headless reviewer's
// `decision: 'approved'`. CR-8 merged on a model's three-minute "approved" for a preview it had no
// site to look at; a model's word is not the person's click.
export function integrationDecisionOf(
  result: IntegrationReviewResult | undefined,
): IntegrationDecision {
  const output = result?.outputData;
  if (output === null || output === undefined) return { kind: 'none' };
  const verdict = readReviewerVerdict(output);
  if (verdict.shape === 'auto_approved') return { kind: 'approved' };
  if (verdict.decision === 'rejected') return { kind: 'declined', comments: reasonOf(verdict) };
  if (verdict.decision === 'approved' && result?.byPerson === true) return { kind: 'approved' };
  return { kind: 'none' };
}

function reasonOf(verdict: { comments: string | null; summary: string | null }): string | null {
  const reason = [verdict.comments, verdict.summary].find(
    (text): text is string => typeof text === 'string' && text.trim() !== '',
  );
  return reason === undefined ? null : truncate(reason, CR_INTEGRATION_COMMENTS_MAX);
}
