// Session-scoped structured state for one assessment conversation
// (request-intake design §5.2, crash-proof rule): decisions and asked
// questions live here for the gate/judge, and EVERY mutation is mirrored
// into ActivityRecord.outputData by the tool handlers the moment it happens
// — nothing the gate or a restart needs is ever memory-only. On restart the
// state is rebuilt from the persisted draft via hydrate().

import type {
  AssessmentAskedQuestion,
  AssessmentDraft,
  RecordDecisionInput,
  SubmitAssessmentInput,
  SubmitRejection,
} from '@rogo/api-schemas';
import { assessmentDraftSchema } from '@rogo/api-schemas';

import type { ContractToolCall, DraftStateView } from '../../structured-contract/contract.js';

export class AssessmentSessionState implements DraftStateView<SubmitAssessmentInput> {
  private readonly decisions_ = new Map<string, RecordDecisionInput>();
  // Every tool call the session made, in order (the contract host reads it).
  private readonly toolCalls_: ContractToolCall[] = [];
  private readonly asked_ = new Map<string, AssessmentAskedQuestion>();
  // Every denied submit_assessment. Intake is the one activity a person
  // watches live, so a retry here spends someone's attention.
  private readonly rejections_: SubmitRejection[] = [];
  // Highest numeric R-id ever submitted in this draft's lifetime (stable-ID
  // rule): retired ids are never reused, new ids continue past this mark.
  private ridHighWater_ = 0;
  // The last submitted payload — the baseline the stable-ID gate compares an
  // amendment against.
  private priorSubmission_: SubmitAssessmentInput | undefined;
  // Submissions accepted in THIS session — the deliverable version.
  private submissions_ = 0;

  // Rebuild from a persisted draft (outputData). Unknown/missing shapes are
  // ignored — a fresh conversation starts empty. An old-shape `submitted` is
  // discarded by the schema itself (treated as no submission).
  hydrate(outputData: Record<string, unknown> | null): void {
    const parsed = assessmentDraftSchema.safeParse(outputData);
    if (!parsed.success) return;
    for (const decision of parsed.data.decisions) this.decisions_.set(decision.id, decision);
    for (const question of parsed.data.askedQuestions) this.asked_.set(question.id, question);
    this.ridHighWater_ = parsed.data.ridHighWater ?? 0;
    this.rejections_.push(...parsed.data.rejections);
    this.priorSubmission_ = parsed.data.submitted;
  }

  recordDecision(decision: RecordDecisionInput): void {
    this.decisions_.set(decision.id, decision);
  }

  // DraftStateView — the last accepted submission IS the deliverable.
  submitted(): SubmitAssessmentInput | undefined {
    return this.priorSubmission_;
  }

  recordToolCall(tool: string, input: Record<string, unknown>): void {
    this.toolCalls_.push({ tool, input });
  }

  toolCalls(): readonly ContractToolCall[] {
    return this.toolCalls_;
  }

  recordRejection(rejection: SubmitRejection): void {
    this.rejections_.push(rejection);
  }

  rejections(): readonly SubmitRejection[] {
    return this.rejections_;
  }

  recordAsked(question: Omit<AssessmentAskedQuestion, 'answered'>): void {
    const existing = this.asked_.get(question.id);
    this.asked_.set(question.id, { ...question, answered: existing?.answered ?? false });
  }

  markAnswered(questionId: string): void {
    const question = this.asked_.get(questionId);
    if (question) question.answered = true;
  }

  decisions(): RecordDecisionInput[] {
    return [...this.decisions_.values()];
  }

  askedQuestions(): AssessmentAskedQuestion[] {
    return [...this.asked_.values()];
  }

  hasQuestion(id: string): boolean {
    return this.asked_.has(id);
  }

  // Asked AND answered. The re-ask guard keys off this rather than off
  // `hasQuestion`, so a question the owner never got round to answering can
  // be put to them again — see `judgeQuestions`.
  hasAnsweredQuestion(id: string): boolean {
    return this.asked_.get(id)?.answered === true;
  }

  hasDecision(id: string): boolean {
    return this.decisions_.has(id);
  }

  ridHighWater(): number {
    return this.ridHighWater_;
  }

  priorSubmission(): SubmitAssessmentInput | undefined {
    return this.priorSubmission_;
  }

  // How many submissions this session has made — the deliverable's version
  // number, which the `deliverable.submitted` event carries so the pinned
  // card can say "v2 · what changed since v1". In-session only: a resumed
  // session restarts at 1, and the persisted draft holds the payload itself.
  submissionCount(): number {
    return this.submissions_;
  }

  // Record an accepted submit: advance the R-id high-water mark past every
  // numeric R-id in the payload and remember the payload as the amendment
  // baseline. Called AFTER the gate allowed the submit.
  recordSubmission(payload: SubmitAssessmentInput): void {
    this.submissions_ += 1;
    for (const requirement of payload.requirements) {
      const n = ridNumber(requirement.id);
      if (n !== undefined && n > this.ridHighWater_) this.ridHighWater_ = n;
    }
    this.priorSubmission_ = payload;
  }

  // The incremental draft patch persisted after every mutation (§5.2).
  draftPatch(): Pick<
    AssessmentDraft,
    'shape' | 'decisions' | 'askedQuestions' | 'ridHighWater' | 'rejections'
  > {
    return {
      shape: 'assessment_draft',
      decisions: this.decisions(),
      askedQuestions: this.askedQuestions(),
      ridHighWater: this.ridHighWater_,
      rejections: this.rejections_,
    };
  }
}

// 'R7' → 7; undefined for non-canonical ids (the gate rejects those).
export function ridNumber(id: string): number | undefined {
  const match = /^R(\d+)$/.exec(id);
  return match ? Number(match[1]) : undefined;
}
