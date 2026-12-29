// A proposed work item's refusals as HTTP (_plans/cr-retro/bots-work-items-messaging-routines.md,
// 1.4, 1.5): one table for the people's routes (`features/work-items/proposals.routes.ts`) and the
// bots' tools (`features/bot-tools/proposals.ts`), which may not import each other. A problem with
// the draft is `WorkItemProblemsError`, read by its name here for the same reason.

import {
  type ProposalRefusal,
  ProposalRefusedError,
} from '../../../work-tracking/core/ports/WorkItemProposals.port.js';

import { HttpError } from './httpErrors.js';

const STATUS: Record<ProposalRefusal, number> = {
  NOT_FOUND: 404,
  NO_PROPOSALS_CUSTOMER: 403,
  OUTSIDE_CUSTOMER: 403,
  DECLINED: 409,
  ALREADY_ACCEPTED: 409,
  NOT_PENDING: 409,
  NOT_DECLINED: 409,
  FILES_GONE: 409,
  NOT_ACCEPTED: 409,
};

// The HttpError for a proposal's refusal or its draft's problems; null for anything else.
export function proposalHttpError(error: unknown): HttpError | null {
  if (error instanceof ProposalRefusedError) {
    return new HttpError(STATUS[error.refusal], error.refusal, error.message, undefined, {
      retriable: false,
      cause: error,
    });
  }
  const problems = (error as { problems?: unknown; name?: unknown } | null) ?? {};
  if (problems.name === 'WorkItemProblemsError' && Array.isArray(problems.problems)) {
    return new HttpError(422, 'VALIDATION_FAILED', 'The work item is not valid.', {
      problems: problems.problems,
    });
  }
  return null;
}

export async function orProposalHttp<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw proposalHttpError(error) ?? error;
  }
}
