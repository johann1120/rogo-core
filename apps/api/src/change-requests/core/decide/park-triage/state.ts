// Which parks are triaged, and the state each is asked about
// (_plans/jev/jev-pilots-implementation.md 4.1). Pure: the facts in, the park or why it is not
// triaged out, then the state, filtered in code to what the questions need.
//
// Which parks: the change request's current park (`currentParkOf`, as the page reads it), named
// by its event id. Not a person's wait (`blockKind: 'human'`: the ticket is the way forward), and
// not a merge conflict with the target branch (its reason holds `BASE_CONFLICT_REASON`, as the
// in-flight `base-conflict` rule matches it): its way out is the merge-conflict tool, Redo… or
// Cancel, and Claude already proposes per conflict, so a suggestion would compete with its panel.
// A gate park is told apart by the gate its `cr.blocked` names.
//
// The state: the reason's tail; where it parked (level, phase, step, its activity or the gate's
// producer); a gate's last rejection items, through `rejectingReviews`, each list opening with its
// summary; the brief's title and goal; the last turns' tail when agent content is captured.

import { tail, truncate } from '@rogo/api-schemas/primitives';
import {
  currentParkOf,
  problemOf,
  rejectingReviews,
} from '../../../../shared/core/domain/problem.js';
import { BASE_CONFLICT_REASON } from '../../domain/base-conflict.js';
import type { LastPark } from '../../domain/park.js';
import type { WorkflowStepRow } from '../../domain/workflow.js';
import type { ParkFacts, ParkFactsPhase } from '../ports/ParkFacts.port.js';
import type { DecisionQuestion, DecisionState } from '../types.js';

import { legalActions, type ParkAction, stepsAtLevel, stepWords } from './actions.js';
import { parkQuestions } from './questions.js';

export type ParkSkip =
  // The change request is not blocked, or never parked, or its last park is over.
  | 'no_current_park'
  // The park asked about is not the current one: a later park, or one already cleared.
  | 'not_current'
  // The park's `cr.blocked` was archived without a workflow event id: nothing to key a row by.
  | 'no_event_id'
  | 'human_wait'
  | 'merge_conflict'
  // The change request has no frozen definition: no legal action can be computed.
  | 'no_definition';

export interface TriagedPark {
  readonly park: LastPark & { readonly eventId: string };
  readonly level: 'cr' | 'phase';
  readonly phase: ParkFactsPhase | null;
  // The parked step at its level; null when the definition does not hold it.
  readonly step: WorkflowStepRow | null;
  readonly gatePark: boolean;
  readonly actions: readonly ParkAction[];
  // The record the park is about, as the page's problem names it.
  readonly activityRecordId: string | null;
}

// The park to triage, or why there is none. `eventId`: the park a `cr.blocked` named; absent,
// whatever park is current (the backstop).
export function parkToTriage(
  facts: ParkFacts,
  eventId?: string,
): TriagedPark | { readonly skip: ParkSkip } {
  const park = currentParkOf(facts.view);
  if (park === null) return { skip: 'no_current_park' };
  if (eventId !== undefined && park.eventId !== eventId) return { skip: 'not_current' };
  const parkEventId = park.eventId;
  if (parkEventId === null) return { skip: 'no_event_id' };
  if (park.blockKind === 'human') return { skip: 'human_wait' };
  if (park.reason?.includes(BASE_CONFLICT_REASON) === true) return { skip: 'merge_conflict' };
  if (facts.definition === null) return { skip: 'no_definition' };
  const steps = stepsAtLevel(park, facts.definition);
  const current = facts.view.state.park;
  if (current === null) return { skip: 'no_current_park' };
  const problem = problemOf({
    view: facts.view,
    records: facts.records,
    // A merge-conflict park is never triaged (above): no open conflict is read.
    baseConflict: null,
  });
  return {
    park: { ...park, eventId: parkEventId },
    level: park.phaseId === null ? 'cr' : 'phase',
    phase: facts.phases.find((p) => p.id === park.phaseId) ?? null,
    step: steps.find((s) => s.stepIndex === park.stepIndex) ?? null,
    gatePark: park.gate !== null,
    actions: legalActions(park, steps, {
      changeRequestId: facts.view.state.crId,
      generation: facts.view.state.generation,
      park: current,
      gate:
        park.gate === null || park.stepIndex === null
          ? null
          : {
              producer: park.gate.producer,
              phaseId: park.phaseId,
              stepIndex: park.stepIndex,
              closer: park.gate.closer !== undefined,
            },
      redo:
        park.stepIndex === null
          ? null
          : {
              activityType: park.activityType ?? park.gate?.producer ?? '',
              phaseId: park.phaseId,
              label: 'the step',
              drops: null,
            },
      stepInId: facts.view.steppedIn?.stepInId ?? null,
      paused: facts.view.isPaused,
    }),
    activityRecordId: problem?.activityRecordId ?? null,
  };
}

// How much of each field is sent: the caps in decide() bound the whole request; these keep a
// long brief or a long reason from crowding out the rest.
const REASON_TAIL_CHARS = 2000;
const GOAL_CHARS = 1500;
const TURN_TAIL_CHARS = 800;
const REJECTION_CHARS = 3000;

function whereWords(triaged: TriagedPark): string {
  const { park, phase, step } = triaged;
  const phaseName = phase === null ? '(unknown)' : `${String(phase.number)} "${phase.name}"`;
  const level = triaged.level === 'cr' ? 'the change request’s own steps' : `phase ${phaseName}`;
  const at = park.stepIndex === null ? 'an unknown step' : `step ${String(park.stepIndex)}`;
  const what = step === null ? (park.activityType ?? 'unknown') : stepWords(step);
  return `In ${level}, ${at}: ${what}.`;
}

function kindWords(triaged: TriagedPark): string {
  if (!triaged.gatePark) {
    const activity = triaged.park.activityType;
    return activity === null ? 'The step failed.' : `The step failed while running ${activity}.`;
  }
  const closer = triaged.park.gate?.closer;
  if (closer !== undefined) {
    const blocked = closer.steps.map((s) => `${s.step}: ${s.note ?? ''}`).join('; ');
    return closer.statusesReadable
      ? `Phase completion stopped with blocked steps: ${blocked}. A person may accept those steps or redo the developer.`
      : 'Phase completion stopped because the developer step statuses are unreadable. A person may accept this explicitly or redo the developer.';
  }
  const producer = triaged.park.gate?.producer ?? 'its producer';
  return triaged.park.ranOutOfCycles
    ? `A review gate of ${producer}'s work ran out of revise cycles with its reviewers' rejections outstanding.`
    : `A review gate of ${producer}'s work stopped before it ran out of cycles: its producer or a reviewer failed.`;
}

function rejectionWords(facts: ParkFacts, triaged: TriagedPark): string | null {
  if (!triaged.gatePark || facts.definition === null) return null;
  const reviews = rejectingReviews(
    {
      view: facts.view,
      records: facts.records,
    },
    triaged.park,
  );
  if (reviews.length === 0) return null;
  const text = reviews
    .map(
      (review) =>
        `${review.activityType} sent it back:\n${review.lists
          .map((list) => list.map((item, i) => (i === 0 ? `- ${item}` : `  - ${item}`)).join('\n'))
          .join('\n')}`,
    )
    .join('\n\n');
  return truncate(text, REJECTION_CHARS);
}

export interface ParkRequest {
  readonly state: DecisionState;
  readonly questions: readonly DecisionQuestion[];
}

export function parkRequest(
  facts: ParkFacts,
  triaged: TriagedPark,
  lastTurns: readonly string[],
): ParkRequest {
  const state: Record<string, string> = {
    park_reason: tail(triaged.park.reason ?? '(no reason recorded)', REASON_TAIL_CHARS),
    where: whereWords(triaged),
    park_kind: kindWords(triaged),
  };
  const rejections = rejectionWords(facts, triaged);
  if (rejections !== null) state['rejections'] = rejections;
  state['brief_title'] = facts.changeRequest.title;
  const goal = facts.changeRequest.requirements?.trim() ?? '';
  if (goal !== '') state['brief_goal'] = truncate(goal, GOAL_CHARS);
  if (lastTurns.length > 0) {
    state['last_turns'] = lastTurns.map((t) => tail(t, TURN_TAIL_CHARS)).join('\n---\n');
  }
  return { state, questions: parkQuestions(triaged.actions, triaged.gatePark) };
}
