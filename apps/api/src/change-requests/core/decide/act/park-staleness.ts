// Whether a park is still the one to resume, read right before a Resume is sent: the change
// request still `blocked` on the same park (`LastPark.eventId`), and no redo pending or asked since
// it parked. Two senders read it, so the two agree: park triage's automatic Resume
// (`park-resume.ts`, step 6) and the Dispatcher's resume of an interrupted park
// (`dispatch/core/act.ts`, action 3; _plans/mvp-rework/01-session-resume.md, Decision 8), each with
// the ports it holds. Never throws: what cannot be re-read is not confirmed.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { currentParkOf } from '../../../../shared/core/domain/problem.js';
import type { LastPark } from '../../domain/park.js';
import type { IRedoRequests } from '../../ports/RedoRequests.port.js';
import type { IParkFacts } from '../ports/ParkFacts.port.js';

import { bounded } from './bounded.js';

export interface ParkStalenessDeps {
  readonly facts: Pick<IParkFacts, 'of'>;
  readonly redos: Pick<IRedoRequests, 'list'>;
  // Each read's bound.
  readonly timeoutMs: number;
}

// Why the park is over, or null while it is not.
export async function parkStaleness(
  changeRequestId: string,
  park: Pick<LastPark, 'eventId' | 'at'>,
  deps: ParkStalenessDeps,
): Promise<string | null> {
  try {
    const facts = await bounded(deps.facts.of(changeRequestId), deps.timeoutMs);
    if (facts === null) return 'the change request is gone';
    const { status } = facts.view;
    if (status !== 'blocked') return `the change request is ${status}, no longer blocked`;
    const current = currentParkOf(facts.view);
    if (current?.eventId !== park.eventId) return 'the change request is parked on another park';
    // A redo the workflow has not applied yet, or one asked since the park: its signal moves
    // nothing until the workflow acts on it, so the park still reads as current.
    const redos = await bounded(deps.redos.list(changeRequestId), deps.timeoutMs);
    const redo = redos.find(
      (r) =>
        (r.appliedAt === null && r.outcome === null) ||
        r.requestedAt.getTime() >= park.at.getTime(),
    );
    if (redo !== undefined) return `redo ${String(redo.number)} was asked since the park`;
    return null;
  } catch (error) {
    // What cannot be re-read is not confirmed: no Resume.
    return `the park could not be re-read: ${errorMessage(error)}`;
  }
}
