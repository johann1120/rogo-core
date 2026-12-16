// What the Run Recorder reads from Rogo's own tables, one narrow port per source
// (_plans/cr-retro/run-analysis-service.md, "SOLID, applied": interface segregation): an
// assembler depends on the one source it reads. One Prisma adapter implements them all.

import type {
  AttemptKey,
  AttemptRows,
  CrRows,
  JsonRow,
  ReviewRows,
  WorkflowEventRows,
} from '../domain/sources.js';

export interface AttemptSource {
  // Null when the record is gone (its CR was deleted).
  attempt(activityRecordId: string): Promise<AttemptRows | null>;
  attemptsOf(changeRequestId: string): Promise<AttemptKey[]>;
}

export interface ChangeRequestSource {
  // Null when the CR row is gone.
  changeRequest(changeRequestId: string): Promise<CrRows | null>;
  // `implementation_phases`, superseded ones included, with their `phase_changes`.
  phases(changeRequestId: string): Promise<JsonRow[]>;
  redoRequests(changeRequestId: string): Promise<JsonRow[]>;
}

export interface EventSource {
  events(changeRequestId: string): Promise<WorkflowEventRows>;
}

export interface IntakeSource {
  // The intake that made the CR, its proposals, questions, decisions and comments, its model
  // sessions and turns and its conversation events; null when the CR came from no intake.
  intakeOf(changeRequestId: string): Promise<JsonRow | null>;
}

export interface WorkSource {
  // Work item links, the CR's order, the Epic plan version, dispatch judgements and actions,
  // notifications.
  workOf(changeRequestId: string): Promise<JsonRow>;
}

export interface AskedSource {
  // The questions pipeline steps asked about runs during this CR, and their answers.
  askedDuring(changeRequestId: string): Promise<JsonRow[]>;
}

export interface ReviewSource {
  // The CR's review threads, by step id then thread id, and its review follow-ups, oldest first.
  reviewsOf(changeRequestId: string): Promise<ReviewRows>;
}

export interface FunctionalAreaListSource {
  // The CR's functional area list revisions (15-functional-domain-gates), oldest first.
  functionalAreaListOf(changeRequestId: string): Promise<JsonRow[]>;
}

export interface StepInSource {
  // The CR's step-ins (04-join-any-session), oldest first.
  stepInsOf(changeRequestId: string): Promise<JsonRow[]>;
}
