// The operations a park's executors send through (_plans/next-actions.md 4.1): the ones its routes
// call today, behind one port, so the contract spec fakes them and the routes and the executors
// share them — neither calls the other. Each answers `done`, or a refusal with the operation's own
// sentence; none throws for a refusal.

import type { CrFindingDecision } from '@rogo/api-schemas';
import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';
import type { RecordedActor } from '../../../shared/core/domain/actor.js';

export type ParkControlOutcome =
  | { status: 'done'; says: string; output?: unknown }
  | { status: 'refused'; reason: string };

export interface ParkActContext {
  by: RecordedActor;
  audit?: ActionAuditContext;
}

export interface ParkControl {
  decideFinding(
    changeRequestId: string,
    answer: CrFindingDecision,
    expected: { generation: number; parkId: string; executionId: string },
    context: ParkActContext,
  ): Promise<ParkControlOutcome>;
  findingEffect(changeRequestId: string, executionId: string): Promise<'done' | 'not_done'>;
  // The version the change request's park is at now (`parkVersionOf`); null when it has none.
  currentVersion(changeRequestId: string): Promise<string | null>;
  // The resume is delivered under a source of the execution's own, so a repeat after a cut-off
  // finds it (`resumeEffect`) instead of sending again.
  resume(
    changeRequestId: string,
    executionId: string,
    context: ParkActContext,
  ): Promise<ParkControlOutcome>;
  resumeEffect(changeRequestId: string, executionId: string): Promise<'done' | 'not_done'>;
  override(
    changeRequestId: string,
    reason: string,
    expected: { stepIndex: number; phaseId: string | null } | null,
    context: ParkActContext,
  ): Promise<ParkControlOutcome>;
  grantRounds(
    changeRequestId: string,
    grant: {
      budget: 'review' | 'checks';
      rounds: number;
      expected: { generation: number; parkId: string; stepKey: string; cycle: number };
    },
    context: ParkActContext,
  ): Promise<ParkControlOutcome>;
  carryOn(stepInId: string, context: ParkActContext): Promise<ParkControlOutcome>;
  redo(
    changeRequestId: string,
    input: {
      activityType: string;
      phaseId?: string;
      instructions?: string;
      updateBase?: boolean;
    },
    context: ParkActContext,
  ): Promise<ParkControlOutcome>;
  release(
    changeRequestId: string,
    acknowledged: boolean,
    context: ParkActContext,
  ): Promise<ParkControlOutcome>;
}
