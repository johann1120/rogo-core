// `unblock_cr` (_plans/dispatcher-keeps-work-moving.md, Phase 3): one running change request that is
// stuck or failed, classified (`classify.ts`), matched to its row of the table (`table.ts`,
// `choose.ts`) and — in act mode, when the row may act alone or a person approved it — the row's
// existing act sent, once. One function for both modes (3.7): the act runs the read, re-reads the
// facts and the park right before its signal, and every result is recorded with its reason and its
// evidence in the change request's history (3.9).
//
// An act, in order — the first that fails ends it:
//   1. The facts and the history read (`IUnblockFacts`, `IUnblockHistory.of`): the retry allowance,
//      the acts per stuck spell and "already tried this" are counted from the store, never from
//      memory. A history that cannot be read is no act.
//   2. What happened after its last act noted on that act: the same block back, or moved on.
//   3. The choice (`choose`): alone, or approved (`input.approvedBy`), or no act — a suggestion, a
//      wait, an escalation, recorded as such.
//   4. Re-read: the facts again, classified and chosen again; another spell, fingerprint or action
//      than the first read is no act (`refused`, it changed under it).
//   5. The claim (`IUnblockHistory.claim`) under `unblock_cr:<cr>:<spell>:<action>` — one act of a
//      kind per park or stuck spell: two callers reading the same allowance claim the same key, and
//      one sends. Unrecorded is never sent; a claim never settled is never sent again.
//   6. A park's act: the park re-read right before the signal (`parkStaleness`, as park triage and
//      the Dispatcher read it). Over → `refused`.
//   7. The act itself, as its owner: an interrupted park as the Dispatcher (`system:dispatcher`),
//      park triage's Resume as `system:decisions` (`considerParkResume`, which runs its own record
//      and re-read), every other act as the person who approved it or the caller.
//   8. The claim settled with what came of it.
//
// No lock: the acting lock is the Dispatcher's; the claim makes the act idempotent. Never throws:
// a failure is the result's `failed`, logged at warn with its error.

import { errorMessage, truncate } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import { withRunContext } from '../../../run-context.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import { actorId, DISPATCHER } from '../../../shared/core/domain/actor.js';
import { considerParkResume } from '../decide/act/park-resume.js';
import { parkStaleness } from '../decide/act/park-staleness.js';
import type { IParkResumer } from '../decide/act/ports/ParkResumer.port.js';
import type { decide } from '../decide/decide.js';
import type { IDecisionLog } from '../decide/ports/DecisionLog.port.js';
import type { IParkFacts } from '../decide/ports/ParkFacts.port.js';
import type { IRedoRequests } from '../ports/RedoRequests.port.js';
import {
  type IUnblock,
  type IUnblockActs,
  type IUnblockFacts,
  type IUnblockHistory,
  isClaimedError,
  UNBLOCK_SERVICE,
  type UnblockAction,
  type UnblockActSent,
  type UnblockFacts,
  type UnblockHistoryEntry,
  type UnblockHistoryItem,
  type UnblockHistoryOutcome,
  type UnblockInput,
  type UnblockOutcome,
  type UnblockResult,
} from '../ports/Unblock.port.js';
import { type Choice, choose } from './choose.js';
import { type Classification, classify, isNotMine } from './classify.js';
import { boundFor, DEFAULT_UNBLOCK_CONFIG, type UnblockConfig } from './config.js';
import { detailOf, sameBlock, unnotedAct } from './history.js';
import { PARK_TRIAGE, type ParkAnswer, readParkAnswer } from './park-answer.js';
import { NO_ACT, PARK_ACTS, rowOf } from './table.js';

const ROGO = Viewer.rogo('a change request run reads what its steps need');

// The store's reason column holds 600 characters.
const REASON_MAX = 600;
// How much of a failure's evidence an entry keeps.
const EVIDENCE_MAX = 1000;
const HISTORY_LIMIT = 100;

export interface UnblockServiceDeps {
  readonly facts: IUnblockFacts;
  readonly history: IUnblockHistory;
  readonly acts: IUnblockActs;
  // A park's own Resume: the control route's checks and signal.
  readonly resumer: IParkResumer;
  // The park re-read (`parkStaleness`) and park triage's answer.
  readonly parks: Pick<IParkFacts, 'of'>;
  readonly redos: Pick<IRedoRequests, 'list'>;
  readonly decisionLog: Pick<IDecisionLog, 'bySubject'>;
  readonly logger: Logger;
  readonly config?: UnblockConfig;
  readonly now?: () => Date;
  // The park_resume row's act and park triage's question; a spec's stubs.
  readonly parkResume?: typeof considerParkResume;
  readonly askParkTriage?: typeof decide;
}

// One decision, as the read made it.
interface Decided {
  readonly facts: UnblockFacts;
  readonly c: Classification;
  readonly choice: Choice;
  readonly answer: ParkAnswer | null;
}

function historyItem(entry: UnblockHistoryEntry): UnblockHistoryItem {
  return {
    at: entry.at.toISOString(),
    by: entry.by,
    mode: entry.mode,
    action: entry.action,
    outcome: entry.outcome,
    reason: entry.reason,
    stepKey: entry.stepKey,
    fingerprint: entry.fingerprint,
    next: entry.next,
    detail: entry.detail,
  };
}

function evidenceOf(facts: UnblockFacts): Record<string, unknown> {
  const { park, failure } = facts;
  return {
    status: facts.status,
    cause: facts.attention?.kind ?? null,
    stuckSince: facts.attention?.since.toISOString() ?? null,
    park:
      park === null
        ? null
        : {
            eventId: park.eventId,
            at: park.at.toISOString(),
            cause: park.cause,
            reason: park.reason === null ? null : truncate(park.reason, EVIDENCE_MAX),
            stepIndex: park.stepIndex,
            phaseId: park.phaseId,
            activityType: park.activityType,
            gate: park.gate,
            interruptResumes: park.interruptResumes,
          },
    failure:
      failure === null
        ? null
        : {
            recordId: failure.recordId,
            attempt: failure.attemptNumber,
            failureClass: failure.failureClass,
            message: failure.message === null ? null : truncate(failure.message, EVIDENCE_MAX),
            innermostCause: failure.causeChain.at(-1) ?? null,
            evidence: failure.evidence === null ? null : truncate(failure.evidence, EVIDENCE_MAX),
            lastRejection:
              failure.lastRejection === null ? null : truncate(failure.lastRejection, EVIDENCE_MAX),
          },
    provider: facts.provider,
    personTouch:
      facts.personTouch === null
        ? null
        : { ...facts.personTouch, at: facts.personTouch.at.toISOString() },
    parkActedBy: facts.parkActedBy,
  };
}

// What an act sends now: the choice's act when it may act alone, the act an approval sends when a
// person approved it, else nothing.
function sendOf(choice: Choice, approved: boolean): UnblockAction | null {
  let send: UnblockAction | null = null;
  if (choice.alone) send = choice.action;
  else if (approved) send = choice.approvable;
  return send === null || NO_ACT.has(send) ? null : send;
}

// What a read entry records: a named act a person must approve is `suggested`; anything else none.
function readOutcome(choice: Choice | null): Exclude<UnblockHistoryOutcome, 'pending'> {
  if (choice === null) return 'none';
  return choice.needsApproval ? 'suggested' : 'none';
}

// The result's outcome for a decision that sends nothing.
function idleOutcome(choice: Choice | null): UnblockOutcome {
  if (choice === null) return 'nothing';
  if (choice.action === 'wait') return 'waiting';
  if (choice.action === 'escalate') return 'escalated';
  if (choice.action === 'none') return 'nothing';
  return 'suggested';
}

export class UnblockService implements IUnblock {
  private readonly config: UnblockConfig;

  constructor(private readonly deps: UnblockServiceDeps) {
    this.config = deps.config ?? DEFAULT_UNBLOCK_CONFIG;
  }

  unblock(input: UnblockInput): Promise<UnblockResult> {
    return withRunContext({ changeRequestId: input.changeRequestId }, () => this.run(input));
  }

  async noteMoved(changeRequestId: string): Promise<void> {
    try {
      const entries = await this.deps.history.of(changeRequestId, { limit: HISTORY_LIMIT });
      if (unnotedAct(entries) !== null) {
        await this.deps.history.noteNext(changeRequestId, UNBLOCK_SERVICE, 'moved');
      }
    } catch (error) {
      this.deps.logger.warn({ changeRequestId, err: error }, 'unblock.note_next.failed');
    }
  }

  private now(): Date {
    return (this.deps.now ?? (() => new Date()))();
  }

  // The read: the facts, the history, the classification and the choice.
  private async decideFor(
    changeRequestId: string,
    entries: readonly UnblockHistoryEntry[],
    input: UnblockInput,
  ): Promise<{ facts: UnblockFacts | null; decided: Decided | null; notMine: string | null }> {
    const facts = await this.deps.facts.of(changeRequestId);
    if (facts === null) return { facts, decided: null, notMine: 'no such change request' };
    const c = classify(facts);
    if (isNotMine(c)) return { facts, decided: null, notMine: c.notMine };
    const answer =
      c.class === 'unknown' && facts.park !== null ? await this.parkAnswer(changeRequestId) : null;
    const choice = choose({
      facts,
      c,
      entries,
      config: this.config,
      retryAllowance: await boundFor(this.config.retryAllowance, changeRequestId),
      maxInterruptResumes: await boundFor(this.config.maxInterruptResumes, changeRequestId),
      now: this.now(),
      held: input.held ?? null,
      model:
        answer === null
          ? null
          : { class: answer.class, parkResumes: answer.parkResumeRefused === null },
    });
    return { facts, decided: { facts, c, choice, answer }, notMine: null };
  }

  private async parkAnswer(changeRequestId: string): Promise<ParkAnswer | null> {
    const read = await readParkAnswer(changeRequestId, {
      parks: this.deps.parks,
      log: this.deps.decisionLog,
      timeoutMs: this.config.readTimeoutMs,
      ...(this.deps.askParkTriage !== undefined && { ask: this.deps.askParkTriage }),
    });
    if ('unread' in read) {
      this.deps.logger.debug({ why: read.unread }, 'unblock.park_answer.unread');
      return null;
    }
    return read;
  }

  private async run(input: UnblockInput): Promise<UnblockResult> {
    const { changeRequestId } = input;
    let entries: UnblockHistoryEntry[];
    try {
      const all = await this.deps.history.of(changeRequestId, { limit: HISTORY_LIMIT });
      entries = all.filter((e) => e.service === UNBLOCK_SERVICE);
    } catch (error) {
      // Read before every decision: an unread history decides nothing.
      this.deps.logger.warn({ err: error }, 'unblock.history.unread');
      return this.result(input, null, null, [], {
        outcome: 'failed',
        detail: `its history could not be read: ${errorMessage(error)}`,
        entryId: null,
      });
    }

    let read: Awaited<ReturnType<UnblockService['decideFor']>>;
    try {
      read = await this.decideFor(changeRequestId, entries, input);
    } catch (error) {
      this.deps.logger.warn({ err: error }, 'unblock.read.failed');
      return this.result(input, null, null, entries, {
        outcome: 'failed',
        detail: `its facts could not be read: ${errorMessage(error)}`,
        entryId: null,
      });
    }
    const { facts, decided } = read;
    await this.noteWhatCameNext(changeRequestId, entries, decided);

    if (decided === null || input.mode === 'read') {
      return this.recordRead(input, facts, decided, entries, read.notMine);
    }
    return this.act(input, decided, entries);
  }

  // 2. What came after its last act: the same block back, or moved on (another block, or none).
  private async noteWhatCameNext(
    changeRequestId: string,
    entries: readonly UnblockHistoryEntry[],
    decided: Decided | null,
  ): Promise<void> {
    const act = unnotedAct(entries);
    if (act === null) return;
    const next =
      decided !== null &&
      sameBlock(act, {
        spell: decided.c.spell,
        stepKey: decided.c.stepKey,
        fingerprint: decided.c.fingerprint,
      })
        ? 'same'
        : 'moved';
    try {
      await this.deps.history.noteNext(changeRequestId, UNBLOCK_SERVICE, next);
    } catch (error) {
      this.deps.logger.warn({ err: error }, 'unblock.note_next.failed');
    }
  }

  // The entry a decision writes: its reason, its classification, its evidence.
  private write(input: UnblockInput, decided: Decided | null, facts: UnblockFacts, why: string) {
    const { c, choice, answer } = decided ?? { c: null, choice: null, answer: null };
    return {
      customerId: facts.customerId ?? '',
      changeRequestId: input.changeRequestId,
      service: UNBLOCK_SERVICE,
      mode: input.mode,
      action: choice?.action ?? 'none',
      reason: truncate(why, REASON_MAX),
      by: input.by,
      stepKey: c?.stepKey ?? null,
      fingerprint: c?.fingerprint ?? null,
      detail: {
        row: choice?.row ?? null,
        spell: c?.spell ?? null,
        class: c?.class ?? null,
        source: c?.source ?? null,
        cause: c?.cause ?? null,
        alone: choice?.alone ?? false,
        needsApproval: choice?.needsApproval ?? false,
        switchedOn: choice?.switchedOn ?? false,
        byModel: choice?.byModel ?? false,
        waitUntil: choice?.waitUntil?.toISOString() ?? null,
        budget: choice?.budget ?? null,
        approvedBy: input.approvedBy ?? null,
        owner: choice === null ? null : rowOf(choice.row).owner,
        model:
          answer === null
            ? null
            : {
                purpose: PARK_TRIAGE,
                decisionId: answer.decisionId,
                model: answer.model,
                answers: answer.answers,
                class: answer.class,
                parkResumeRefused: answer.parkResumeRefused,
              },
        evidence: evidenceOf(facts),
      },
    } as const;
  }

  private async recordRead(
    input: UnblockInput,
    facts: UnblockFacts | null,
    decided: Decided | null,
    entries: UnblockHistoryEntry[],
    notMine: string | null,
  ): Promise<UnblockResult> {
    const why = decided?.choice.why ?? notMine ?? 'nothing to do';
    const outcome = readOutcome(decided?.choice ?? null);
    const resultOutcome: UnblockOutcome =
      input.mode === 'read' ? 'read' : idleOutcome(decided?.choice ?? null);
    if (facts === null) {
      return this.result(input, null, null, entries, {
        outcome: resultOutcome,
        detail: why,
        entryId: null,
      });
    }
    const write = this.write(input, decided, facts, why);
    // A read that says what the newest entry already says is not written again: the Dispatcher
    // reads every pass, and the history keeps what changed.
    const newest = entries.at(0);
    const same =
      newest?.mode === write.mode &&
      newest.action === write.action &&
      newest.outcome === outcome &&
      newest.reason === write.reason &&
      newest.fingerprint === write.fingerprint &&
      detailOf(newest).spell === write.detail.spell;
    let entryId: string | null = same ? newest.id : null;
    let written = entries;
    if (!same && facts.customerId !== null) {
      try {
        const entry = await this.deps.history.record({ ...write, outcome });
        entryId = entry.id;
        written = [entry, ...entries];
      } catch (error) {
        this.deps.logger.warn({ err: error }, 'unblock.record.failed');
      }
    }
    this.deps.logger.info(
      { mode: input.mode, action: write.action, row: write.detail.row, why },
      'unblock.decided',
    );
    return this.result(input, facts, decided, written, {
      outcome: resultOutcome,
      detail: facts.customerId === null ? 'not recorded: it has no customer' : why,
      entryId,
    });
  }

  private async act(
    input: UnblockInput,
    decided: Decided,
    entries: UnblockHistoryEntry[],
  ): Promise<UnblockResult> {
    const { choice } = decided;
    const approved = (input.approvedBy ?? null) !== null;
    const send = sendOf(choice, approved);
    if (send === null) {
      return this.recordRead(input, decided.facts, decided, entries, null);
    }

    // 4. Re-read: the same block, the same act.
    let again: Awaited<ReturnType<UnblockService['decideFor']>>;
    try {
      again = await this.decideFor(input.changeRequestId, entries, input);
    } catch (error) {
      const detail = `re-read failed: ${errorMessage(error)}`;
      return this.recordActed(input, decided, entries, 'failed', detail);
    }
    const fresh = again.decided;
    const sendAgain = fresh === null ? null : sendOf(fresh.choice, approved);
    if (
      fresh?.c.spell !== decided.c.spell ||
      fresh.c.fingerprint !== decided.c.fingerprint ||
      sendAgain !== send
    ) {
      const what = again.notMine ?? fresh?.choice.why ?? 'it changed';
      return this.recordActed(input, decided, entries, 'refused', `it changed under it: ${what}`);
    }

    // 5. The claim.
    const claimKey = [UNBLOCK_SERVICE, input.changeRequestId, decided.c.spell, send].join(':');
    if (decided.facts.customerId === null) {
      return this.result(input, decided.facts, decided, entries, {
        outcome: 'refused',
        detail: 'not recorded, so not sent: it has no customer',
        entryId: null,
      });
    }
    let claimed: UnblockHistoryEntry;
    try {
      claimed = await this.deps.history.claim({
        ...this.write(input, fresh, fresh.facts, choice.why),
        action: send,
        claimKey,
      });
    } catch (error) {
      if (isClaimedError(error)) {
        return this.result(input, decided.facts, decided, entries, {
          outcome: 'claimed',
          detail: `another caller holds this act (${claimKey})`,
          entryId: null,
        });
      }
      this.deps.logger.warn({ err: error }, 'unblock.claim.failed');
      return this.result(input, decided.facts, decided, entries, {
        outcome: 'failed',
        detail: `not recorded, so not sent: ${errorMessage(error)}`,
        entryId: null,
      });
    }

    // 6–7.
    let sent: UnblockActSent;
    try {
      sent = await this.send(send, input, fresh);
    } catch (error) {
      this.deps.logger.warn({ action: send, err: error }, 'unblock.act.failed');
      return this.settled(input, fresh, entries, claimed, 'failed', errorMessage(error));
    }
    return sent.sent
      ? this.settled(input, fresh, entries, claimed, 'done', sent.detail ?? null)
      : this.settled(input, fresh, entries, claimed, 'refused', sent.refused);
  }

  // 8.
  private async settled(
    input: UnblockInput,
    decided: Decided,
    entries: UnblockHistoryEntry[],
    claimed: UnblockHistoryEntry,
    outcome: 'done' | 'refused' | 'failed',
    detail: string | null,
  ): Promise<UnblockResult> {
    const reason = truncate(
      detail === null ? decided.choice.why : `${decided.choice.why} — ${detail}`,
      REASON_MAX,
    );
    try {
      await this.deps.history.settle(claimed.id, outcome, reason);
    } catch (error) {
      // The claim stays `pending`: never sent again, and the outcome is still reported.
      this.deps.logger.warn({ entryId: claimed.id, outcome, err: error }, 'unblock.settle.failed');
    }
    this.deps.logger.info(
      { mode: 'act', action: claimed.action, row: decided.choice.row, outcome, detail },
      'unblock.acted',
    );
    const entry: UnblockHistoryEntry = { ...claimed, outcome, reason };
    return this.result(input, decided.facts, decided, [entry, ...entries], {
      outcome: outcome === 'done' ? 'acted' : outcome,
      detail,
      entryId: claimed.id,
    });
  }

  // An act that ended before its claim: recorded unclaimed, with why.
  private async recordActed(
    input: UnblockInput,
    decided: Decided,
    entries: UnblockHistoryEntry[],
    outcome: 'refused' | 'failed',
    detail: string,
  ): Promise<UnblockResult> {
    let entryId: string | null = null;
    let written = entries;
    if (decided.facts.customerId !== null) {
      try {
        const entry = await this.deps.history.record({
          ...this.write(input, decided, decided.facts, `${decided.choice.why} — ${detail}`),
          outcome,
        });
        entryId = entry.id;
        written = [entry, ...entries];
      } catch (error) {
        this.deps.logger.warn({ err: error }, 'unblock.record.failed');
      }
    }
    return this.result(input, decided.facts, decided, written, { outcome, detail, entryId });
  }

  // 6–7: the act, as its owner, a park's re-read right before its signal.
  private async send(
    action: UnblockAction,
    input: UnblockInput,
    decided: Decided,
  ): Promise<UnblockActSent> {
    const { facts } = decided;
    const id = input.changeRequestId;
    const by = input.approvedBy ?? input.by;
    // park_resume re-reads its park itself (`considerParkResume`, step 6).
    if (PARK_ACTS.has(action) && action !== 'park_resume') {
      const over = await this.parkOver(id, facts);
      if (over !== null) return { sent: false, refused: over };
    }
    const failure = facts.failure;
    switch (action) {
      case 'resume_interrupted': {
        return this.resumed(await this.deps.resumer.resume(id, actorId(DISPATCHER), ROGO));
      }
      case 'resume_session': {
        return this.resumed(await this.deps.resumer.resume(id, by, ROGO));
      }
      case 'park_resume': {
        const answer = decided.answer;
        if (answer?.triaged === null || answer?.triaged === undefined || answer.result === null) {
          return { sent: false, refused: 'no park triage answer to act on' };
        }
        const outcome = await (this.deps.parkResume ?? considerParkResume)(
          { changeRequestId: id, park: answer.triaged, result: answer.result },
          { logger: this.deps.logger, now: () => this.now() },
        );
        return outcome.resumed
          ? { sent: true, detail: `decision ${outcome.decisionId}` }
          : { sent: false, refused: outcome.detail ?? outcome.why };
      }
      case 'retry_step':
      case 'retry_with_feedback': {
        if (failure === null) return { sent: false, refused: 'no failed record to retry' };
        return this.deps.acts.retryStep(
          id,
          {
            failedRecordId: failure.recordId,
            feedback: action === 'retry_with_feedback' ? failure.lastRejection : null,
          },
          by,
        );
      }
      case 'merge_resolution': {
        return this.deps.acts.mergeResolution(id, by);
      }
      case 'reconcile': {
        return this.deps.acts.reconcile(id, by);
      }
      case 'recover': {
        return this.deps.acts.recover(id, { cause: 'not_picked_up' }, by);
      }
      case 'rerun_step': {
        const activityType = facts.step.activityType;
        if (activityType === null) return { sent: false, refused: 'no step to run again' };
        return this.deps.acts.rerunStep(id, { activityType, phaseId: facts.step.phaseId }, by);
      }
      case 'wait':
      case 'escalate':
      case 'none': {
        return { sent: false, refused: 'nothing to send' };
      }
    }
  }

  // Why the park is over, read right before the signal; null while it is the one to act on.
  private parkOver(changeRequestId: string, facts: UnblockFacts): Promise<string | null> {
    const park = facts.park;
    const eventId = park?.eventId ?? null;
    if (park === null || eventId === null) return Promise.resolve('no park to act on');
    return parkStaleness(
      changeRequestId,
      { eventId, at: park.at },
      { facts: this.deps.parks, redos: this.deps.redos, timeoutMs: this.config.readTimeoutMs },
    );
  }

  private resumed(sent: Awaited<ReturnType<IParkResumer['resume']>>): UnblockActSent {
    return sent.sent ? { sent: true } : { sent: false, refused: sent.refused };
  }

  private result(
    input: UnblockInput,
    facts: UnblockFacts | null,
    decided: Decided | null,
    entries: readonly UnblockHistoryEntry[],
    o: { outcome: UnblockOutcome; detail: string | null; entryId: string | null },
  ): UnblockResult {
    const c = decided?.c ?? null;
    const choice = decided?.choice ?? null;
    const answer = decided?.answer ?? null;
    return {
      changeRequestId: input.changeRequestId,
      mode: input.mode,
      at: this.now().toISOString(),
      mine: decided !== null,
      classification:
        c === null
          ? null
          : {
              class: c.class,
              source: choice?.byModel === true ? 'model' : c.source,
              cause: c.cause,
              fingerprint: c.fingerprint,
              stepKey: c.stepKey,
              spell: c.spell,
              model:
                answer === null
                  ? null
                  : {
                      purpose: PARK_TRIAGE,
                      decisionId: answer.decisionId,
                      model: answer.model,
                      answers: answer.answers,
                      class: answer.class,
                    },
            },
      row: choice?.row ?? null,
      action: choice?.action ?? 'none',
      why: choice?.why ?? o.detail ?? 'nothing to do',
      needsApproval: choice?.needsApproval ?? false,
      alone: choice?.alone ?? false,
      switchedOn: choice?.switchedOn ?? false,
      waitUntil: choice?.waitUntil?.toISOString() ?? null,
      budget: choice?.budget ?? {
        allowance: null,
        used: 0,
        actsThisSpell: 0,
        maxActsPerSpell: this.config.maxActsPerSpell,
      },
      outcome: o.outcome,
      outcomeDetail: o.detail,
      evidence: facts === null ? {} : evidenceOf(facts),
      history: entries.map((e) => historyItem(e)),
      entryId: o.entryId,
    };
  }
}
