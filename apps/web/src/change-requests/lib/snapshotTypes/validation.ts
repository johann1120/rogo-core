// What the server saw happen to a doer's answers inside its own session
// (in-session-doer-validation 5.6, 11.0) — mirrors of the api's
// `structured-contract/validation-record.ts`, read off a record's
// `outputData`, never validated here (`lib/validationRecord.ts` reads them
// defensively). Two keys on the output:
//   - `validationRecord` — the raw record, kept on the draft: every round of
//     the independent obligation judge, the doer's replies to it, the
//     ready-for-review turns' questions, every follow-up a bound dropped;
//   - `validation` — the delivery's merged view: per `must` answered holds,
//     the judge's latest call on THAT answer (an earlier answer's call is not
//     trusted), with the ready turns and the drops.
// A record stored before either existed carries neither.
//
// A doer's revise (obligation-list-review-and-scoped-revision 3.3) starts its
// record from its base's calls: each such entry, reply and delivered
// judgement says so in `carriedFrom` — the record whose run made the call.

import type { ObligationLevel } from '@rogo/api-schemas';

// What one round says of one answer: the judge's call, no call
// (`not_checked`, `reason` says why), or a call a follow-up bound kept from
// the doer (`dropped`, the call kept in `call`).
export type JudgeResult = 'supports' | 'contradicts' | 'unsupported' | 'not_checked' | 'dropped';

export type JudgeCall = 'supports' | 'contradicts' | 'unsupported';

export interface JudgedEntryWire {
  round: number;
  obligationId: string;
  documentId: string;
  level: ObligationLevel;
  locator: string;
  workDigest: string;
  excerptDigest?: string;
  result: JudgeResult;
  call?: JudgeCall;
  sentence?: string;
  quote?: string;
  // `<route>/<model>` and family of the model that judged.
  model?: string;
  family?: string;
  // A `not_checked` answer's reason; a `dropped` one's bound.
  reason?: string;
  // A `not_checked` answer's why, when the judge failed: what was wrong with
  // its reply (`detail`) and the reply itself (`evidence`, bounded and
  // secret-scrubbed; run-logging-and-error-handling 2.3).
  detail?: string;
  evidence?: string;
  at: string;
  // A revise carried this call from its base: the record whose run made it.
  carriedFrom?: string;
}

export interface JudgeRoundWire {
  round: number;
  startedAt: string;
  // Absent: the round never finished (closed `not_checked` before delivery).
  finishedAt?: string;
  calls: number;
  // The answers the round asked about.
  asked: {
    obligationId: string;
    documentId: string;
    level: ObligationLevel;
    locator: string;
    workDigest: string;
  }[];
  // Its contradicts / unsupported calls told to the doer, or dropped at a
  // bound. Absent: nothing to tell.
  exchange?: 'sent' | 'dropped';
}

// The doer's `judgeReply` to one round's call on one answer.
export interface JudgeReplyWire {
  obligationId: string;
  round: number;
  workDigest: string;
  reply: string;
  at: string;
  // A reply to a call a revise carried, from the record whose run made it.
  carriedFrom?: string;
}

// One question a ready-for-review turn issued.
export interface IssuedQuestionWire {
  ref: string;
  obligationId?: string;
  level?: ObligationLevel;
  subject?: string;
}

export interface ReadyCheckTurnWire {
  issuedAt: string;
  questions: IssuedQuestionWire[];
}

export interface DroppedFollowUpWire {
  checkId: string;
  bound: 'host' | 'runner';
  trigger: string;
  at: string;
}

export interface ValidationRecordWire {
  version: 1;
  activityRecordId: string | null;
  judge: {
    rounds: JudgeRoundWire[];
    results: JudgedEntryWire[];
    replies: JudgeReplyWire[];
  };
  readyCheck: ReadyCheckTurnWire[];
  droppedFollowUps: DroppedFollowUpWire[];
  selfReview?: { askedAt: string };
}

// The judge's latest call on one delivered answer, the doer's reply beside it.
export interface DeliveredJudgementWire {
  obligationId: string;
  documentId: string;
  level: ObligationLevel;
  locator: string;
  workDigest: string;
  result: JudgeResult;
  call?: JudgeCall;
  sentence?: string;
  quote?: string;
  model?: string;
  family?: string;
  round?: number;
  reason?: string;
  reply?: string;
  // The call was carried from this record's run (a revise): judged there, on this answer.
  carriedFrom?: string;
}

export interface DeliveredValidationWire {
  version: 1;
  // Present for a contract the judge reads, or once any round ran.
  judge?: {
    rounds: number;
    calls: number;
    answers: DeliveredJudgementWire[];
  };
  readyCheck: ReadyCheckTurnWire[];
  droppedFollowUps: DroppedFollowUpWire[];
}
