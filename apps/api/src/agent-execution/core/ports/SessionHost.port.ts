// Hosted sessions for any owner (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4b). A hosted session is a model conversation Rogo holds open in the
// api and streams to a person's screen. Until this port only a CR's
// interactive ticket could have one; now a feature opens one for its own
// record (change request intake for an intake) the same way, and the host
// knows nothing of tickets, CRs or intakes.
//
// What the host does for every owner: the per-process concurrency cap, the
// harness's runner, resuming the provider's transcript after the session was
// parked (and raising a spent budget cap on the way back), the idle clock,
// the transcript log and the realtime room. What the owner keeps: what the
// session is for — its prompt, its tools, what an answer means.
//
// A session is known by its key: a CR ticket's id, or `<feature>:<id>`
// (`core/domain/session-key.ts`).

import type { RunOwner } from '../../../change-requests/core/domain/run-owner.js';
import type { HarnessId } from '../domain/execution-profile.js';

import type {
  AgentSessionParams,
  OwnerAnswerItem,
  SessionEventBody,
} from './AgentSessionRunner.port.js';

export interface OpenHostedSessionInput {
  key: string;
  owner: RunOwner;
  harness: HarnessId;
  // Everything the runner is opened with except the resume anchor and the
  // budget: the host decides both from what it kept for the key.
  params: Omit<AgentSessionParams, 'resume' | 'maxBudgetUsd'>;
  // The first prompt when this open RESUMES the key's transcript, in place of
  // `params.initialPrompt` (which a fresh open sends). A CR ticket re-opened by a person's message
  // (_plans/mvp-rework/02-base-conversation.md, `cr_step`): the resumed session already holds its
  // seed, so the message alone is sent; a fresh one gets the seed followed by the message.
  resumePrompt?: string;
  // Open this key as a FORK of another key's session (04-join-any-session, "Ask a copy"): while
  // this key has no anchor of its own, the open resumes `from`'s anchored provider session as a
  // fork — the transcript copied to a new provider session, the original untouched, `from`'s lease
  // never taken. Once this key has its own anchor (a re-open after an idle park), it resumes that,
  // as any key does. Refused when `from` names no session, or one whose tuple (agent, harness,
  // model, cwd) is not this open's. Only where the harness declares `forks`.
  fork?: { from: string };
  // The configured cap, before any raise; null runs uncapped.
  maxBudgetUsd: number | null;
  // The agent the run is recorded against. A feature's session records its
  // turns and model requests under its owner; a CR's keeps today's record.
  agentId: string | null;
  // Told as each turn ends, with what the model said in it and what it spent
  // (_plans/cr-retro/run-analysis-service.md, 7.2): a conversation about runs
  // files each turn as the answer to the question it answers. A feature's
  // session only; its failure never stops the stream.
  onTurnEnd?: (turn: HostedTurn) => Promise<void>;
  // An open no person is waiting on — a feature reopening its session after a restart — waits
  // the session lease's full acquire bound for a previous holder to let go; a person's open
  // waits a short while, then is refused (_plans/mvp-rework/01-session-resume.md, Decision 1).
  background?: boolean;
}

export interface EmitOptions {
  opensTurn?: boolean;
}

// One turn of a hosted session, as it ended.
export interface HostedTurn {
  text: string;
  status: 'idle' | 'ended' | 'error';
  usage?: { inputTokens: number; outputTokens: number };
  costUsd?: number | null;
}

// Why a session stopped holding a process while its owner still wanted it:
// nobody touched it for the idle window, its relay failed, or the api
// restarted under it.
export type SessionParkReason = 'idle' | 'relay_failed' | 'restart';

// A feature's own answer to "your session was parked". It decides whether to
// open it again, and with what the session missed.
export type FeatureParkHandler = (key: string, why: SessionParkReason) => Promise<void>;

export interface SessionHost {
  // Opens the key's session. A key whose session was parked resumes its
  // transcript; `params.initialPrompt` is then what it missed.
  open(input: OpenHostedSessionInput): Promise<{ sessionId: string; resumed: boolean }>;
  // A message into the live session. `parked` when the key has no process:
  // the owner opens it again with the message as its first prompt.
  // `priority` is the runner's steer-vs-queue: 'now' steers the turn in progress, 'next' waits for
  // it to end; left out, the runner's own default. `queue: true` is today's 'next' (kept for the
  // callers that pass it); an explicit `priority` wins. `by`: the person who sent it, recorded as
  // the turn's sender when the harness consumes it (12, A3).
  send(
    key: string,
    text: string,
    opts?: { priority?: 'now' | 'next'; queue?: boolean; by?: string },
  ): Promise<'sent' | 'parked'>;
  // The owner's answers to a pending question call, as `send`.
  answer(key: string, callId: string, answers: OwnerAnswerItem[]): Promise<'delivered' | 'parked'>;
  // An event of the owner's own into the session's transcript and room — a
  // draft of its deliverable, a note — beside what the model emits. Throws when the event did not
  // land (no relay, or the append failed): a caller that echoes a person's message sends nothing
  // then (_plans/mvp-rework/02-base-conversation.md, A3). `opensTurn`: the event starts a new turn
  // (a person's message that is delivered), so the reply that follows is grouped under it.
  emit(key: string, event: SessionEventBody, opts?: EmitOptions): Promise<void>;
  interrupt(key: string): Promise<void>;
  // Ends the session. Its transcript and resume anchor are kept.
  close(key: string): Promise<void>;
  // Forgets the resume anchor: the next open starts a new transcript.
  forget(key: string): Promise<void>;
  isOpen(key: string): boolean;
  // A feature's handler for its parked sessions (by key prefix). A CR's
  // tickets register none, so a CR's session behaves as it always has.
  onParked(feature: string, handler: FeatureParkHandler): void;
}

let _impl: SessionHost | undefined;

export function registerSessionHost(impl: SessionHost): void {
  _impl = impl;
}

export function getSessionHost(): SessionHost {
  if (!_impl) {
    throw new Error('SessionHost not wired. Call wireApiPorts() first.');
  }
  return _impl;
}

export function resetSessionHost(): void {
  _impl = undefined;
}
