// Saved truth only. Selection and presentation never reassess eligibility or choose by recency.
import type {
  CompletionAction,
  CompletionAssessment,
  CompletionCondition,
  CompletionHandoff,
  CompletionPart,
  CompletionSource,
  CompletionTransition,
} from './completion-assessment.js';
import { readDelivery, readReviewerVerdict } from './delivery.js';

export type CompletionSourceReference = NonNullable<
  CompletionPart['externalSourceAssessments']
>[number];
export type CompletionSourceRead =
  | { readonly outcome: 'saved'; readonly assessment: CompletionAssessment }
  | { readonly outcome: 'absent'; readonly reason: 'no_completion_part' | 'no_source_pointer' }
  | { readonly outcome: 'external'; readonly reference: CompletionSourceReference }
  | { readonly outcome: 'unreadable' };

/** A source's explicit external pointer takes precedence over its local pointer. */
export function readCompletionSourceReceipt(
  output: unknown,
  source: CompletionSource,
): CompletionSourceRead {
  const completion = readDelivery(output).completion;
  if (completion === null) return { outcome: 'unreadable' };
  if (completion === undefined) return { outcome: 'absent', reason: 'no_completion_part' };
  const external = completion.externalSourceAssessments?.find((entry) => entry.source === source);
  if (external !== undefined) return { outcome: 'external', reference: external };
  const pointer = completion.sourceAssessments?.find((entry) => entry.source === source);
  if (pointer === undefined) return { outcome: 'absent', reason: 'no_source_pointer' };
  const assessment = completion.assessments.find(
    (entry) => entry.inputDigest === pointer.inputDigest,
  );
  return assessment === undefined ? { outcome: 'unreadable' } : { outcome: 'saved', assessment };
}

export interface SavedCompletionSource {
  readonly source: CompletionSource;
  readonly outcome: 'saved' | 'external' | 'unavailable';
  readonly assessment: CompletionAssessment | null;
  readonly reference?: CompletionSourceReference;
}
export interface SavedCompletionView {
  readonly state: 'absent' | 'unreadable' | 'saved';
  readonly facts: {
    readonly submission: 'accepted' | 'draft' | null;
    readonly review: 'approved' | 'rejected' | null;
  };
  readonly current: CompletionAssessment | null;
  readonly sources: readonly SavedCompletionSource[];
  readonly assessments: readonly CompletionAssessment[];
  readonly handoff: CompletionHandoff | null;
  readonly handoffHistorical: boolean;
}

/** The caller supplies exact record ids. Missing or mismatched references remain unavailable. */
export function savedCompletionOf(
  output: unknown,
  referenced?: ReadonlyMap<string, unknown>,
): SavedCompletionView {
  const delivery = readDelivery(output);
  const completion = delivery.completion;
  const facts = {
    submission: submissionFact(delivery.shape),
    review:
      delivery.shape !== 'structured_draft' && delivery.identity.side === 'reviewer'
        ? readReviewerVerdict(output).decision
        : null,
  };
  if (completion == null)
    return {
      state: completion === undefined ? 'absent' : 'unreadable',
      facts,
      current: null,
      sources: [],
      assessments: [],
      handoff: null,
      handoffHistorical: false,
    };
  const current =
    completion.assessments.find((entry) => entry.inputDigest === completion.current) ?? null;
  const kinds = new Set([
    ...(completion.sourceAssessments ?? []).map((entry) => entry.source),
    ...(completion.externalSourceAssessments ?? []).map((entry) => entry.source),
  ]);
  const sources = [...kinds].map((source) => projectSource(output, source, referenced));
  const selected = [current, ...sources.map((source) => source.assessment)].filter(
    (assessment): assessment is CompletionAssessment => assessment !== null,
  );
  const handoff = completion.handoff ?? null;
  const handoffHistorical =
    handoff !== null &&
    (current !== null || kinds.size > 0) &&
    !selected.some((assessment) => assessment.inputDigest === handoff.assessment.inputDigest);
  if (handoff !== null && !handoffHistorical) selected.push(handoff.assessment);
  return {
    state: 'saved',
    facts,
    current,
    sources,
    handoff,
    handoffHistorical,
    assessments: [
      ...new Map(selected.map((assessment) => [assessment.inputDigest, assessment])).values(),
    ],
  };
}

function submissionFact(shape: string | null): SavedCompletionView['facts']['submission'] {
  if (shape === 'structured_draft') return 'draft';
  return shape === 'structured' || shape === 'code_change' || shape === 'document'
    ? 'accepted'
    : null;
}

function projectSource(
  output: unknown,
  source: CompletionSource,
  referenced?: ReadonlyMap<string, unknown>,
): SavedCompletionSource {
  const selected = readCompletionSourceReceipt(output, source);
  if (selected.outcome === 'saved')
    return { source, outcome: 'saved', assessment: selected.assessment };
  if (selected.outcome !== 'external') return { source, outcome: 'unavailable', assessment: null };
  const target = readCompletionSourceReceipt(referenced?.get(selected.reference.recordId), source);
  if (
    target.outcome === 'saved' &&
    target.assessment.inputDigest === selected.reference.inputDigest
  )
    return {
      source,
      outcome: 'external',
      assessment: target.assessment,
      reference: selected.reference,
    };
  return { source, outcome: 'unavailable', assessment: null, reference: selected.reference };
}

const TRANSITIONS: Record<CompletionTransition, string> = {
  record_submission: 'submission',
  finish_attempt: 'finishing this attempt',
  approve_delivery: 'delivery approval',
  close_phase: 'phase closure',
  approve_aggregate: 'change approval',
};
const ACTIONS: Record<CompletionAction['owner']['capability'], string> = {
  repair_here: 'Repair within the authorized work',
  scoped_revise: 'Revise within the authorized work',
  design_correction: 'Correct the accepted design',
  person_correction: 'Resolve with the owning person',
  environment_recovery: 'Recover the environment or finish diagnosis',
  final_fix_design_change: 'Correct the design before applying this fix',
  person_acceptance: 'Request acceptance for this blocked work',
};

function conditionLabel(condition: CompletionCondition | undefined, owner: string): string {
  if (condition === undefined) return title(words(owner));
  const { kind, id } = condition.source;
  // Source names can be public commands/requirements; opaque record bindings are not UI labels.
  const opaque =
    id.includes('@') ||
    /[a-f\d]{16,}|[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}/iu.test(id);
  const name = opaque ? '' : ` ${id}`;
  return `${title(kind)}${name} (${title(words(owner))})`;
}

interface CompletionPresentation {
  presentation: 'concise';
  detailReference: string;
}

/** Shared plain-language rendering for prompts, read models and the CR panel. */
export function renderSavedCompletion(
  view: SavedCompletionView,
  options?: CompletionPresentation,
): string {
  if (view.state === 'absent') return '';
  const lines: string[] = [];
  if (view.facts.submission === 'accepted') lines.push('Submission accepted.');
  if (view.facts.submission === 'draft') lines.push('Draft submission.');
  if (view.facts.review === 'approved') lines.push('Review approved.');
  if (view.facts.review === 'rejected') lines.push('Review rejected.');
  if (view.state === 'unreadable')
    return [...lines, 'Saved completion details are unavailable.'].join('\n');
  for (const assessment of view.assessments)
    lines.push(...renderAssessment(assessment, options?.presentation));
  for (const source of view.sources) {
    if (source.outcome === 'unavailable')
      lines.push(
        `${title(source.source)} proof is unavailable. Its saved reference could not be resolved.`,
      );
  }
  if (view.assessments.length === 0 && view.sources.length === 0)
    lines.push('No completion assessment was selected.');
  lines.push(...savedHistory(view, options));
  return lines.join('\n');
}

function savedHistory(view: SavedCompletionView, options?: CompletionPresentation): string[] {
  const lines: string[] = [];
  if (view.handoffHistorical && view.handoff !== null) {
    lines.push('Earlier incomplete handoff (history):');
    if (options === undefined) lines.push(...renderAssessment(view.handoff.assessment));
  }
  if (options !== undefined)
    lines.push(`Full saved evidence and history: ${options.detailReference}`);
  return lines;
}

function renderAssessment(assessment: CompletionAssessment, presentation?: 'concise'): string[] {
  const transition = TRANSITIONS[assessment.transition];
  const lines = [`Completion ${assessment.eligible ? 'eligible' : 'blocked'} for ${transition}.`];
  // One block per distinct condition + evidence: a fact repeated verbatim says nothing new.
  const seen = new Set<string>();
  for (const fact of presentation === 'concise' ? [] : (assessment.evidence ?? [])) {
    const block = evidenceBlock(assessment, fact);
    const key = block.join('\n');
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(...block);
  }
  for (const action of assessment.unresolved)
    lines.push(renderAction(assessment, action, 'Next action'));
  for (const action of assessment.advisory)
    lines.push(renderAction(assessment, action, 'For review'));
  // Exact current actions stay inline; successful evidence, authorizations and settlements are
  // historical detail available from the immutable record. Detailed UI/audit mode stays unchanged.
  if (presentation === 'concise') return lines;
  for (const authorization of assessment.authorizations)
    lines.push(`${authorization.actor} authorized this transition: ${authorization.reason}`);
  for (const settlement of assessment.settlements ?? []) {
    const control = settlement.authorization ?? settlement.legacyControl;
    if (control !== undefined)
      lines.push(`${control.actor} accepted this condition: ${control.reason}`);
    if (settlement.originalEvidence !== null)
      lines.push(
        `Original evidence — ${words(settlement.originalEvidence.state)}: ${settlement.originalEvidence.reason}`,
      );
  }
  return lines;
}

// One evidence fact as it reads: its condition's label, its state and reason, and any waiver.
function evidenceBlock(
  assessment: CompletionAssessment,
  fact: NonNullable<CompletionAssessment['evidence']>[number],
): string[] {
  const condition = assessment.conditions?.find((entry) => entry.id === fact.conditionId);
  const block: string[] = [];
  if (condition !== undefined) block.push(conditionLabel(condition, condition.owner.level));
  block.push(`Evidence — ${words(fact.state)}: ${fact.reason}`);
  if (fact.checkWaiver !== undefined)
    block.push(
      `Original evidence: ${words(fact.checkWaiver.originalState)}. Check waived by ${fact.checkWaiver.waiver.by}: ${fact.checkWaiver.waiver.reason}`,
    );
  return block;
}

function renderAction(
  assessment: CompletionAssessment,
  action: CompletionAction,
  label: string,
): string {
  const next = ACTIONS[action.owner.capability];
  const scope = action.permittedWork.length === 0 ? '' : ` (${action.permittedWork.join(', ')})`;
  const reason = action.evidence?.reason;
  const explanation = reason === undefined ? '' : ` ${reason}`;
  const condition = assessment.conditions?.find((entry) => entry.id === action.conditionId);
  return `${label} — ${conditionLabel(condition, action.owner.level)}: ${next}${scope}.${explanation}`;
}
function words(value: string): string {
  return value.replaceAll('_', ' ');
}
function title(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
