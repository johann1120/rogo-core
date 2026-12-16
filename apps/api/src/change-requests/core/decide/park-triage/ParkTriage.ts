// Park triage, advisory (_plans/jev/jev-pilots-implementation.md 4.1, 4.2): a parked change
// request's current park asked `park_triage`'s questions once, by its event id, and the CR page
// shown the suggestion (4.4, 4.5) — never followed.
//
// One park, in order:
//   1. Its facts (`IParkFacts`), with the `cr.blocked` that announced it folded in when the event
//      log has not archived it yet (the archiver is another consumer group).
//   2. Whether it is triaged and what may be done there (`parkToTriage`): its current park, not a
//      person's wait, not a merge conflict; the legal actions.
//   3. Its state (`parkRequest`) and `decide('park_triage', …)` on subject `park:<eventId>`.
//      `onParked` resolves once the row is claimed `pending` — the consumer acks then, so a
//      person acting while the model answers finds the row — and the answer comes in behind.
//   4. When the row completes, the change request is bumped, so its page reads the suggestion.
//   5. The answer considered for one automatic Resume (`considerParkResume`, 7.2): built and left
//      off — with `park_triage` not listed in ROGO_DECIDE_ACT it reads nothing and does nothing.
//
// The backstop: every blocked change request whose current park has no row is triaged at the
// consumer's start — the stream loop never reclaims a message it failed on, and a park can come
// before the group exists.
//
// Never throws: a triage is bookkeeping beside a park, and a park never waits for it.

import type { Logger } from 'pino';

import { withRunContext } from '../../../../run-context.js';
import type { EventLogRow } from '../../../../shared/core/domain/event-log.js';
import { getCrChangeNotifier } from '../../ports/CrChangeNotifier.port.js';
import { considerParkResume } from '../act/park-resume.js';
import { type DecideResult, startDecide } from '../decide.js';
import { getDecisionLog } from '../ports/DecisionLog.port.js';
import { getParkFacts, type ParkFacts } from '../ports/ParkFacts.port.js';
import { eventParkSchema } from './history.js';
import { NEXT_ACTION } from './questions.js';
import { parkRequest, parkToTriage, type TriagedPark } from './state.js';
import { parkSubject } from './subject.js';

// The turns of the parked record put in the state, when their text is kept.
const LAST_TURNS = 3;

export interface ParkTriageOptions {
  readonly logger: Logger;
  // CAPTURE_AGENT_CONTENT: the last turns' text is read into the state only then.
  readonly captureContent: boolean;
}

export type TriageOutcome =
  | { readonly triaged: true; readonly eventId: string }
  | { readonly triaged: false; readonly why: string };

export class ParkTriage {
  private readonly answering = new Set<Promise<void>>();

  constructor(private readonly options: ParkTriageOptions) {}

  // A `cr.blocked` event, as the event log keeps it. Resolves once its row is claimed (or once it
  // is known none will be): the answer is asked for behind it. In the change request's frame
  // (run-logging 8.3), which the answer and the auto-resume behind it keep.
  onParked(event: EventLogRow): Promise<TriageOutcome> {
    return withRunContext({ changeRequestId: event.changeRequestId }, () => this.parked(event));
  }

  private async parked(event: EventLogRow): Promise<TriageOutcome> {
    if (event.eventType !== 'cr.blocked' && event.eventType !== 'cr.state.changed')
      return { triaged: false, why: 'not a park' };
    const projected =
      event.eventType === 'cr.state.changed'
        ? eventParkSchema.safeParse(event.eventData['park'])
        : null;
    if (projected !== null && !projected.success) return { triaged: false, why: 'not a park' };
    const eventId = projected?.success === true ? projected.data.id : (event.eventId ?? null);
    if (eventId === null) return { triaged: false, why: 'no_event_id' };
    try {
      const facts = await getParkFacts().of(event.changeRequestId);
      if (facts === null) return { triaged: false, why: 'no change request' };
      return await this.triage(withEvent(facts, event), eventId);
    } catch (error) {
      this.options.logger.warn({ eventId, err: error }, 'park_triage.failed');
      return { triaged: false, why: 'failed' };
    }
  }

  // Every blocked change request whose current park has no row, one at a time. How many were
  // asked — on a box with no route to the model each abstains `no_route` and writes no row, so
  // the same park is asked again at the next start, at no cost.
  async backstop(): Promise<number> {
    let asked = 0;
    try {
      for (const changeRequestId of await getParkFacts().blocked()) {
        const outcome = await this.triageCurrent(changeRequestId);
        if (outcome.triaged) asked += 1;
      }
    } catch (error) {
      this.options.logger.warn({ err: error }, 'park_triage.backstop.failed');
    }
    this.options.logger.info({ asked }, 'park_triage.backstop.done');
    return asked;
  }

  // Whatever is still being answered, settled: for a spec and for shutdown.
  async settled(): Promise<void> {
    while (this.answering.size > 0) await Promise.all(this.answering);
  }

  private triageCurrent(changeRequestId: string): Promise<TriageOutcome> {
    return withRunContext({ changeRequestId }, () => this.triageCurrentIn(changeRequestId));
  }

  private async triageCurrentIn(changeRequestId: string): Promise<TriageOutcome> {
    try {
      const facts = await getParkFacts().of(changeRequestId);
      if (facts === null) return { triaged: false, why: 'no change request' };
      return await this.triage(facts, undefined, { skipAsked: true });
    } catch (error) {
      this.options.logger.warn({ err: error }, 'park_triage.failed');
      return { triaged: false, why: 'failed' };
    }
  }

  // The parked record's last turns, when their text is kept. A help, not a need: a read that
  // fails leaves them out.
  private async lastTurnsOf(activityRecordId: string | null): Promise<string[]> {
    if (!this.options.captureContent || activityRecordId === null) return [];
    try {
      return await getParkFacts().lastTurns(activityRecordId, LAST_TURNS);
    } catch (error) {
      this.options.logger.warn({ activityRecordId, err: error }, 'park_triage.turns.failed');
      return [];
    }
  }

  private async triage(
    facts: ParkFacts,
    eventId: string | undefined,
    options: { skipAsked?: boolean } = {},
  ): Promise<TriageOutcome> {
    const cr = facts.changeRequest;
    const found = parkToTriage(facts, eventId);
    if ('skip' in found) {
      this.options.logger.debug({ eventId, skip: found.skip }, 'park_triage.skipped');
      return { triaged: false, why: found.skip };
    }
    const subject = parkSubject(found.park.eventId);
    if (options.skipAsked === true) {
      const asked = await getDecisionLog().bySubject('park_triage', subject);
      if (asked !== null) return { triaged: false, why: 'asked' };
    }
    const lastTurns = await this.lastTurnsOf(found.activityRecordId);
    const request = parkRequest(facts, found, lastTurns);
    const run = startDecide('park_triage', {
      state: request.state,
      questions: request.questions,
      subject,
      scope: { ...facts.scope, changeRequestId: cr.id },
      correlationId: correlationOf(facts, found.park.eventId),
    });
    await run.claimed;
    const answering = run.result.then(
      async (result) => {
        this.options.logger.info(
          { eventId: found.park.eventId, ...conclusionOf(result) },
          'park_triage.concluded',
        );
        // A row this call completed: the page reads its suggestion. `pending` is someone else's.
        if (result.status === 'pending' || result.decisionId === null) return;
        await getCrChangeNotifier().bump(
          cr.id,
          'decision.park_triaged',
          found.park.phaseId ?? undefined,
        );
      },
      () => {
        // silent-catch-ok: `result` never rejects.
      },
    );
    const tracked = answering.catch((error: unknown) => {
      this.options.logger.warn({ err: error }, 'park_triage.bump.failed');
    });
    this.track(tracked);
    this.track(run.result.then((result) => this.actOn(cr.id, found, result)));
    return { triaged: true, eventId: found.park.eventId };
  }

  private track(work: Promise<void>): void {
    this.answering.add(work);
    void work.finally(() => this.answering.delete(work));
  }

  // The answer considered for one automatic Resume (7.2); off unless `park_triage` acts.
  private async actOn(
    changeRequestId: string,
    park: TriagedPark,
    result: DecideResult,
  ): Promise<void> {
    try {
      await considerParkResume({ changeRequestId, park, result }, { logger: this.options.logger });
    } catch (error) {
      this.options.logger.warn({ err: error }, 'park_triage.auto_resume.failed');
    }
  }
}

// What the triage concluded, for its line: the status, and an answer's choice (a park action's key).
function conclusionOf(result: DecideResult): Record<string, unknown> {
  if (result.status === 'pending') return { status: result.status, decisionId: result.decisionId };
  if (result.status === 'abstained') {
    return { status: result.status, decisionId: result.decisionId, reason: result.reason };
  }
  const next = new Map(Object.entries(result.answers)).get(NEXT_ACTION);
  return {
    status: result.status,
    decisionId: result.decisionId,
    model: result.model,
    mode: result.mode,
    ...(next?.kind === 'choice' && { choice: next.choice }),
  };
}

// The facts with the park's own event, when the log has not archived it yet.
function withEvent(facts: ParkFacts, event: EventLogRow): ParkFacts {
  if (facts.events.some((e) => e.eventId === event.eventId)) return facts;
  return { ...facts, events: [...facts.events, event] };
}

function correlationOf(facts: ParkFacts, eventId: string): string | null {
  const park = facts.events.find((e) => e.eventId === eventId);
  const id = park?.correlationId ?? facts.view.state.correlationId;
  return id === '' ? null : id;
}
