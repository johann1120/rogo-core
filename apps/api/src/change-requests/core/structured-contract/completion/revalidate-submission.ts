// One completion pass over the accepted prepared candidate. Hosts neither retry nor alter it.
import type { CompletionHandoff } from '@rogo/api-schemas';
import { payloadDigest } from '../../../../shared/core/domain/content-digest.js';
import { assessCompletion } from '../../doer-reviewer/completion-assessment.js';
import { completionBindingOf } from '../../doer-reviewer/completion-facts.js';
import type {
  AcceptedCompletionInput,
  CompletionSubmissionResult,
  ObtainInput,
} from '../engine.js';
import { createValidationRecordStore, withCompletionUnavailable } from '../validation-record.js';
import { completionAssessmentRecorder } from './assessment-recorder.js';
import type {
  CompletionContext,
  CompletionFinding,
  CompletionWorkspace,
} from './completion-check.js';
import { completionLimits } from './completion-check.js';
import { completionContextOf } from './completion-context.js';
import { activityIoCompletionChecks } from './ready-for-review.js';
import { CompletionVerifier } from './verifier.js';

export async function completeAcceptedSubmission(
  input: ObtainInput,
  accepted: AcceptedCompletionInput,
  workspace: CompletionWorkspace | undefined,
  options: {
    fresh?: boolean;
    persistValidation?: (recordId: string, patch: Record<string, unknown>) => Promise<void>;
  } = {},
): Promise<CompletionSubmissionResult> {
  const saved = input.completion?.handoff;
  const modern = 'completionPolicy' in input.context;
  if (saved === undefined && (options.fresh !== true || !modern)) return {};
  const context = completionContextOf(input, {
    trigger: 'end_turn',
    limits: completionLimits({}),
    submitted: accepted.payload,
    gateContext: accepted.gateContext,
  });
  const level =
    ('completionInput' in input.context ? input.context.completionInput.level : undefined) ??
    saved?.assessment.unresolved[0]?.owner.level ??
    input.spec.contract.id;
  const recordId = 'activityRecordId' in input.context ? input.context.activityRecordId : null;
  const validation = createValidationRecordStore({
    activityRecordId: recordId,
    state: input.session.state,
    ...(recordId === null || options.persistValidation === undefined
      ? {}
      : {
          persist: (patch: Record<string, unknown>) =>
            options.persistValidation?.(recordId, patch) ?? Promise.resolve(),
        }),
  });
  const contract = input.spec.contract;
  const pure = new CompletionVerifier({
    activity: {
      ...(contract.completionChecks === undefined ? {} : { checks: contract.completionChecks }),
    },
  }).firstFinding(context);
  if (pure !== null) return retained(pure, saved, context, level);
  const ioChecks = activityIoCompletionChecks(contract, {
    validation,
    canAskPerson: false,
    recordAssessment: completionAssessmentRecorder({
      state: input.session.state,
      ...(recordId === null || options.persistValidation === undefined
        ? {}
        : {
            persist: (patch) => options.persistValidation?.(recordId, patch) ?? Promise.resolve(),
          }),
    }),
  });
  if (ioChecks.length === 0) return { completionRevalidated: true };
  if (workspace === undefined)
    return {
      completionHandoff:
        saved ??
        unavailableHandoff(
          context,
          'completion.workspace',
          'The completion workspace is unavailable',
          level,
        ),
    };
  const unavailable: string[] = [];
  const finding = await new CompletionVerifier({ activity: { ioChecks } }).finding(
    context,
    workspace,
    async (failure) => {
      unavailable.push(failure.reason);
      await validation.update((record) =>
        withCompletionUnavailable(record, {
          ...failure,
          disposition: 'execution_unavailable',
          trigger: 'end_turn',
          at: new Date().toISOString(),
        }),
      );
    },
  );
  if (finding !== null) return retained(finding, saved, context, level);
  if (unavailable.length > 0)
    return {
      completionHandoff:
        saved ?? unavailableHandoff(context, 'completion.execution', unavailable.join('; '), level),
    };
  return { completionRevalidated: true };
}

function retained(
  finding: CompletionFinding,
  saved: CompletionHandoff | undefined,
  context: CompletionContext,
  level: string,
): CompletionSubmissionResult {
  const handoff =
    finding.handoff ??
    finding.handoffOnRepeat ??
    (finding.assessment === undefined
      ? (saved ?? unavailableHandoff(context, finding.checkId, finding.message, level))
      : { kind: 'handoff_incomplete' as const, assessment: finding.assessment });
  return { completionHandoff: handoff, completionRevalidated: true };
}

/** No proof was returned. Keep that fact distinct from a demonstrated candidate defect. */
function unavailableHandoff(
  context: CompletionContext,
  checkId: string,
  reason: string,
  level: string,
): CompletionHandoff {
  const recordId = context.run.activityRecordId ?? null;
  const id = `verification.unavailable:${checkId}@${recordId ?? 'unbound'}`;
  const binding = completionBindingOf({
    generation: context.run.generation ?? null,
    conditionSetRevision: context.run.completionPolicy?.revision ?? null,
    deliveries: [
      ...(context.run.upstream ?? []),
      ...(recordId === null ? [] : [{ level, recordId }]),
    ],
    deliveryDigests: [
      ...(context.run.deliveryDigests ?? []),
      ...(recordId === null ? [] : [{ recordId, digest: payloadDigest(context.submitted) }]),
    ],
  });
  return {
    kind: 'handoff_incomplete',
    assessment: assessCompletion({
      transition: 'finish_attempt',
      targetAttempt: recordId,
      binding,
      conditions: [
        {
          id,
          source: {
            kind: 'verification',
            id: checkId,
            revision: context.run.completionPolicy?.revision ?? 'unbound',
          },
          owner: { level, recordId, capability: 'environment_recovery' },
          transitions: ['finish_attempt'],
          proof: 'execution',
          enforcement: 'mandatory',
          admission: 'existing',
          unknown: 'block',
          permittedWork: [],
        },
      ],
      evidence: [
        {
          conditionId: id,
          sourceRecordId: recordId,
          receiptId: null,
          state: 'unavailable',
          attribution: 'unknown',
          reason,
          binding,
        },
      ],
      authorizations: [],
    }),
  };
}
