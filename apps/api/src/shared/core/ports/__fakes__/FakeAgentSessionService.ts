// Deterministic, in-memory IAgentSessionService for the route/transport suites.
// Records the calls the HTTP endpoints make and lets a test script the outcome
// (a thrown typed error, a fixed session id) so the status-code mapping can be
// asserted without the real orchestrator, SDK, Temporal, or Prisma.

import type {
  AgentSession,
  OwnerAnswerItem,
  SessionEventBody,
} from '../../../../agent-execution/core/ports/AgentSessionRunner.port.js';
import type {
  IAgentSessionService,
  ParkedListener,
  ParkedSession,
  ParkReason,
  StartSessionOptions,
  SubmitVerdict,
} from '../../../../agent-execution/core/ports/AgentSessionService.port.js';

export interface SubmitCall {
  ticketId: string;
  verdict: SubmitVerdict;
}

export interface StartCall {
  ticketId: string;
  options?: StartSessionOptions;
}

export class FakeAgentSessionService implements IAgentSessionService {
  public readonly started: string[] = [];
  public readonly startCalls: StartCall[] = [];
  // Who opened each session, when a person did (11 R5).
  public readonly startedBy: string[] = [];
  public readonly submitted: SubmitCall[] = [];
  public readonly cancelled: string[] = [];
  public sessionId = 'fake_session_1';

  // Per-method scripted error: when set, the matching call rejects with it.
  public startError?: Error;
  public submitError?: Error;
  public cancelError?: Error;

  private readonly open = new Set<string>();

  startForTicket(ticketId: string, options?: StartSessionOptions, by?: string): Promise<string> {
    if (by !== undefined) this.startedBy.push(by);
    if (this.startError) return Promise.reject(this.startError);
    this.started.push(ticketId);
    this.startCalls.push({ ticketId, ...(options !== undefined && { options }) });
    this.open.add(ticketId);
    this.parkedMap.delete(ticketId);
    return Promise.resolve(this.sessionId);
  }

  sessionFor(_ticketId: string): AgentSession {
    throw new Error('FakeAgentSessionService.sessionFor is not used by the HTTP suite');
  }

  events(_ticketId: string): AsyncIterable<SessionEventBody> {
    throw new Error('FakeAgentSessionService.events is not used by the HTTP suite');
  }

  public readonly messages: { ticketId: string; text: string; priority?: 'now' | 'next' }[] = [];

  sendMessage(ticketId: string, text: string, priority?: 'now' | 'next'): Promise<void> {
    this.messages.push({ ticketId, text, ...(priority !== undefined && { priority }) });
    return Promise.resolve();
  }

  answerPermission(
    _ticketId: string,
    _toolUseId: string,
    _decision: 'allow' | 'deny',
    _message?: string,
  ): Promise<void> {
    return Promise.resolve();
  }

  interrupt(_ticketId: string): Promise<void> {
    return Promise.resolve();
  }

  public readonly ownerAnswers: { ticketId: string; callId: string; answers: OwnerAnswerItem[] }[] =
    [];

  answerOwnerQuestion(ticketId: string, callId: string, answers: OwnerAnswerItem[]): Promise<void> {
    this.ownerAnswers.push({ ticketId, callId, answers });
    return Promise.resolve();
  }

  submit(ticketId: string, verdict: SubmitVerdict): Promise<void> {
    if (this.submitError) return Promise.reject(this.submitError);
    this.submitted.push({ ticketId, verdict });
    this.open.delete(ticketId);
    this.parkedMap.delete(ticketId);
    return Promise.resolve();
  }

  cancel(ticketId: string): Promise<void> {
    if (this.cancelError) return Promise.reject(this.cancelError);
    this.cancelled.push(ticketId);
    this.open.delete(ticketId);
    this.parkedMap.delete(ticketId);
    return Promise.resolve();
  }

  // Phase 11 — park records: the session slot closes, the ticket is marked
  // parked, listeners hear it first (as the real service does).
  public readonly parked: { ticketId: string; reason: ParkReason }[] = [];
  public readonly touched: string[] = [];
  private readonly parkedMap = new Map<string, ParkedSession>();
  private readonly parkedListeners = new Set<ParkedListener>();

  async park(ticketId: string, reason: ParkReason): Promise<void> {
    if (!this.open.has(ticketId)) return;
    this.parked.push({ ticketId, reason });
    this.parkedMap.set(ticketId, { parkedAt: new Date(), reason });
    for (const listener of this.parkedListeners) await listener(ticketId, reason);
    this.open.delete(ticketId);
  }

  isParked(ticketId: string): boolean {
    return this.parkedMap.has(ticketId);
  }

  parkedFor(ticketId: string): ParkedSession | undefined {
    return this.parkedMap.get(ticketId);
  }

  touch(ticketId: string): void {
    this.touched.push(ticketId);
  }

  idleTimerActive(_ticketId: string): boolean {
    return false;
  }

  onParked(listener: ParkedListener): () => void {
    this.parkedListeners.add(listener);
    return () => {
      this.parkedListeners.delete(listener);
    };
  }

  hasSession(ticketId: string): boolean {
    return this.open.has(ticketId);
  }

  sessionIdFor(ticketId: string): string | undefined {
    return this.open.has(ticketId) ? this.sessionId : undefined;
  }

  enumerate(): { ticketId: string }[] {
    return [...this.open.keys()].map((ticketId) => ({ ticketId }));
  }
}
