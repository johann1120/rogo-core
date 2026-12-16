import { withProjectedParks } from './history.js';
// What happened after a park's Resume, as `resume_alone_passes`'s outcome label
// (_plans/jev/jev-pilots-implementation.md 4.3, source `outcome`): `yes` when the resumed step
// gets past the park, `no` when it parks again on the same (level, phase, stepIndex) first — a
// person's wait on the step is no such park, and never a park a Resume answers.
//
// Read from the change request's events as they come (the `rogo-decisions` consumer hands each
// one in): a park ended in a Resume when the first status change out of `blocked` after it
// carries the workflow's `RESUME_FROM_BLOCK_REASON` — a redo, an override, a pause or a cancel
// ends it otherwise, and labels nothing. The step got past when, after that Resume and before any
// later park, the run shows it: an activity starting at a later step of the park's level (a
// later phase, or a change request step after the phases, for a phase's park), the step's own
// activity completing (a step that is one activity), its phase completing, a park further on,
// or the change request completing. A Resume by anyone counts: the label is what happened, not
// who asked.
//
// Never throws.

import type { Logger } from 'pino';
import type { EventLogRow } from '../../../../shared/core/domain/event-log.js';
import { getEventLogRepository } from '../../../../shared/core/ports/EventLogRepository.port.js';
import type { DefinitionSnapshot } from '../../domain/definition-snapshot.js';
import { type LastPark, lastParkFromEvents, RESUME_FROM_BLOCK_REASON } from '../../domain/park.js';
import type { WorkflowEventType } from '../../domain/workflow.js';
import { getChangeRequestService } from '../../ports/ChangeRequestService.port.js';
import { labelDecision } from '../labels.js';

import { phasesStepIndex, stepIndexOfActivity, stepsAtLevel } from './actions.js';
import { RESUME_ALONE_PASSES } from './questions.js';
import { parkSubject } from './subject.js';

export type ResumeOutcome = 'passed' | 'parked_again';

// The events that can say a resumed step got past its park.
export const PROGRESS_EVENT_TYPES: readonly WorkflowEventType[] = [
  'cr.activity.started',
  'cr.activity.completed',
  'cr.phase.completed',
  'cr.workflow.completed',
];

const MAX_EVENTS = 100_000;

type Position = Pick<LastPark, 'phaseId' | 'stepIndex'>;

function isBefore(a: Date, b: Date): boolean {
  return a.getTime() < b.getTime();
}

// When a park was resumed: the first status change out of `blocked` after it, when that is a
// Resume. Null while it lasts, and when something else ended it.
export function resumedAt(park: LastPark, stateChanges: readonly EventLogRow[]): Date | null {
  const out = stateChanges
    .filter(
      (e) =>
        e.eventType === 'cr.state.changed' &&
        e.eventData['fromStatus'] === 'blocked' &&
        !isBefore(e.occurredAt, park.at),
    )
    .toSorted((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
    .at(0);
  return out?.eventData['reason'] === RESUME_FROM_BLOCK_REASON ? out.occurredAt : null;
}

function samePosition(a: Position, b: Position): boolean {
  return a.phaseId === b.phaseId && a.stepIndex === b.stepIndex;
}

export function phaseOf(changeRequestId: string, event: EventLogRow): string | null {
  const phaseId = event.eventData['phaseId'];
  if (typeof phaseId === 'string' && phaseId !== '') return phaseId;
  if (phaseId === null) return null;
  return event.entityId !== null && event.entityId !== changeRequestId ? event.entityId : null;
}

// Where in the run a step at (phase, stepIndex) sits, against the park's step: later or not.
function laterThan(
  park: Position,
  at: { phaseId: string | null; stepIndex: number | null },
  definition: DefinitionSnapshot,
): boolean {
  if (park.stepIndex === null || at.stepIndex === null) return false;
  if (park.phaseId === null) {
    if (at.phaseId === null) return at.stepIndex > park.stepIndex;
    // A step inside a phase runs in the change request's phases step.
    const phases = phasesStepIndex(definition.cr.steps);
    return phases !== null && phases > park.stepIndex;
  }
  if (at.phaseId === park.phaseId) return at.stepIndex > park.stepIndex;
  // Another phase, or the change request's steps after the phases: the park's phase is done.
  if (at.phaseId !== null) return true;
  const phases = phasesStepIndex(definition.cr.steps);
  return phases !== null && at.stepIndex > phases;
}

// Whether an event shows the run past a park's step.
export function isPastStep(
  changeRequestId: string,
  park: Position,
  event: EventLogRow,
  definition: DefinitionSnapshot,
): boolean {
  switch (event.eventType) {
    case 'cr.workflow.completed': {
      return true;
    }
    case 'cr.phase.completed': {
      return park.phaseId !== null && phaseOf(changeRequestId, event) === park.phaseId;
    }
    case 'cr.activity.started':
    case 'cr.activity.completed': {
      const activityType = event.eventData['activityType'];
      if (typeof activityType !== 'string') return false;
      const phaseId = phaseOf(changeRequestId, event);
      if (event.eventType === 'cr.activity.completed') {
        if (event.eventData['status'] !== 'success' || phaseId !== park.phaseId) return false;
        const step = stepsAtLevel(park, definition).find((s) => s.stepIndex === park.stepIndex);
        return step?.kind === 'activity' && step.activityType === activityType;
      }
      const steps = phaseId === null ? definition.cr.steps : definition.phase.steps;
      const stepIndex = stepIndexOfActivity(steps, activityType);
      return laterThan(park, { phaseId, stepIndex }, definition);
    }
    case 'cr.blocked': {
      const later = lastParkFromEvents(changeRequestId, [event]);
      return later !== null && laterThan(park, later, definition);
    }
    default: {
      return false;
    }
  }
}

// What a park's Resume led to, once the run says: from its status changes and the events after
// the Resume up to `until` (an event being consumed, or now), oldest first. Null until either.
export function resumeOutcome(
  changeRequestId: string,
  park: LastPark,
  events: readonly EventLogRow[],
  definition: DefinitionSnapshot,
): ResumeOutcome | null {
  const resumed = resumedAt(park, events);
  if (resumed === null) return null;
  const after = events
    .filter((e) => !isBefore(e.occurredAt, resumed) && e.eventType !== 'cr.state.changed')
    .toSorted((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  for (const event of after) {
    if (isPastStep(changeRequestId, park, event, definition)) return 'passed';
    // A person's wait on the step is no failure: the run is still on it.
    if (event.eventType === 'cr.blocked' && !isPersonsWait(event)) {
      const again = lastParkFromEvents(changeRequestId, [event]);
      return again !== null && samePosition(park, again) ? 'parked_again' : null;
    }
  }
  return null;
}

function isPersonsWait(event: EventLogRow): boolean {
  return event.eventData['blockKind'] === 'human';
}

export interface ParkOutcomesOptions {
  readonly logger: Logger;
}

// The consumer's half of the outcome labels: each event of a change request, looked at for the
// park before it.
export class ParkOutcomes {
  constructor(private readonly options: ParkOutcomesOptions) {}

  async observe(event: EventLogRow): Promise<void> {
    const parked = event.eventType === 'cr.blocked';
    if (!parked && !PROGRESS_EVENT_TYPES.includes(event.eventType)) return;
    try {
      await this.label(event, parked);
    } catch (error) {
      this.options.logger.warn(
        { changeRequestId: event.changeRequestId, eventType: event.eventType, err: error },
        'park_outcome.failed',
      );
    }
  }

  private async label(event: EventLogRow, parked: boolean): Promise<void> {
    const crId = event.changeRequestId;
    const log = getEventLogRepository();
    // The park before this event — the one whose Resume this event may answer — never the
    // event itself, archived already or not.
    const parkRows = await Promise.all(
      (['cr.blocked', 'cr.state.changed'] as const).map((type) =>
        log.findByCrAndType(crId, type, MAX_EVENTS),
      ),
    );
    const archivedParks = await withProjectedParks(parkRows.flat());
    const parks = archivedParks.filter((row) => row.eventType === 'cr.blocked');
    const own = event.eventId ?? null;
    // A person's wait is never triaged, and never what a Resume answers.
    const before = parks.filter(
      (e) =>
        e.id !== event.id &&
        (own === null || e.eventId !== own) &&
        !isPersonsWait(e) &&
        isBefore(e.occurredAt, event.occurredAt),
    );
    const park = lastParkFromEvents(crId, before);
    if (park?.eventId == null) return;
    const stateChanges = await log.findByCrAndType(crId, 'cr.state.changed', MAX_EVENTS);
    const resumed = resumedAt(park, stateChanges);
    if (resumed === null || !isBefore(resumed, event.occurredAt)) return;
    const recorded = await getChangeRequestService().readDefinition(crId);
    if (recorded === null) return;
    const definition = { cr: recorded.cr, phase: recorded.phase };

    let outcome: ResumeOutcome | null = null;
    if (isPastStep(crId, park, event, definition)) {
      outcome = 'passed';
    } else if (parked && !isPersonsWait(event)) {
      // Parked again: on the same step, unless the run got past it in between.
      const window = await Promise.all(
        PROGRESS_EVENT_TYPES.map((type) => log.findByCrAndType(crId, type, MAX_EVENTS)),
      );
      outcome = resumeOutcome(crId, park, [...stateChanges, ...window.flat(), event], definition);
    }
    if (outcome === null) return;
    const result = await labelDecision(
      { purpose: 'park_triage', subject: parkSubject(park.eventId) },
      RESUME_ALONE_PASSES,
      outcome === 'passed',
      'outcome',
      outcome === 'passed' ? 'outcome:resume-passed' : 'outcome:parked-again',
    );
    this.options.logger.debug(
      { changeRequestId: crId, parkEventId: park.eventId, outcome, result },
      'park_outcome.labelled',
    );
  }
}
