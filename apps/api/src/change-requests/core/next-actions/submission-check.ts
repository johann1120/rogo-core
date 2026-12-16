import type { CrSubmissionChecks } from '@rogo/api-schemas';
import { z } from 'zod';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import type { ActionCatalog } from '../../../shared/core/next-actions/ports.js';

export interface SubmissionCheckState {
  changeRequestId: string;
  generation: number;
  submission: CrSubmissionChecks;
}
export function submissionCheckVersion(state: SubmissionCheckState): string {
  return sha256(canonicalJson(state));
}
export function availableSubmissionChecks(state: SubmissionCheckState): string[] {
  return state.submission.checkIds.filter(
    (id) => !state.submission.waivers.some((waiver) => waiver.checkId === id),
  );
}
export const SUBMISSION_CHECK_CATALOG: ActionCatalog<SubmissionCheckState> = {
  waive_check: {
    mode: 'command',
    personOnly: true,
    label: () => 'Accept as it stands',
    meaning: () =>
      'Accepts one named check’s finding on this exact submission, once. Changed work, changed checked facts and retries need a new decision.',
    args: {
      form: 'waive_check',
      schema: z.strictObject({
        checkId: z.string().min(1),
        reason: z.string().trim().min(1).max(4000),
      }),
      initial: (state) => ({
        checkId: availableSubmissionChecks(state)[0] ?? '',
        reason: '',
        checks: availableSubmissionChecks(state),
      }),
    },
  },
};
