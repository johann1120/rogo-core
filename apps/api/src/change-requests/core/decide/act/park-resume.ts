// Park auto-resume (_plans/jev/jev-pilots-implementation.md 7.2): one automatic Resume of a park
// that failed on its own, when `park_triage` acts. Built and left off — it acts only once
// ROGO_DECIDE_ACT lists `park_triage` and `purposes.ts` holds thresholds for the model that
// answered — and fails closed: anything it cannot read or confirm leaves the park for a person.
//
// It is the `park_resume` row of `unblock_cr`'s table (_plans/dispatcher-keeps-work-moving.md 3.6;
// `core/unblock/table.ts`), and this file is that row's one implementation: park triage calls
// `considerParkResume` with the answer it just got, and `unblock_cr` calls the same function with
// the park's stored answer, after reading `parkResumeRefusal` to say what it would do. Its gate and
// its owner are kept: off until `resolveMode` returns `act`, sent as `system:decisions`, and never an
// interrupted park (the Dispatcher's — `unblock_cr`'s `interrupted` row).
//
// One answered park, in order — each check cheaper than the next, and the first that fails ends it:
//   1. The purpose acts for the answering model (`resolveMode`, on the answer). Off by default,
//      and then nothing below is read.
//   2. Not an interrupted park: the Dispatcher owns those (01-session-resume, Decision 8), so one
//      owner acts. A non-gate error park: never a review gate's park, a person's wait, or a merge conflict
//      with the target branch (never triaged either; pinned here too), and a park on a step.
//   3. `next_action`'s top option is `resume` at its threshold, and `resume_alone_passes` at its
//      own, both for the answering model (`actThresholdFor`): a fallback that answered with no
//      threshold of its own never acts.
//   4. No provider cooling down: every subscription's cooldown, read from the store — never
//      asked of the model. One in force, or a store that cannot be read, is no auto-resume. No
//      delayed variant: a cooling provider leaves the park for a person.
//   5. The action recorded on the decision's row before anything is sent: at most one per park,
//      and never a second on the same (level, phase, step) of the change request.
//   6. Immediately before the signal, the park re-read: the change request still `blocked` on the
//      same park (`LastPark.eventId`), and no redo pending or asked since it parked. Else `stale`.
//   7. The same `resume` signal the control route sends, with its checks and its audit fact, as
//      `system:decisions` (`IParkResumer`). A refusal by those checks is `stale` too.
// The record is settled with what came of it. Never throws.

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import { getSubscriptionStore } from '../../../../models/core/ports/SubscriptionStore.port.js';
import { withRunContext } from '../../../../run-context.js';
import { Viewer } from '../../../../shared/core/domain/access-scope.js';
import { BASE_CONFLICT_REASON } from '../../domain/base-conflict.js';
import { getRedoRequests } from '../../ports/RedoRequests.port.js';
import { type DecideResult, decideTimeoutMs } from '../decide.js';
import { RESUME } from '../park-triage/actions.js';
import { NEXT_ACTION, RESUME_ALONE_PASSES } from '../park-triage/questions.js';
import type { TriagedPark } from '../park-triage/state.js';
import { getParkFacts } from '../ports/ParkFacts.port.js';
import { actThresholdFor, decidePurpose } from '../purposes.js';
import { bounded } from './bounded.js';
import { parkStaleness } from './park-staleness.js';
import {
  type DecisionAction,
  type DecisionActionOutcome,
  getDecisionActions,
} from './ports/DecisionActions.port.js';
import { getParkResumer } from './ports/ParkResumer.port.js';

const ROGO = Viewer.rogo('a change request run reads what its steps need');

// Who an automatic Resume is sent as: a System, so it labels nothing as a person's action (4.3).
export const DECISIONS_ACTOR = 'system:decisions';

const PURPOSE = 'park_triage';

export type ParkResumeSkip =
  // The purpose does not act for the model that answered: the switch is off (the default), no
  // threshold for that model, or nothing was answered.
  | 'not_acting'
  // The park is an interrupted run's (a worker shutdown, a lost heartbeat): the Dispatcher resumes
  // it (_plans/mvp-rework/01-session-resume.md, Decision 8), so one owner acts.
  | 'interrupted'
  | 'not_an_error_park'
  | 'merge_conflict'
  | 'no_step'
  | 'below_threshold'
  | 'provider_cooling'
  | 'provider_state_unread'
  // This park's decision has its action already (a second asker, a redelivery, a restart).
  | 'acted_already'
  // The change request acted on this (level, phase, step) before, on an earlier park.
  | 'step_acted'
  | 'stale'
  | 'failed';

export type ParkResumeOutcome =
  | { readonly resumed: true; readonly decisionId: string }
  | { readonly resumed: false; readonly why: ParkResumeSkip; readonly detail?: string };

export interface ParkResumeInput {
  readonly changeRequestId: string;
  readonly park: TriagedPark;
  readonly result: DecideResult;
}

export interface ParkResumeOptions {
  readonly logger: Logger;
  readonly now?: () => Date;
}

// Step 3: both thresholds, for the model that answered.
function passesThresholds(result: Extract<DecideResult, { status: 'answered' }>): boolean {
  const purpose = decidePurpose(PURPOSE);
  const atNext = actThresholdFor(purpose, result.model, NEXT_ACTION);
  const atAlone = actThresholdFor(purpose, result.model, RESUME_ALONE_PASSES);
  if (atNext === null || atAlone === null) return false;
  const answers = new Map(Object.entries(result.answers));
  const next = answers.get(NEXT_ACTION);
  const alone = answers.get(RESUME_ALONE_PASSES);
  if (next?.kind !== 'choice' || alone?.kind !== 'noul') return false;
  if (next.choice !== RESUME) return false;
  const probabilities = Object.values(next.probabilities);
  const resume = new Map(Object.entries(next.probabilities)).get(RESUME);
  // `next_action` is fitted on its top option's probability: resume must be that option.
  if (resume === undefined || resume < Math.max(...probabilities)) return false;
  return resume >= atNext && alone.pYes >= atAlone;
}

// Step 4: a subscription cooling down, in words; null when none is.
async function coolingDown(now: Date): Promise<string | null> {
  const subscriptions = await bounded(getSubscriptionStore().list(), decideTimeoutMs());
  for (const subscription of subscriptions) {
    const { cooldown } = subscription;
    if (cooldown !== null && cooldown.until.getTime() > now.getTime()) {
      return `${subscription.harness}: ${cooldown.reason} until ${cooldown.until.toISOString()}`;
    }
  }
  return null;
}

// Step 6: why the park is over, or null while it is not — read the way every sender of a Resume
// reads it (`park-staleness.ts`).
function staleness(changeRequestId: string, park: TriagedPark['park']): Promise<string | null> {
  return parkStaleness(changeRequestId, park, {
    facts: getParkFacts(),
    redos: getRedoRequests(),
    timeoutMs: decideTimeoutMs(),
  });
}

// Steps 1–3, pure: why this answer about this park never acts, or null when it may. `unblock_cr`'s
// read reads it to say what the row would do.
export function parkResumeRefusal(
  result: DecideResult,
  park: TriagedPark,
): Extract<
  ParkResumeSkip,
  | 'not_acting'
  | 'interrupted'
  | 'not_an_error_park'
  | 'merge_conflict'
  | 'no_step'
  | 'below_threshold'
> | null {
  // 1. Off by default: with the switch off nothing below is read.
  if (result.status !== 'answered' || result.mode !== 'act') return 'not_acting';
  // 2. An interrupted run's park is the Dispatcher's.
  if (park.park.cause === 'interrupted') return 'interrupted';
  // 2. A non-gate error park on a step.
  if (park.gatePark || park.park.blockKind !== 'error') return 'not_an_error_park';
  if (park.park.reason?.includes(BASE_CONFLICT_REASON) === true) return 'merge_conflict';
  if (park.park.stepIndex === null) return 'no_step';
  // 3. Both thresholds.
  return passesThresholds(result) ? null : 'below_threshold';
}

// What came of it, and the error behind it when one did.
interface Concluded {
  readonly outcome: ParkResumeOutcome;
  readonly error?: unknown;
}

// Step 5: the record, before anything is sent; why it was not written, or null when it was.
// Unrecorded is never sent.
async function recordFirst(action: DecisionAction): Promise<Concluded | null> {
  try {
    const recorded = await bounded(getDecisionActions().record(action), decideTimeoutMs());
    if (recorded.recorded) return null;
    if (recorded.why === 'step_acted') return { outcome: { resumed: false, why: 'step_acted' } };
    if (recorded.why === 'decision_acted') {
      return { outcome: { resumed: false, why: 'acted_already' } };
    }
    return { outcome: { resumed: false, why: 'failed', detail: 'no decision row to record on' } };
  } catch (error) {
    return {
      outcome: { resumed: false, why: 'failed', detail: `not recorded: ${errorMessage(error)}` },
      error,
    };
  }
}

// In the change request's frame (run-logging 8.3).
export function considerParkResume(
  input: ParkResumeInput,
  options: ParkResumeOptions,
): Promise<ParkResumeOutcome> {
  return withRunContext({ changeRequestId: input.changeRequestId }, () => consider(input, options));
}

async function consider(
  input: ParkResumeInput,
  options: ParkResumeOptions,
): Promise<ParkResumeOutcome> {
  const { result, park, changeRequestId } = input;
  const refused = parkResumeRefusal(result, park);
  const { stepIndex } = park.park;
  if (refused !== null || result.status !== 'answered' || stepIndex === null) {
    return { resumed: false, why: refused ?? 'not_acting' };
  }

  const log = options.logger;
  const now = options.now ?? (() => new Date());
  const where = { parkEventId: park.park.eventId, decisionId: result.decisionId };
  // One line per outcome; one an error ended is a warn with the error (run-logging 8.3).
  const done = (outcome: ParkResumeOutcome, error?: unknown): ParkResumeOutcome => {
    if (error === undefined) log.info({ ...where, ...outcome }, 'park_triage.auto_resume');
    else log.warn({ ...where, ...outcome, err: error }, 'park_triage.auto_resume');
    return outcome;
  };

  // 4. Read, never asked.
  try {
    const cooling = await coolingDown(now());
    if (cooling !== null) return done({ resumed: false, why: 'provider_cooling', detail: cooling });
  } catch (error) {
    return done(
      { resumed: false, why: 'provider_state_unread', detail: errorMessage(error) },
      error,
    );
  }

  // 5. The record, before anything is sent.
  const action: DecisionAction = {
    decisionId: result.decisionId,
    purpose: PURPOSE,
    changeRequestId,
    kind: 'resume',
    parkEventId: park.park.eventId,
    level: park.level,
    phaseId: park.park.phaseId,
    stepIndex,
    by: DECISIONS_ACTOR,
    recordedAt: now(),
  };
  const unrecorded = await recordFirst(action);
  if (unrecorded !== null) return done(unrecorded.outcome, unrecorded.error);

  const settle = async (outcome: DecisionActionOutcome, detail: string | null): Promise<void> => {
    try {
      await bounded(
        getDecisionActions().settle(result.decisionId, outcome, detail, now()),
        decideTimeoutMs(),
      );
    } catch (error) {
      log.warn({ ...where, outcome, err: error }, 'park_triage.auto_resume.unsettled');
    }
  };

  // 6. Immediately before the signal.
  const stale = await staleness(changeRequestId, park.park);
  if (stale !== null) {
    await settle('stale', stale);
    return done({ resumed: false, why: 'stale', detail: stale });
  }

  // 7. The control route's Resume, as `system:decisions`.
  try {
    const sent = await getParkResumer().resume(changeRequestId, DECISIONS_ACTOR, ROGO);
    if (!sent.sent) {
      await settle('stale', sent.refused);
      return done({ resumed: false, why: 'stale', detail: sent.refused });
    }
  } catch (error) {
    await settle('failed', errorMessage(error));
    return done({ resumed: false, why: 'failed', detail: errorMessage(error) }, error);
  }
  await settle('sent', null);
  return done({ resumed: true, decisionId: result.decisionId });
}
