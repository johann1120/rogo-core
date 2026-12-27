// Maps domain errors thrown from the CR routes into the HttpError shape
// the global errorMiddleware understands.

import { errorMessage } from '@rogo/api-schemas/primitives';
import {
  AlreadyStartedError,
  CrNotControllableError,
  CrNotStartableError,
  EventReplayWindowError,
  InteractiveTicketNotFoundError,
  NoIntakeResultError,
  NoOpenTicketError,
  SystemDownError,
  TicketAlreadyResolvedError,
  WorkflowAlreadyStartedError,
} from '../../shared/core/domain/errors.js';
import { HttpError } from '../../shared/features/_shared/httpErrors.js';
import { StartRefusedError } from '../../work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { FlowRefusedError } from '../core/doer-flows/shared/refused.js';
import { ReadRefusedError } from '../core/domain/read-refused.js';
import { AskTicketRefusedError } from '../core/human-loop/ticket-decision.js';
import {
  BaseConflictChangedError,
  ConflictDecisionRefusedError,
  ConflictNotFoundError,
  NotParkedOnBaseConflictError,
  ProposalNotFailedError,
  UndecidedConflictsError,
} from '../core/pipeline/base-conflict/index.js';
import { RedoPreviewChangedError } from '../core/pipeline/redo/errors.js';
import { ReleaseRefusedError } from '../core/pipeline/release-change-request.js';
import { RestartStrandedRefusedError } from '../core/pipeline/restart-stranded.js';
import { ParkedGateMovedError } from './override-review.js';

// The merge conflict tool's refusals (_plans/merge-conflict-with-main.md 4.1); null for any other.
function baseConflictHttpError(error: unknown): HttpError | null {
  if (error instanceof BaseConflictChangedError) {
    return new HttpError(409, 'BASE_CONFLICT_CHANGED', error.message, undefined, {
      retriable: false,
      remediation: 'read the merge conflict again (GET …/base-conflict), then decide or merge',
      cause: error,
    });
  }
  if (error instanceof NotParkedOnBaseConflictError) {
    return new HttpError(409, 'NO_OPEN_BASE_CONFLICT', error.message, undefined, {
      retriable: false,
      cause: error,
    });
  }
  if (error instanceof UndecidedConflictsError) {
    return new HttpError(
      409,
      'UNDECIDED',
      error.message,
      { undecided: error.undecided },
      { retriable: false, remediation: 'decide every conflict, then merge', cause: error },
    );
  }
  if (error instanceof ProposalNotFailedError) {
    return new HttpError(409, 'PROPOSAL_NOT_FAILED', error.message, undefined, {
      retriable: false,
      cause: error,
    });
  }
  if (error instanceof ConflictDecisionRefusedError) {
    return new HttpError(422, 'DECISION_REFUSED', error.message, undefined, {
      retriable: false,
      cause: error,
    });
  }
  if (error instanceof ConflictNotFoundError) {
    return new HttpError(404, 'NOT_FOUND', error.message, undefined, { cause: error });
  }
  return null;
}

// A start refused through the chain (stage 4, 7a: `readiness` says why), or by the start
// admission (_plans/functional-areas/functional-area-hierarchy.md, 5.3: held beside started work,
// `waitsFor` and `reason` say for what and why).
function startRefusedHttpError(error: StartRefusedError): HttpError {
  if (error.refusal === 'OVERLAP_HELD' || error.refusal === 'OVERLAP_WARNING') {
    return new HttpError(
      409,
      error.refusal,
      error.message,
      { waitsFor: error.waitsFor, reason: error.reason },
      {
        retriable: false,
        remediation:
          error.refusal === 'OVERLAP_WARNING'
            ? 'start it anyway ({ "anyway": true }), or wait for what it waits for'
            : 'let them run together (POST /api/dispatch/permissions), or wait for what it waits for',
        cause: error,
      },
    );
  }
  return new HttpError(
    409,
    error.refusal,
    error.message,
    { readiness: error.readiness },
    {
      retriable: false,
      ...(error.refusal === 'PREDECESSOR_ENDED' && {
        remediation: 'start it anyway ({ "anyway": true }), or cancel it',
      }),
      cause: error,
    },
  );
}

// The release from the stop point (_plans/mvp-rework/10-cr-orchestration.md): the start's shape.
function releaseRefusedHttpError(error: unknown): HttpError | null {
  if (!(error instanceof ReleaseRefusedError)) return null;
  const remediation =
    error.refusal === 'OVERLAP_WARNING'
      ? 'release it anyway ({ "anyway": true }), or wait for what it waits for'
      : 'let them run together (POST /api/dispatch/permissions), or wait for what it waits for';
  return new HttpError(
    409,
    error.refusal,
    error.message,
    { waitsFor: error.waitsFor, reason: error.reason },
    {
      retriable: false,
      ...((error.refusal === 'OVERLAP_WARNING' || error.refusal === 'OVERLAP_HELD') && {
        remediation,
      }),
      cause: error,
    },
  );
}

function flowRefusedHttpError(error: unknown): HttpError | null {
  if (!(error instanceof FlowRefusedError)) return null;
  return new HttpError(
    422,
    'ASSIGNMENT_REFUSED',
    error.message,
    { activityType: error.activityType },
    {
      retriable: false,
      remediation: 'change the assignment on the Activities page, then start again',
      cause: error,
    },
  );
}

export function toHttpError(error: unknown): HttpError {
  // A merge conflict with main, a refused release from the stop point (10), an ask, or a refused
  // restart of a stranded change request: their own shapes.
  const own =
    baseConflictHttpError(error) ??
    releaseRefusedHttpError(error) ??
    askTicketHttpError(error) ??
    restartRefusedHttpError(error) ??
    flowRefusedHttpError(error);
  if (own !== null) return own;
  // A read of the change request's work refused on its input (`core/domain/read-refused.ts`).
  if (error instanceof ReadRefusedError) {
    return new HttpError(error.statusCode, error.code, error.message, undefined, {
      retriable: false,
      cause: error,
    });
  }
  // Stage 4, 9a: what the redo replaces moved since the person looked; the
  // preview as it is now rides along, so the dialog shows it again.
  if (error instanceof RedoPreviewChangedError) {
    return new HttpError(
      409,
      'PREVIEW_CHANGED',
      error.message,
      { preview: error.preview },
      {
        retriable: false,
        remediation: 'show the new preview, then redo with its previewToken',
        cause: error,
      },
    );
  }
  // The agent interface's approved override named a gate the run is no longer parked on.
  if (error instanceof ParkedGateMovedError) {
    return new HttpError(409, 'STALE', error.message, undefined, {
      retriable: false,
      cause: error,
    });
  }
  if (error instanceof CrNotStartableError) {
    return new HttpError(409, 'CR_NOT_STARTABLE', error.message, undefined, { cause: error });
  }
  if (error instanceof StartRefusedError) return startRefusedHttpError(error);
  if (error instanceof AlreadyStartedError) {
    return new HttpError(409, 'ALREADY_STARTED', error.message, undefined, {
      retriable: false,
      cause: error,
    });
  }
  if (error instanceof NoIntakeResultError) {
    return new HttpError(409, 'NO_INTAKE_RESULT', error.message, undefined, { cause: error });
  }
  if (error instanceof CrNotControllableError) {
    return new HttpError(409, 'CR_NOT_CONTROLLABLE', error.message, undefined, { cause: error });
  }
  if (error instanceof WorkflowAlreadyStartedError) {
    return new HttpError(409, 'WORKFLOW_ALREADY_STARTED', error.message, undefined, {
      cause: error,
    });
  }
  if (error instanceof EventReplayWindowError) {
    return new HttpError(400, 'EVENT_REPLAY_WINDOW', error.message, undefined, { cause: error });
  }
  if (error instanceof InteractiveTicketNotFoundError || error instanceof NoOpenTicketError) {
    return new HttpError(404, 'NOT_FOUND', error.message, undefined, { cause: error });
  }
  if (error instanceof TicketAlreadyResolvedError) {
    return new HttpError(409, 'TICKET_ALREADY_RESOLVED', error.message, undefined, {
      cause: error,
    });
  }
  // system-processing-status Phase 4 — a blocking readiness check refused this
  // start. 503 with the failed check IDS, so the caller is told the name the
  // status endpoint and the banner use, not prose.
  if (error instanceof SystemDownError) {
    return new HttpError(error.statusCode, error.code, error.message, error.details, {
      retriable: error.retriable,
      remediation: error.remediation,
      cause: error,
    });
  }
  if (error instanceof HttpError) return error;
  const message = errorMessage(error);
  return new HttpError(500, 'INTERNAL_ERROR', message, undefined, { cause: error });
}

// A change request stranded on an older workflow version that cannot be restarted, and why.
function restartRefusedHttpError(error: unknown): HttpError | null {
  return error instanceof RestartStrandedRefusedError
    ? new HttpError(409, error.code, error.message, undefined, {
        retriable: false,
        remediation: error.remediation,
        cause: error,
      })
    : null;
}

// A run's ask of the person (05-asking-the-person): answered on the CR page, never decided.
function askTicketHttpError(error: unknown): HttpError | null {
  return error instanceof AskTicketRefusedError
    ? new HttpError(409, 'ASK_TICKET', error.message, undefined, { retriable: false, cause: error })
    : null;
}
