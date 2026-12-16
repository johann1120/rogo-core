import { canonicalJson } from '../../../shared/core/domain/content-digest.js';
import type { SubjectRegistration } from '../../../shared/core/next-actions/ports.js';
import { sameSubmission } from '../../core/domain/cr-store/apply-submission.js';
import { CrChangeRefusedError } from '../../core/domain/cr-store/document.js';
import {
  availableSubmissionChecks,
  SUBMISSION_CHECK_CATALOG,
  type SubmissionCheckState,
  submissionCheckVersion,
} from '../../core/next-actions/submission-check.js';
import type { ICrEvidence } from '../../core/ports/CrEvidence.port.js';
import { getCrEvidence } from '../../core/ports/CrEvidence.port.js';
import { CrStaleVersionError, getCrStore, type ICrStore } from '../../core/ports/CrStore.port.js';

export function submissionCheckSubject(
  deps: { store?: () => ICrStore; evidence?: () => ICrEvidence } = {},
): SubjectRegistration<SubmissionCheckState> {
  const storeOf = deps.store ?? getCrStore;
  const evidenceOf = deps.evidence ?? getCrEvidence;
  const read = async (id: string) => {
    const store = storeOf();
    const attempt = await store.attempts.get(id);
    if (attempt === null) return null;
    const doc = await store.read(attempt.changeRequestId);
    const submission = doc?.view.submissionChecks?.find(
      (entry) => entry.recordId === id && entry.attemptNumber === attempt.attemptNumber,
    );
    if (doc === null || submission === undefined) return null;
    const state: SubmissionCheckState = {
      changeRequestId: attempt.changeRequestId,
      generation: doc.generation,
      submission,
    };
    return { state, version: submissionCheckVersion(state) };
  };
  return {
    type: 'submission_check',
    kinds: ['waive_check'],
    reader: { read },
    policy: (state) => (availableSubmissionChecks(state).length > 0 ? ['waive_check'] : []),
    catalog: SUBMISSION_CHECK_CATALOG,
    guards: [
      ({ caller }) =>
        caller.kind === 'person'
          ? null
          : { code: 'caller', reason: 'Only a person can accept this check’s finding.' },
    ],
    consequence: () => ({
      keeps: 'Keeps this submission and records the check as waived.',
      drops: null,
    }),
    auditSubject: async (id) => {
      const attempt = await storeOf().attempts.get(id);
      return attempt === null ? {} : { changeRequestId: attempt.changeRequestId };
    },
    executors: {
      waive_check: {
        async execute({ id, snapshot, args, caller, executionId }) {
          const now = await read(id);
          if (now?.version !== snapshot.version)
            return {
              status: 'refused',
              code: 'stale',
              reason: 'The submission or its checked facts changed.',
            };
          const parsed = SUBMISSION_CHECK_CATALOG['waive_check'];
          if (parsed?.mode !== 'command' || parsed.args === undefined)
            throw new Error('Missing waiver input schema');
          const input = parsed.args.schema.parse(args);
          const checkId = String(input['checkId']);
          const reason = String(input['reason']);
          if (!availableSubmissionChecks(now.state).includes(checkId))
            return {
              status: 'refused',
              code: 'rule',
              reason: 'This check is not available to waive.',
            };
          const store = storeOf();
          const crId = now.state.changeRequestId;
          const binding = now.state.submission;
          const saved = await evidenceOf().save({
            changeRequestId: crId,
            generation: now.state.generation,
            kind: 'check_waiver',
            key: `check-waiver:${executionId}`,
            payload: { ...binding, checkId, reason, by: caller.by },
          });
          try {
            const doc = await store.read(crId);
            const current = doc?.view.submissionChecks?.find((entry) => entry.recordId === id);
            if (doc === null || current === undefined || !sameSubmission(current, binding))
              return {
                status: 'refused',
                code: 'stale',
                reason: 'The submission changed while its decision was being saved.',
              };
            await store.apply(
              crId,
              {
                generation: doc.generation,
                version: doc.version,
                opId: `check-waiver-granted:${executionId}`,
              },
              {
                kind: 'checkWaiverGranted',
                binding: {
                  recordId: binding.recordId,
                  attemptNumber: binding.attemptNumber,
                  contractId: binding.contractId,
                  candidateDigest: binding.candidateDigest,
                  factsDigest: binding.factsDigest,
                },
                waiver: {
                  id: executionId,
                  checkId,
                  evidenceId: saved.id,
                  by: caller.by,
                  reason,
                  grantedAt: saved.createdAt,
                  consumedAt: null,
                },
              },
            );
          } catch (error) {
            if (error instanceof CrStaleVersionError || error instanceof CrChangeRefusedError)
              return {
                status: 'refused',
                code: 'stale',
                reason: 'The submission or its decision changed.',
              };
            throw error;
          }
          return {
            status: 'done',
            says: `${checkId} may be waived once on this exact submission.`,
            output: { evidenceId: saved.id, binding: canonicalJson(binding) },
          };
        },
        async effectOf({ id, executionId }) {
          const found = await read(id);
          return found?.state.submission.waivers.some((waiver) => waiver.id === executionId) ===
            true
            ? 'done'
            : 'not_done';
        },
      },
    },
  };
}
