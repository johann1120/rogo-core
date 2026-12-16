// What change request intake refuses (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e), as DomainErrors the routes turn into HTTP answers. Each names
// the refusal a screen can act on.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { DomainError } from '../../../shared/core/domain/errors.js';

export type IntakeRefusalCode =
  // 404
  | 'WORK_ITEM_NOT_FOUND'
  | 'INTAKE_NOT_FOUND'
  // 422: not a thing intake shapes, or a request it cannot take
  | 'NOT_A_SOURCE'
  | 'USER_SESSION_NOT_ALLOWED'
  // Stage 4, 9b: a rework is an Epic's, says why, and has a plan to rework.
  | 'REWORK_NEEDS_EPIC'
  | 'REWORK_NEEDS_REASON'
  | 'REWORK_NEEDS_PLAN'
  | 'ANSWERS_INCOMPLETE'
  | 'QUESTION_NOT_ANSWERED'
  // 409: the records are not in a state that allows it
  | 'WORK_ITEM_CLOSED'
  | 'HAS_CHANGE_REQUEST'
  | 'NO_BATCH_WAITING'
  | 'NOT_SUBMITTED'
  | 'NOT_PROCEED'
  | 'IS_PROCEED'
  | 'NOT_NEEDS_EPIC'
  | 'NOT_AN_EPIC_YET'
  | 'STALE'
  | 'APPROVING'
  | 'WORK_ITEM_CHANGED'
  | 'ALREADY_APPROVED'
  | 'NO_AGENT'
  | 'NOT_HOSTED'
  | 'NOT_ITS_TURN'
  // _plans/intake-reruns-and-ask-about-intake.md: the owner wrote after the run that submitted the
  // version (1.7); a rerun asked while a run is live, or of an intake that cannot run again (2.4).
  | 'OWNER_WROTE'
  | 'RUN_LIVE'
  | 'NOT_RERUNNABLE'
  // Phase 3: the shape is the person's — an Epic's intake has none to decide, a closed or approving
  // one no longer takes it, and a proceed their Epic overrules is not approved.
  | 'SHAPE_SETTLED'
  | 'NOT_DECIDABLE'
  | 'OWNER_SHAPE_EPIC'
  // Phase 5: a restart of an intake another one of its work item already replaced.
  | 'SUPERSEDED';

const STATUS: Record<IntakeRefusalCode, number> = {
  WORK_ITEM_NOT_FOUND: 404,
  INTAKE_NOT_FOUND: 404,
  NOT_A_SOURCE: 422,
  USER_SESSION_NOT_ALLOWED: 422,
  REWORK_NEEDS_EPIC: 422,
  REWORK_NEEDS_REASON: 422,
  REWORK_NEEDS_PLAN: 409,
  ANSWERS_INCOMPLETE: 422,
  QUESTION_NOT_ANSWERED: 422,
  WORK_ITEM_CLOSED: 409,
  HAS_CHANGE_REQUEST: 409,
  NO_BATCH_WAITING: 409,
  NOT_SUBMITTED: 409,
  NOT_PROCEED: 409,
  IS_PROCEED: 409,
  NOT_NEEDS_EPIC: 409,
  NOT_AN_EPIC_YET: 409,
  STALE: 409,
  APPROVING: 409,
  WORK_ITEM_CHANGED: 409,
  ALREADY_APPROVED: 409,
  NO_AGENT: 409,
  NOT_HOSTED: 409,
  NOT_ITS_TURN: 409,
  OWNER_WROTE: 409,
  RUN_LIVE: 409,
  NOT_RERUNNABLE: 409,
  SHAPE_SETTLED: 422,
  NOT_DECIDABLE: 409,
  OWNER_SHAPE_EPIC: 409,
  SUPERSEDED: 409,
};

// Whether a refusal's code is one of intake's own (it came back through the base conversation).
const CODES: ReadonlySet<string> = new Set(Object.keys(STATUS));

export function isIntakeRefusalCode(code: string): code is IntakeRefusalCode {
  return CODES.has(code);
}

export class IntakeRefusedError extends DomainError {
  readonly status: number;

  constructor(
    readonly code: IntakeRefusalCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'IntakeRefusedError';
    // eslint-disable-next-line security/detect-object-injection -- `code` is IntakeRefusalCode, a closed union every key of STATUS covers
    this.status = STATUS[code];
  }
}

// Approve failed part-way: what it created before the failure, kept on the
// intake, and the cause. Approving again with the same version continues.
export class ApproveIncompleteError extends DomainError {
  constructor(
    readonly created: { key: string; changeRequestId: string }[],
    override readonly cause: unknown,
  ) {
    super(
      `approve stopped after creating ${String(created.length)} change request(s): ${errorMessage(
        cause,
      )} — approve again to continue`,
    );
    this.name = 'ApproveIncompleteError';
  }
}
