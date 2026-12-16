// Change request intake's refusals as HTTP answers
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4e, "API"),
// and the records as the routes return them.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { ConversationRefusedError } from '../../../agent-execution/core/ports/Conversations.port.js';
import { SystemDownError } from '../../../shared/core/domain/errors.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { ApproveIncompleteError, IntakeRefusedError } from '../../core/cr-intake/errors.js';
import {
  IntakeNotFoundError,
  IntakeOpenError,
  IntakeQuestionNotFoundError,
} from '../../core/cr-intake/ports/IntakeStore.port.js';
import type {
  CreatedChangeRequest,
  Intake,
  IntakeComment,
  IntakeDecision,
  IntakeQuestion,
  ProposalVersion,
} from '../../core/cr-intake/types.js';

export function toHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof IntakeRefusedError) {
    return new HttpError(error.status, error.code, error.message, error.details, { cause: error });
  }
  // The base conversation's own refusals (03, 1.2): a closed intake (`CLOSED`), an echo that did
  // not land (`ECHO_FAILED`), …
  if (error instanceof ConversationRefusedError) {
    return new HttpError(error.status, error.code, error.message, error.details, {
      retriable: error.status === 503,
      cause: error,
    });
  }
  if (error instanceof IntakeOpenError) {
    return new HttpError(
      409,
      'INTAKE_OPEN',
      error.message,
      {
        intake: error.open === null ? null : serialiseIntake(error.open),
      },
      { cause: error },
    );
  }
  if (error instanceof IntakeNotFoundError) {
    return new HttpError(404, 'INTAKE_NOT_FOUND', error.message, undefined, { cause: error });
  }
  if (error instanceof IntakeQuestionNotFoundError) {
    return new HttpError(
      422,
      'QUESTION_NOT_FOUND',
      error.message,
      {
        questionId: error.questionId,
      },
      { cause: error },
    );
  }
  // Approve stopped part-way: what it made before the failure, so the screen
  // can say it and approve again continues.
  if (error instanceof ApproveIncompleteError) {
    return new HttpError(
      502,
      'APPROVE_INCOMPLETE',
      error.message,
      { created: error.created },
      { cause: error },
    );
  }
  if (error instanceof SystemDownError) {
    return new HttpError(error.statusCode, error.code, error.message, error.details, {
      retriable: error.retriable,
      remediation: error.remediation,
      cause: error,
    });
  }
  const message = errorMessage(error);
  return new HttpError(500, 'INTERNAL_ERROR', message, undefined, { cause: error });
}

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

export function serialiseIntake(intake: Intake) {
  return {
    ...intake,
    workItemVersion: intake.workItemVersion.toISOString(),
    createdAt: intake.createdAt.toISOString(),
    updatedAt: intake.updatedAt.toISOString(),
    approvedAt: iso(intake.approvedAt),
  };
}

export function serialiseProposal(version: ProposalVersion) {
  return { ...version, createdAt: version.createdAt.toISOString() };
}

export function serialiseQuestion(question: IntakeQuestion) {
  return {
    ...question,
    answeredAt: iso(question.answeredAt),
    askedAt: question.askedAt.toISOString(),
    history: question.history.map((given) => ({
      ...given,
      answeredAt: given.answeredAt.toISOString(),
    })),
  };
}

// The revision a `D-shape` was based on is the gate's, not the page's.
export function serialiseDecision(
  decision: IntakeDecision,
): Omit<IntakeDecision, 'basedOnRevision'> {
  const view: Partial<IntakeDecision> & Omit<IntakeDecision, 'basedOnRevision'> = { ...decision };
  delete view.basedOnRevision;
  return view;
}

export function serialiseComment(comment: IntakeComment) {
  return { ...comment, createdAt: comment.createdAt.toISOString() };
}

export function serialiseCreated(created: CreatedChangeRequest) {
  return {
    ...created,
    startedAt: iso(created.startedAt),
    createdAt: iso(created.createdAt),
  };
}
