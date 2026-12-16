// The generic crash-proof draft every structured contract accumulates
// (machinery §1.2): the submitted payload plus the tool-call log, hydrated
// from `ActivityRecord.outputData` and mirrored back on every mutation.
//
// Mirrors `core/intake/assessment/state.ts` — same rule, generalised: nothing
// the gate or a restart needs is ever memory-only. Activities that accumulate
// richer state (solution-design's recorded decisions) compose their own state
// object on top; this is the floor every contract gets for free.

import type { CompletionPart, SubmitRejection } from '@rogo/api-schemas';
import { readDelivery, submitRejectionSchema } from '@rogo/api-schemas';
import { z } from 'zod';
import type { BudgetContinuationOwner } from '../../../agent-execution/core/ports/BudgetContinuations.port.js';
import {
  BUDGET_CONTINUATION_KEY,
  type BudgetContinuationState,
  BudgetContinuationStateError,
  initialBudgetContinuation,
  parsedBudgetContinuation,
  sameBudgetOwner,
} from './budget-continuation-state.js';

import type { ContractToolCall, DraftStateView } from './contract.js';
import {
  parseValidationRecord,
  VALIDATION_RECORD_KEY,
  type ValidationRecord,
} from './validation-record.js';

export const STRUCTURED_DRAFT_SHAPE = 'structured_draft';

const toolCallSchema = z.object({
  tool: z.string(),
  input: z.record(z.string(), z.unknown()),
});

// Deliberately permissive about `submitted`: the draft is hydrated before the
// contract's own schema has necessarily been applied, and a stale-shape
// payload from an older contract version must not throw here — the gate is
// what decides validity.
export const structuredDraftSchema = z.object({
  shape: z.literal(STRUCTURED_DRAFT_SHAPE),
  contractId: z.string(),
  toolCalls: z.array(toolCallSchema).default([]),
  submitted: z.unknown().optional(),
  findings: z.array(z.object({ locator: z.string(), problem: z.string() })).default([]),
  rejections: z.array(submitRejectionSchema).default([]),
  // A panel consolidator's disposition (_plans/review-panels.md 3.5), as
  // permissive as `submitted` and for the same reason: the engine re-judges it
  // against its own schema and rule, so hydrating never decides validity.
  panelDisposition: z.unknown().optional(),
  // The run's validation record (in-session-doer-validation 5.6) — permissive here, parsed against
  // its own schema on hydrate: one that does not parse is dropped, never a failed hydrate.
  [VALIDATION_RECORD_KEY]: z.unknown().optional(),
});

export class DraftState<TPayload> implements DraftStateView<TPayload> {
  private readonly toolCalls_: ContractToolCall[] = [];
  private readonly rejections_: SubmitRejection[] = [];
  private submitted_: TPayload | undefined;
  private panelDisposition_: unknown;
  private validationRecord_: ValidationRecord | undefined;
  private completion_: CompletionPart | undefined;
  private findings_: { locator: string; problem: string }[] = [];
  private budgetContinuation_: BudgetContinuationState | undefined;
  private openPlannedSteps_: ((payload: TPayload) => boolean) | undefined;
  private submissionPersisted_ = false;

  constructor(private readonly contractId: string) {}

  // The contract this draft belongs to (`design_triage@1`, …). Read by the
  // submit tool so its `deliverable.submitted` event names what was submitted
  // without every contract having to repeat its own id.
  id(): string {
    return this.contractId;
  }

  // Rebuild from a persisted draft, replacing what the state held. An
  // unknown/missing/foreign-contract shape leaves it empty — a fresh execution
  // starts empty rather than half-hydrated. Replacing, not adding, is what lets
  // a run that failed over to another subscription link put the draft back as
  // the attempt found it (subscription-fallback Q10).
  hydrate(outputData: Record<string, unknown> | null): void {
    this.toolCalls_.length = 0;
    this.rejections_.length = 0;
    this.findings_ = [];
    this.submitted_ = undefined;
    this.panelDisposition_ = undefined;
    this.validationRecord_ = undefined;
    this.completion_ = readDelivery(outputData).completion ?? undefined;
    this.budgetContinuation_ = undefined;
    this.submissionPersisted_ = false;
    const envelope = outputData?.['budgetContinuation'];
    if (envelope !== undefined) {
      this.budgetContinuation_ = parsedBudgetContinuation(envelope);
      if (outputData?.['contractId'] !== this.contractId)
        throw new BudgetContinuationStateError(
          'Continuation draft belongs to a different contract',
        );
    }
    const parsed = structuredDraftSchema.safeParse(
      this.budgetContinuation_ === undefined
        ? outputData
        : { ...outputData, shape: STRUCTURED_DRAFT_SHAPE },
    );
    if (this.budgetContinuation_ !== undefined && !parsed.success)
      throw new BudgetContinuationStateError(
        'Continuation checkpoint has no complete structured draft',
      );
    if (!parsed.success) return;
    if (parsed.data.contractId !== this.contractId) return;
    this.toolCalls_.push(...parsed.data.toolCalls);
    this.rejections_.push(...parsed.data.rejections);
    this.findings_ = parsed.data.findings;
    if (
      parsed.data.submitted !== undefined &&
      this.budgetContinuation_?.activeSubmissionRevision !== null
    ) {
      this.submitted_ = parsed.data.submitted as TPayload;
      this.submissionPersisted_ = true;
    }
    if (
      this.budgetContinuation_ !== undefined &&
      this.budgetContinuation_.activeSubmissionRevision !== null &&
      this.submitted_ === undefined
    )
      throw new BudgetContinuationStateError('Continuation accepted revision has no payload');
    this.panelDisposition_ = parsed.data.panelDisposition;
    this.validationRecord_ = parseValidationRecord(parsed.data.validationRecord);
  }

  recordToolCall(tool: string, input: Record<string, unknown>): void {
    this.toolCalls_.push({ tool, input });
  }

  recordSubmission(payload: TPayload): void {
    this.submitted_ = payload;
    this.submissionPersisted_ = false;
    const continuation = this.budgetContinuation_;
    if (continuation !== undefined) {
      if (this.openPlannedSteps_ === undefined)
        throw new BudgetContinuationStateError('Continuation submit classification is unavailable');
      const nudged = continuation.nudges.some(
        (nudge) => nudge.segment === continuation.segment && nudge.status !== 'dropped',
      );
      const revision = continuation.acceptedRevision + 1;
      this.budgetContinuation_ = {
        ...continuation,
        acceptedRevision: revision,
        activeSubmissionRevision: revision,
        phase: nudged && this.openPlannedSteps_(payload) ? 'accepted_partial' : 'final',
        source: null,
        receipt: null,
      };
    }
  }

  budgetContinuation(): BudgetContinuationState | undefined {
    return this.budgetContinuation_;
  }

  configureBudgetContinuation(
    owner: BudgetContinuationOwner,
    deadlineAt: number,
    openPlannedSteps: (payload: TPayload) => boolean,
  ): void {
    if (
      this.budgetContinuation_ !== undefined &&
      !sameBudgetOwner(this.budgetContinuation_.owner, owner)
    )
      throw new BudgetContinuationStateError(
        'Continuation checkpoint does not belong to this physical execution',
      );
    this.openPlannedSteps_ = openPlannedSteps;
    this.budgetContinuation_ ??= initialBudgetContinuation(owner, deadlineAt);
  }

  updateBudgetContinuation(state: BudgetContinuationState): void {
    this.budgetContinuation_ = parsedBudgetContinuation(state);
  }

  finalDeliverable(): TPayload | undefined {
    return this.budgetContinuation_ === undefined || this.budgetContinuation_.phase === 'final'
      ? this.submitted_
      : undefined;
  }

  acceptedSubmissionPersisted(): boolean {
    return this.submissionPersisted_ && this.submitted_ !== undefined;
  }

  submissionPersisted(): void {
    this.submissionPersisted_ = this.submitted_ !== undefined;
  }

  beginBudgetSegment(): void {
    const state = this.budgetContinuation_;
    if (state?.phase !== 'reserved' || state.receipt?.accepted !== true || state.source === null)
      throw new BudgetContinuationStateError(
        'Another drive requires a durable accepted continuation reservation',
      );
    this.budgetContinuation_ = {
      ...state,
      phase: 'driving',
      segment: state.segment + 1,
      activeSubmissionRevision: null,
      source: null,
      receipt: null,
    };
    this.submitted_ = undefined;
    this.submissionPersisted_ = false;
  }

  recordRejection(rejection: SubmitRejection): void {
    this.rejections_.push(rejection);
  }

  // Recorded by the submit gate with an accepted consolidator submission,
  // before the submit tool persists the draft — so the two land together.
  recordPanelDisposition(disposition: unknown): void {
    this.panelDisposition_ = disposition;
  }

  panelDisposition(): unknown {
    return this.panelDisposition_;
  }

  // The validation record, replaced whole by its store (`validation-record.ts`) — persisted with
  // the draft, and on its own key by the store.
  recordCompletionPart(part: CompletionPart): void {
    this.completion_ = part;
  }

  completionPart(): CompletionPart | undefined {
    return this.completion_;
  }

  recordValidationRecord(record: ValidationRecord): void {
    this.validationRecord_ = record;
  }

  validationRecord(): ValidationRecord | undefined {
    return this.validationRecord_;
  }

  recordFindings(findings: { locator: string; problem: string }[]): void {
    this.findings_ = findings;
  }

  submitted(): TPayload | undefined {
    return this.submitted_;
  }

  toolCalls(): readonly ContractToolCall[] {
    return this.toolCalls_;
  }

  rejections(): readonly SubmitRejection[] {
    return this.rejections_;
  }

  findings(): readonly { locator: string; problem: string }[] {
    return this.findings_;
  }

  // The incremental patch persisted after every mutation.
  draftPatch(): Record<string, unknown> {
    return {
      shape: STRUCTURED_DRAFT_SHAPE,
      contractId: this.contractId,
      toolCalls: this.toolCalls_,
      findings: this.findings_,
      rejections: this.rejections_,
      ...(this.budgetContinuation_ !== undefined && {
        [BUDGET_CONTINUATION_KEY]: this.budgetContinuation_,
      }),
      ...(this.submitted_ !== undefined && { submitted: this.submitted_ }),
      ...(this.panelDisposition_ !== undefined && { panelDisposition: this.panelDisposition_ }),
      ...(this.completion_ !== undefined && { completion: this.completion_ }),
      ...(this.validationRecord_ !== undefined && {
        [VALIDATION_RECORD_KEY]: this.validationRecord_,
      }),
    };
  }
}
