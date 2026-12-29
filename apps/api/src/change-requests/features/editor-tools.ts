import type { EditorTools } from '../../platform/core/agent-toolsets/EditorTools.port.js';
import { actorId } from '../../shared/core/domain/actor.js';
import { stepFilesOf } from '../core/deliverables/cr-documents.js';
import { redoRequestsOf } from './control.js';
import { customerReleasesOf, recordCustomerRelease } from './customer-releases.routes.js';
import { baselinesFor } from './run-baselines/run-baselines.routes.js';
import { reviewEvidenceOf } from './snapshot.js';

export const CHANGE_REQUEST_EDITOR_TOOLS = {
  customer_releases_read: {
    effect: 'read',
    description:
      'The commits of a repository recorded as released to its customer, newest first, with who recorded each.',
    run: (_by, { repositoryId }) => customerReleasesOf(repositoryId),
  },
  customer_release_record: {
    effect: 'act',
    description:
      'Record that a commit (`commit`, all 40 characters) of a repository is live for its customer: the change requests in it count as released. Recording it again changes nothing (`repeated: true`).',
    run: (by, { repositoryId, commit }) => recordCustomerRelease(repositoryId, commit, actorId(by)),
  },
  cr_review_evidence: {
    effect: 'read',
    description:
      'What the checks of one attempt (`activityRecordId`) gave its reviewer as evidence, as the page shows beside the attempt.',
    run: (_by, { changeRequestId, activityRecordId }) =>
      reviewEvidenceOf(changeRequestId, activityRecordId),
  },
  cr_step_files: {
    effect: 'read',
    description:
      'The files one step wrote (`stepKey`), or one attempt of it (`activityRecordId`). cr_documents reads one by its path.',
    run: (_by, { changeRequestId, stepKey, activityRecordId }) =>
      stepFilesOf(changeRequestId, stepKey, activityRecordId),
  },
  redo_history: {
    effect: 'read',
    description:
      'Every redo asked for on a change request, newest first: the step, who asked, the instructions, and what became of it.',
    run: async (_by, { changeRequestId }) => ({
      requests: await redoRequestsOf(changeRequestId),
    }),
  },
  run_baselines: {
    effect: 'read',
    description:
      'What each step usually costs, how long it takes and how many rounds it runs, over the runs started since `since` (left out, the last 30 days), across every customer.',
    run: (_by, { since }) => baselinesFor(since),
  },
} as const satisfies Partial<EditorTools>;
