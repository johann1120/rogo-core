// The headless Claude Code run's follow-up turns (design-review-convergence 8.8): the runner
// honours `RunParams.onTurnEnd` the way the ACP runner does, so the completion checks — Phase 1's
// nudges, a contract's own checks, the "ready for review?" turn — reach a Claude Code headless run
// too. Before this, the runner sent its one prompt as a string and never asked `onTurnEnd`: no
// completion check, no deadline or turn-budget nudge ever reached a `headless-claude-*` run.
//
// The SDK's streaming-input mode is what makes the next prompt land in the SAME session: the
// prompt is an open queue of user messages (as the interactive session's is); every turn ends with
// a `result`, and the SDK then waits for the next message — ending the queue ends the query.
//
//   end_turn     a successful `result`, while fewer than `maxFollowUps` follow-ups were sent at a
//                turn end: `onTurnEnd` is asked; its string is the next user message, null ends
//                the run. Past the bound `onFollowUpBoundReached` is told instead, and the run
//                ends (in-session-doer-validation 5.5) — at a bound of 0, at the first turn end.
//   deadline     once, at `softDeadlineAt`, while a turn is running: a string is sent with
//                priority `now`, which the SDK folds into the running turn at its next tool
//                boundary — the turn is turned, not killed. Outside `maxFollowUps`.
//   turn_budget  once, when the run's model turns reach `softMaxTurns`: the same. The host derives
//                it from `maxTurns` (90 %), and on Claude `maxTurns` counts the main agent's model
//                turns — so the margin is counted in that unit too (`ConversationState.modelTurns`),
//                not in captured assistant messages: one model turn streams as several messages (a
//                text and a tool_use) sharing a message id, and a `Task` subagent's messages are
//                not the main agent's turns. Counting messages fired the nudge at 61 of 100 turns
//                (CR-12, 2026-10-27).
//
// A nudge worked out while its turn ended is dropped unsent, as the port allows; `followUps`
// counts what was sent. Nothing here knows what "finished" means — that is the host's, behind
// `onTurnEnd`.

import type { CapturedTurn } from '../../../../core/domain/agent.js';
import type {
  RunParams,
  TurnEndSnapshot,
} from '../../../../core/ports/HeadlessAgentRunner.port.js';
import { AsyncQueue } from './async-queue.js';
import type { SdkMessage, SdkUserMessage } from './sdk.js';

// What the conversation reads off the run as it goes — the runner's accumulator, by reference.
export interface ConversationState {
  readonly sessionId: string;
  // One per assistant message, a subagent's included — what a snapshot carries.
  readonly turns: readonly CapturedTurn[];
  // The main agent's model turns so far: the unit of `maxTurns`, and of `softMaxTurns` beneath it.
  readonly modelTurns: number;
  readonly stopReason: string;
  finalText: string;
}

/**
 * Whether a run needs the conversation at all: someone to ask, and something it may be asked — or
 * someone to tell at the turn end that nothing may be sent (`onFollowUpBoundReached`, at a
 * `maxFollowUps` of 0 too) — or a person who may step in or send it a note (04-join-any-session),
 * which only an open queue of user messages can take and an interrupt can end cleanly.
 */
export function wantsFollowUps(params: RunParams): boolean {
  if (params.intervention !== undefined) return true;
  if (params.onTurnEnd === undefined) return false;
  return (
    (params.maxFollowUps ?? 0) > 0 ||
    params.onFollowUpBoundReached !== undefined ||
    params.softDeadlineAt !== undefined ||
    params.softMaxTurns !== undefined
  );
}

export class FollowUpConversation {
  // The prompt handed to `query()`.
  readonly input = new AsyncQueue<SdkUserMessage>();
  private sent = 0;
  private turnEndSent = 0;
  private inTurn = true;
  private deadlineAsked = false;
  private budgetAsked = false;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly params: RunParams,
    private readonly state: ConversationState,
    // A follow-up that failed out of band: a nudge, or the bound-reached report (whose failure the
    // turn end does not wait on, so nothing else would say it).
    private readonly onNudgeError: (error: unknown, where?: 'nudge' | 'bound_reached') => void,
  ) {
    this.input.push(this.userMessage(params.prompt));
    const at = params.softDeadlineAt;
    if (at !== undefined) {
      this.timer = setTimeout(
        () => {
          this.askOnce('deadline');
        },
        Math.max(0, at - Date.now()),
      );
    }
  }

  /** How many follow-ups were sent, nudges included. */
  followUps(): number {
    return this.sent;
  }

  /** Called after the runner folded each message: decides what the conversation says next. */
  async after(message: SdkMessage): Promise<void> {
    if (this.closed) return;
    if (message.type === 'assistant') {
      const budget = this.params.softMaxTurns;
      if (budget !== undefined && this.state.modelTurns >= budget) {
        this.askOnce('turn_budget');
      }
      return;
    }
    if (message.type !== 'result') return;
    this.inTurn = false;
    const snapshot = this.snapshot('end_turn');
    const next = await this.turnEnded(snapshot);
    // Closed while the turn end was asked (a person stepped in): nothing more is sent.
    if (this.isClosed()) {
      if (next !== null) await this.params.onFollowUpDisposition?.(snapshot, 'dropped');
      return;
    }
    if (next === null) {
      this.close();
      return;
    }
    this.sent += 1;
    this.turnEndSent += 1;
    // The snapshot's text is the LAST prompt's only.
    this.state.finalText = '';
    this.inTurn = true;
    this.input.push(this.userMessage(next));
    await this.params.onFollowUpDisposition?.(snapshot, 'sent');
  }

  /**
   * A person's note (04-join-any-session), folded into the running turn at its next tool boundary
   * (priority `now`), as the deadline nudge is. Not a follow-up. Dropped once the queue has ended.
   */
  note(text: string): void {
    if (this.closed) return;
    this.input.push(this.userMessage(text, 'now'));
  }

  // Read afresh: a step-in closes the queue from a listener while a turn end is awaited.
  private isClosed(): boolean {
    return this.closed;
  }

  /** Ends the queue — and with it the query — and the deadline timer. Idempotent. */
  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.input.end();
  }

  // The end of a turn: a follow-up only after a successful one, within the bound, unaborted. Past
  // the bound the caller is told so (`onFollowUpBoundReached`) — what it would have said there is
  // dropped, and it records that (in-session-doer-validation 5.5). A bound of 0 lets none through,
  // so it is told at the first clean end of turn: there the obligation judge still judges the last
  // submit and its findings are recorded dropped, never sent (one-citation-reader-and-shared-helpers
  // 1.3). A run with no `onTurnEnd` (one open only for a step-in) is asked nothing: nobody is told.
  private async turnEnded(snapshot: TurnEndSnapshot): Promise<string | null> {
    if (this.state.stopReason !== 'end_turn' || this.params.signal?.aborted === true) return null;
    if (this.params.onTurnEnd === undefined) return null;
    const bound = this.params.maxFollowUps ?? 0;
    if (this.turnEndSent >= bound) {
      await this.params
        .onFollowUpBoundReached?.(this.snapshot('end_turn'))
        .catch((error: unknown) => {
          this.onNudgeError(error, 'bound_reached');
        });
      return null;
    }
    return (await this.params.onTurnEnd(snapshot)) ?? null;
  }

  // A nudge — the deadline or the turn budget — asked once each, while a turn is running.
  private askOnce(trigger: 'deadline' | 'turn_budget'): void {
    if (trigger === 'deadline') {
      if (this.deadlineAsked) return;
      this.deadlineAsked = true;
    } else {
      if (this.budgetAsked) return;
      this.budgetAsked = true;
    }
    if (this.closed || !this.inTurn) return;
    void this.nudge(trigger).catch(this.onNudgeError);
  }

  private async nudge(trigger: 'deadline' | 'turn_budget'): Promise<void> {
    const snapshot = this.snapshot(trigger);
    const message = (await this.params.onTurnEnd?.(snapshot)) ?? null;
    if (message === null) return;
    // Worked out while the turn ended: it goes unsent, including its durable nudge marker.
    if (this.closed || !this.inTurn) {
      await this.params.onFollowUpDisposition?.(snapshot, 'dropped');
      return;
    }
    this.sent += 1;
    this.input.push(this.userMessage(message, 'now'));
    await this.params.onFollowUpDisposition?.(snapshot, 'sent');
  }

  private snapshot(trigger: TurnEndSnapshot['trigger']): TurnEndSnapshot {
    return { trigger, turns: [...this.state.turns], finalText: this.state.finalText };
  }

  private userMessage(text: string, priority?: 'now'): SdkUserMessage {
    return {
      type: 'user',
      message: { role: 'user', content: text },
      parent_tool_use_id: null,
      session_id: this.state.sessionId,
      ...(priority !== undefined && { priority }),
    };
  }
}
