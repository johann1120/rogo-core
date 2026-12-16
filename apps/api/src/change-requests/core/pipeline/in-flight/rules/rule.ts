// What every attention rule reads and answers
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a "The states, and
// the rules that decide them"). A rule is a pure function of one change
// request's facts and the time: it returns the state, its attention and since
// when, or nothing, and the first rule that answers wins (`./index.ts`).

import type { Attention, CrStatus, InFlightState } from '@rogo/api-schemas';
import type { WorkflowHealth } from '../../../../../shared/core/ports/WorkflowEngine.port.js';
import type { LastPark } from '../../../domain/park.js';
import type { CurrentStep } from '../current-step.js';
import type { ChangeRequestFacts } from '../facts.js';

export interface RuleThresholds {
  // A running agent step with no progress for this long is quiet.
  quietAfterMs: number;
  // A scheduled step no worker started for this long was not picked up.
  notPickedUpAfterMs: number;
  // A pause older than this is listed under Stuck.
  waitOverdueMs: number;
}

export interface RuleFacts {
  cr: ChangeRequestFacts;
  now: Date;
  step: CurrentStep;
  // Its last park, read from `parks`.
  park: LastPark | null;
  // Temporal's view of its workflow; null when it was not asked (a draft, a
  // closed CR, or Temporal unreachable).
  health: WorkflowHealth | null;
  // The failing system status check that holds running work, or null.
  holdingCheck: string | null;
  // Display names by activity type.
  names: ReadonlyMap<string, string>;
  thresholds: RuleThresholds;
}

export interface RuleOutcome {
  state: InFlightState;
  attention: Attention | null;
  // When it entered this state at this step.
  since: Date;
}

export type Rule = (facts: RuleFacts) => RuleOutcome | null;

// A step of the line is running (not a draft, not stopped, not closed). A
// blocked or paused CR says how it is, not that it runs.
const RUNNING: ReadonlySet<CrStatus> = new Set<CrStatus>([
  'requirements',
  'design',
  'design_review',
  'planning',
  'plan_review',
  'implementation',
  'final_review',
]);

export function isRunning(status: CrStatus): boolean {
  return RUNNING.has(status);
}

// When it came to the step it is at: its first record's start, or the last
// park's when it was resumed since. Falls back to its own start.
export function stepSince(facts: RuleFacts): Date {
  const { step, park, cr } = facts;
  const resumed = park === null ? undefined : step.records.find((r) => r.startedAt >= park.at);
  return resumed?.startedAt ?? step.records.at(0)?.startedAt ?? cr.startedAt ?? cr.createdAt;
}
