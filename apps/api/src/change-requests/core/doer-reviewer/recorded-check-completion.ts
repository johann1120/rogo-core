// The check declaration owns admission. This adapter links saved outcomes to the common assessor.
import type {
  CompletionAssessment,
  CompletionBinding,
  CompletionCondition,
  CompletionEvidence,
  CompletionTransition,
} from '@rogo/api-schemas';
import { payloadDigest } from '../../../shared/core/domain/content-digest.js';
import { checkAdmissionOf } from './check.js';
import { assessCompletion } from './completion-assessment.js';
import type { DeclaredCheck, StoredCheckItem, StoredRecordedCheck } from './recorded-checks.js';

export interface RecordedCompletionCapability<P> {
  readonly revision: string;
  readonly levelId: string;
  readonly checks: readonly DeclaredCheck[];
  approves?(payload: P): boolean;
}

export interface RecordedChecksCompletionInput {
  readonly checks: readonly DeclaredCheck[];
  readonly recorded: readonly StoredRecordedCheck[];
  readonly binding: CompletionBinding;
  readonly transition: CompletionTransition;
  readonly targetAttempt: string | null;
  readonly level: string;
  readonly recordId: string | null;
  readonly permittedWork?: readonly string[];
  readonly waiverApplicability?: ReadonlySet<string>;
}

export function recordedChecksCompletion(
  input: RecordedChecksCompletionInput,
): CompletionAssessment {
  const rows = input.checks
    .filter((declared) => declared.completion?.adapter !== 'requirement_proof')
    .flatMap((declared) => {
      const matching = input.recorded.filter((check) => check.checkId === declared.id);
      const saved = matching.length === 1 ? matching[0] : undefined;
      const facts = savedItems(saved, declared.id);
      return facts.map((item) => checkFact(input, declared, saved, item));
    });
  return assessCompletion({
    transition: input.transition,
    targetAttempt: input.targetAttempt,
    binding: input.binding,
    conditions: rows.map((row) => row.condition),
    evidence: rows.map((row) => row.evidence),
    authorizations: [],
  });
}

function checkFact(
  input: RecordedChecksCompletionInput,
  declared: DeclaredCheck,
  saved: StoredRecordedCheck | undefined,
  item: StoredCheckItem,
): { condition: CompletionCondition; evidence: CompletionEvidence } {
  const policy = declared.completion;
  const id = `check:${declared.id}:${item.id}@${input.recordId ?? 'unbound'}`;
  const unknown = saved?.findings === undefined || item.outcome === 'not_checked';
  const originalState = itemState(unknown, item);
  const waiver = saved?.waiver;
  const applicable =
    waiver !== undefined &&
    saved?.waiverBinding !== undefined &&
    input.waiverApplicability?.has(waiver.id) === true;
  return {
    condition: {
      id,
      source: {
        kind: policy?.source ?? 'obligation',
        id: declared.id,
        revision: payloadDigest(saved ?? null),
      },
      owner: {
        level: input.level,
        recordId: input.recordId,
        capability: (input.permittedWork?.length ?? 0) > 0 ? 'scoped_revise' : 'person_correction',
      },
      transitions: [
        ...(policy?.transitions ?? [
          'record_submission',
          'approve_delivery',
          'close_phase',
          'approve_aggregate',
        ]),
      ],
      proof: policy?.proof ?? 'inspection',
      ...checkAdmissionOf(declared.mode),
      unknown: policy?.unknown ?? checkAdmissionOf(declared.mode).unknown,
      permittedWork: [...(input.permittedWork ?? [])],
      requiresInputIdentity: true,
    },
    evidence: {
      conditionId: id,
      sourceRecordId: input.recordId,
      receiptId: applicable ? waiver.evidenceId : null,
      state: applicable ? 'not_applicable' : originalState,
      attribution: 'none',
      reason: applicable
        ? `${declared.id} accepted for this exact candidate by ${waiver.by}: ${waiver.reason}`
        : itemReason(declared.id, unknown, item),
      ...(applicable
        ? { checkWaiver: { waiver, binding: saved.waiverBinding, originalState } }
        : {}),
      binding: input.binding,
    },
  };
}

function savedItems(
  saved: StoredRecordedCheck | undefined,
  id: string,
): readonly StoredCheckItem[] {
  const items = saved?.originalItems ?? saved?.items ?? [];
  if (items.length > 0) return items;
  let outcome: StoredCheckItem['outcome'] = 'not_checked';
  if (saved?.findings !== undefined) outcome = saved.findings.length > 0 ? 'flagged' : 'clear';
  return [{ kind: 'part', id, outcome }];
}
function itemState(unknown: boolean, item: StoredCheckItem): CompletionEvidence['state'] {
  if (unknown) return 'unavailable';
  return item.outcome === 'clear' ? 'proved' : 'failed';
}
function itemReason(checkId: string, unknown: boolean, item: StoredCheckItem): string {
  const codes = item.codes ?? [];
  const suffix = codes.length === 0 ? '' : ` (${codes.join(', ')})`;
  const outcome = unknown ? 'not checked' : item.outcome;
  return `${checkId}: ${outcome}${suffix}`;
}
