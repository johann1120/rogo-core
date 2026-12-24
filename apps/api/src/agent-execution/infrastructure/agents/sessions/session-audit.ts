// The session facts on the record (_plans/mvp-rework/01-session-resume.md, "Audit events"):
// `session.resumed` when a drive picks a session back up, `session.interrupted` when a drive of
// one stops because the process under it went away. Both land in `pnpm logs audit <crId>`, which
// filters on `subject.changeRequestId`: a step's session names its change request, record and
// seat; a hosted session names its owner.
//
// Emitting never fails the drive (`emitAudit` swallows its own errors).

import type { AuditSubject, SessionInterruptedPayload, SessionSeatFact } from '@rogo/audit-events';

import type { RunOwner } from '../../../../change-requests/core/domain/run-owner.js';
import { emitAudit } from '../../../../platform/core/ports/AuditEmitter.port.js';
import type { SessionSeat } from '../../../core/domain/session-anchor.js';

// A step's session: its change request, the drive's record, the activity, the phase and the
// panel member.
export function stepSubject(seat: SessionSeat, activityRecordId: string): AuditSubject {
  return {
    changeRequestId: seat.changeRequestId,
    activityRecordId,
    activityType: seat.activityType,
    ...(seat.phaseId !== null && { phaseId: seat.phaseId }),
    ...(seat.member !== null && { panel: { role: 'member' as const, key: seat.member } }),
  };
}

// A hosted session: a CR ticket's run names its change request and record, a feature's its owner.
export function ownerSubject(owner: RunOwner): AuditSubject {
  return owner.kind === 'activity'
    ? { changeRequestId: owner.changeRequestId, activityRecordId: owner.activityRecordId }
    : { ownerFeature: owner.feature, ownerId: owner.id };
}

export function seatFact(seat: SessionSeat): SessionSeatFact {
  return {
    stepId: seat.stepId,
    phaseId: seat.phaseId,
    cycle: seat.cycle,
    activityType: seat.activityType,
    member: seat.member,
  };
}

export interface SessionResumedFact {
  key: string;
  seat?: SessionSeat;
  providerSessionId: string;
  previousActivityRecordId: string | null;
  harness: string;
  model: string;
  fork: boolean;
  endReason?: string | null;
  trigger?: 'next_round';
  fromCycle?: number | null;
}

export function emitSessionResumed(subject: AuditSubject, fact: SessionResumedFact): void {
  const { seat, ...rest } = fact;
  emitAudit({
    type: 'session.resumed',
    subject,
    payload: { ...rest, ...(seat !== undefined && { seat: seatFact(seat) }) },
  });
}

export type SessionInterruptCause = SessionInterruptedPayload['cause'];

export interface SessionInterruptedFact {
  key: string;
  seat?: SessionSeat;
  cause: SessionInterruptCause;
  providerSessionId: string | null;
  activityRecordId?: string;
  submitted?: boolean;
  // The interrupting error's message chain, bounded by the caller (`session.interrupted`'s `reason`).
  reason?: string;
}

export function emitSessionInterrupted(subject: AuditSubject, fact: SessionInterruptedFact): void {
  const { seat, ...rest } = fact;
  emitAudit({
    type: 'session.interrupted',
    subject,
    payload: { ...rest, ...(seat !== undefined && { seat: seatFact(seat) }) },
  });
}
