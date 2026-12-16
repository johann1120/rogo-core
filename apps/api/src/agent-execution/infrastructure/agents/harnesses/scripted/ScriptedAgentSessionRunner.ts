// A hosted session played from a script, for the specs that need a conversation to answer the way a
// model would — stream a reply, call a session tool, ask the person and wait, end — with the real
// host, bridge, transcript and tools around it (_plans/mvp-rework/02-base-conversation.md, B1).
//
// Not a harness: a port wrapper beside `record-replay/`, registered in the override slot
// (`registerAgentSessionRunner`) so it shadows every harness and no hosted agent reaches an SDK.
// Selected by `AGENT_SESSION_SCRIPTED=true` and refused in production, as the subscription stub is.
// Modelled on the headless `ScriptedHeadlessRunner`, whose tool-call routine it shares
// (`script-tool-call.ts`).
//
// The script, first found wins, read at every open:
//
//   $DATA_DIR/e2e-scripts/sessions/<sessionKey>.json
//   $DATA_DIR/e2e-scripts/sessions/<feature>.json     (the key's prefix; `ticket` for a ticket's key)
//
//   { "turns": [
//       { "on": "open", "expect": ["Read the work item"],
//         "steps": [ { "say": "Reading the code.", "chunks": 3 },
//                    { "tool": "update_proposal", "input": { … } },
//                    { "tool": "ask_owner", "input": { … } },
//                    { "tool": "mcp__rogo-work__explain_work_item", "input": { "id": "…" } },
//                    { "tool": "Read", "label": "read x", "ms": 300 },
//                    { "questions": [ { "id": "Q1", "question": "…" } ] },
//                    { "wait": 300 }, { "hang": true }, { "error": "…" }, { "end": true } ] },
//       { "on": "message", "expect": ["Also on the credit notes"], "steps": [ { "say": "Noted." } ] },
//       { "on": "resume", "expectResume": "scripted-run-1", "steps": [ { "say": "Back." } ] },
//       { "on": "fork", "steps": [ { "say": "A copy." } ] } ] }
//
// A `tool` step names a session tool by its bare or wire name, or a mounted Rogo toolset's tool by
// its wire name only (`AgentSessionParams.toolsets`, 11-rogo-toolsets R1).
//
// Turns are consumed in order per session key, across opens (the cursor is kept in this process).
// A turn plays on its trigger: `open` (a first open), `resume` (an open with a resume anchor —
// another process's session too, a headless run's a person stepped into), `fork` (an open that
// forks the anchor, `forkSession`) or `message` (`sendUserMessage`). `expectResume` names the
// provider session a `resume` or `fork` open must start from (04-join-any-session). `expect` substrings are checked against what came in — the prompt
// and the system prompt on an open, the message otherwise. No next turn, a turn for another
// trigger, or a failed `expect` ends the session with a terminal `error` naming it: fail loud,
// never a silent no-op. Each played turn appends `{turn, on, ok, error?, at}` to
// `<script>.runs.ndjson` beside the script, so a spec reads what ran.
//
// Each turn emits `session.status thinking`, its steps, then `idle` (not after `hang`); `error` and
// `end` emit `idle` right before the terminal, as the port's lifecycle contract says. An asked
// `agent.questions` is followed by `waiting_owner` naming the batch, and the last answer goes back
// to `thinking`, as the real session does. `close()` (a park) resolves open asks `{ pending: true }`
// and stops the turn's step loop, so no step after a parked ask runs.

import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { oneLine } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import { getLogger } from '../../../../../logger.js';
import {
  toolCategoryFor,
  toolLabelFor,
} from '../../../../core/agent-sessions/session-event-envelope.js';
import { featureOfSessionKey } from '../../../../core/domain/session-key.js';
import type {
  AgentSession,
  AgentSessionParams,
  AgentSessionResult,
  IAgentSessionRunner,
  OwnerAnswer,
  OwnerAnswerItem,
  SessionCloseCause,
  SessionEventBody,
} from '../../../../core/ports/AgentSessionRunner.port.js';
import type {
  SessionToolContext,
  SessionToolServer,
} from '../../../../core/ports/session-tools.js';
import {
  callScriptTool,
  findSessionScriptTool,
  hostedToolNames,
  scriptToolWireName,
} from './script-tool-call.js';

// Under `$DATA_DIR`, beside the headless scripts (`e2e-scripts/<crId>/…`).
export const SESSION_SCRIPTS_DIR = path.join('e2e-scripts', 'sessions');

// The script name a key with no feature prefix (a CR ticket's) falls back to.
export const TICKET_SCRIPT_NAME = 'ticket';

// What a tool's summary keeps of its result on `tool.ended`.
const SUMMARY_MAX = 2000;

// ── The script ──────────────────────────────────────────────────────────────

const sayStep = z.strictObject({
  say: z.string(),
  // `agent.text.delta` × chunks, then one `agent.text` done — as Claude streams.
  chunks: z.number().int().positive().default(1),
  // Pause between chunks, so a viewer sees the reply stream.
  ms: z.number().int().nonnegative().default(0),
});
const toolStep = z.strictObject({
  // A session tool by bare or wire name; with `label`, a built-in the session does not host.
  // A mounted Rogo toolset's tool by its wire name only (`mcp__rogo-work__explain_work_item`).
  tool: z.string().min(1),
  input: z.record(z.string(), z.unknown()).default({}),
  label: z.string().min(1).optional(),
  // How long a built-in runs.
  ms: z.number().int().nonnegative().default(0),
});
const questionsStep = z.strictObject({
  // An answerable batch with no tool, for a purpose that has no `ask_owner` (target chat).
  questions: z.array(z.looseObject({ id: z.string().min(1) })).min(1),
});
const waitStep = z.strictObject({ wait: z.number().int().nonnegative() });
const hangStep = z.strictObject({ hang: z.literal(true) });
const errorStep = z.strictObject({ error: z.string().min(1) });
const endStep = z.strictObject({ end: z.literal(true) });

const stepSchema = z.union([
  sayStep,
  toolStep,
  questionsStep,
  waitStep,
  hangStep,
  errorStep,
  endStep,
]);

const turnSchema = z.strictObject({
  on: z.enum(['open', 'resume', 'fork', 'message']),
  expect: z.array(z.string().min(1)).default([]),
  // The provider session id a `resume` or `fork` open must carry.
  expectResume: z.string().min(1).optional(),
  steps: z.array(stepSchema).default([]),
});

export const sessionScriptSchema = z.strictObject({ turns: z.array(turnSchema).min(1) });
export type SessionScript = z.infer<typeof sessionScriptSchema>;
type ScriptTurn = SessionScript['turns'][number];
type ScriptStep = ScriptTurn['steps'][number];
type Trigger = ScriptTurn['on'];

// Parsed fail-loud: bad JSON, a shape that is not a script, or a `tool` step naming neither a
// session tool (its own by bare or wire name, a mounted toolset's by wire name) nor carrying a
// `label` (a misspelled tool never becomes a fake built-in).
export function parseSessionScript(
  raw: string,
  source: string,
  tools: SessionToolServer | undefined,
  toolsets?: readonly SessionToolServer[],
): SessionScript {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`scripted session: ${source} is not valid JSON: ${String(error)}`);
  }
  const script = sessionScriptSchema.safeParse(parsed);
  if (!script.success) {
    throw new Error(`scripted session: ${source} is not a script: ${script.error.message}`);
  }
  for (const [t, turn] of script.data.turns.entries()) {
    for (const [s, step] of turn.steps.entries()) {
      if (!('tool' in step) || step.label !== undefined) continue;
      if (findSessionScriptTool(tools, toolsets, step.tool) !== undefined) continue;
      throw new Error(
        `scripted session: ${source} turn ${String(t + 1)} step ${String(s + 1)} names tool ` +
          `'${step.tool}', which the session does not host ` +
          `(hosted: ${hostedToolNames(tools, toolsets)}) ` +
          'and which has no label',
      );
    }
  }
  return script.data;
}

// Where a key's script is looked for, first found wins.
export function sessionScriptCandidates(dataDir: string, sessionKey: string): string[] {
  const dir = path.join(dataDir, SESSION_SCRIPTS_DIR);
  const feature = featureOfSessionKey(sessionKey) ?? TICKET_SCRIPT_NAME;
  return [path.join(dir, `${sessionKey}.json`), path.join(dir, `${feature}.json`)];
}

// Where what each turn of a script came to is appended.
export function sessionRunsPathOf(scriptPath: string): string {
  return scriptPath.replace(/\.json$/, '.runs.ndjson');
}

// One line of the runs file.
export interface ScriptedTurnOutcome {
  readonly key: string;
  readonly turn: number;
  readonly on: Trigger;
  readonly ok: boolean;
  readonly error?: string;
  readonly at: string;
}

// ── The session ─────────────────────────────────────────────────────────────

// Where a key's turns have got to, across opens.
interface Cursor {
  next: number;
}

interface SessionSetup {
  readonly id: string;
  readonly key: string;
  readonly params: AgentSessionParams;
  readonly script: SessionScript;
  readonly scriptPath: string;
  readonly cursor: Cursor;
}

interface PendingAsk {
  resolve: (answer: OwnerAnswer) => void;
  expected: Set<string>;
  answers: Map<string, OwnerAnswerItem>;
}

// A turn's step loop stops on a close, an interrupt or a terminal.
class TurnStopped extends Error {}

class ScriptedAgentSession implements AgentSession {
  readonly id: string;
  private readonly key: string;
  private readonly params: AgentSessionParams;
  private readonly script: SessionScript;
  private readonly scriptPath: string;
  private readonly cursor: Cursor;
  private readonly providerSessionId: string;

  // The single-consumer stream.
  private readonly queue: SessionEventBody[] = [];
  private readonly waiters: ((r: IteratorResult<SessionEventBody>) => void)[] = [];
  private eventsConsumed = false;
  // A terminal is queued: the stream ends once it is read.
  private terminalQueued = false;
  private streamDone = false;

  private closed = false;
  private terminal = false;
  private running = false;
  private interruptRequested = false;
  // Turns run one at a time; a message during a turn waits for it.
  private chain: Promise<void> = Promise.resolve();
  private lastText = '';
  private toolCalls = 0;

  private readonly pendingAsks = new Map<string, PendingAsk>();
  private readonly questionBatches = new Map<string, Record<string, unknown>[]>();
  private readonly waitingOn = new Map<string, { kind: 'question' | 'approval'; refId: string }>();
  private readonly sleepers = new Set<() => void>();

  private resolveClosed!: (cause: SessionCloseCause) => void;
  private readonly closed_ = new Promise<SessionCloseCause>((resolve) => {
    this.resolveClosed = resolve;
  });
  private closedSettled = false;
  private resolveInitialized!: (id: string | null) => void;
  private readonly initialized_ = new Promise<string | null>((resolve) => {
    this.resolveInitialized = resolve;
  });
  private initializedSettled = false;

  constructor(setup: SessionSetup) {
    this.id = setup.id;
    this.key = setup.key;
    this.params = setup.params;
    this.script = setup.script;
    this.scriptPath = setup.scriptPath;
    this.cursor = setup.cursor;
    this.providerSessionId = providerSessionIdOf(setup.params);
  }

  // Called once by the runner: `started`, then the opening turn, off the caller's stack.
  start(): void {
    this.emit({
      kind: 'session.status',
      actor: 'system',
      status: 'started',
      providerSessionId: this.providerSessionId,
    });
    this.settleInitialized(this.providerSessionId);
    const trigger = openTriggerOf(this.params);
    const incoming = [this.params.initialPrompt, this.params.systemPromptAppend ?? ''].join('\n\n');
    this.enqueueTurn(trigger, incoming);
  }

  events(): AsyncIterable<SessionEventBody> {
    if (this.eventsConsumed) {
      throw new Error('events() is single-consumer and was already called.');
    }
    this.eventsConsumed = true;
    return {
      [Symbol.asyncIterator]: (): AsyncIterator<SessionEventBody> => ({
        next: (): Promise<IteratorResult<SessionEventBody>> => this.nextEvent(),
      }),
    };
  }

  sendUserMessage(
    text: string,
    _priority?: 'now' | 'next',
    meta?: { readonly by?: string },
  ): Promise<void> {
    if (this.closed || this.terminal) return Promise.resolve();
    this.enqueueTurn('message', text, meta?.by);
    return Promise.resolve();
  }

  // No permission steps in a script: nothing ever asks.
  answerPermission(): Promise<void> {
    return Promise.resolve();
  }

  answerOwnerQuestion(callId: string, answers: OwnerAnswerItem[]): Promise<void> {
    if (this.closed) return Promise.resolve();
    const pending = this.pendingAsks.get(callId);
    if (pending === undefined) return Promise.resolve();
    let accepted = false;
    for (const answer of answers) {
      if (pending.expected.has(answer.questionId) && !pending.answers.has(answer.questionId)) {
        pending.answers.set(answer.questionId, answer);
        accepted = true;
      }
    }
    const complete = pending.answers.size >= pending.expected.size;
    if (accepted) this.emitQuestionBatch(callId, complete ? 'answered' : 'partially_answered');
    if (complete) {
      this.pendingAsks.delete(callId);
      this.questionBatches.delete(callId);
      pending.resolve({ pending: false, answers: [...pending.answers.values()] });
    }
    return Promise.resolve();
  }

  initialized(): Promise<string | null> {
    return this.initialized_;
  }

  // Ends the running turn `idle`; the session stays open.
  interrupt(): Promise<void> {
    if (this.closed || !this.running) return Promise.resolve();
    this.interruptRequested = true;
    this.wakeSleepers();
    return Promise.resolve();
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.closed = true;
    for (const pending of this.pendingAsks.values()) {
      pending.resolve({
        pending: true,
        questionIds: [...pending.expected].filter((id) => !pending.answers.has(id)),
      });
    }
    this.pendingAsks.clear();
    this.wakeSleepers();
    this.endStream();
    this.settleClosed({ cause: 'cancelled' });
    return Promise.resolve();
  }

  onClosed(): Promise<SessionCloseCause> {
    return this.closed_;
  }

  // ── Turns ─────────────────────────────────────────────────────────────────

  // A message's sender is the turn's when its turn starts playing (12, A3), as a real harness tells
  // it on consuming the message.
  private enqueueTurn(trigger: Trigger, incoming: string, by?: string): void {
    this.chain = this.chain.then(() => {
      if (by !== undefined && !this.closed && !this.terminal) this.params.onMessageConsumed?.(by);
      return this.playNext(trigger, incoming);
    });
  }

  private async playNext(trigger: Trigger, incoming: string): Promise<void> {
    if (this.closed || this.terminal) return;
    const n = this.cursor.next + 1;
    const turn = this.script.turns[this.cursor.next];
    const mismatch = this.mismatchOf(turn, trigger, incoming, n);
    if (mismatch !== null || turn === undefined) {
      const error = mismatch ?? `scripted session: no turn ${String(n)}`;
      await this.record({ turn: n, on: trigger, ok: false, error });
      this.fail(error);
      return;
    }
    this.cursor.next += 1;
    this.running = true;
    this.interruptRequested = false;
    let error: string | undefined;
    try {
      error = await this.playTurn(turn);
    } finally {
      this.running = false;
    }
    await this.record({
      turn: n,
      on: trigger,
      ok: error === undefined,
      ...(error !== undefined && { error }),
    });
  }

  // Why the next turn cannot play on this trigger, or null.
  private mismatchOf(
    turn: ScriptTurn | undefined,
    trigger: Trigger,
    incoming: string,
    n: number,
  ): string | null {
    if (turn === undefined) {
      return (
        `scripted session: ${this.scriptPath} has no turn ${String(n)} for the ` +
        `${trigger} it got: ${oneLine(incoming, ONE_LINE_MAX)}`
      );
    }
    if (turn.on !== trigger) {
      return (
        `scripted session: ${this.scriptPath} turn ${String(n)} is on '${turn.on}'; ` +
        `the session got '${trigger}': ${oneLine(incoming, ONE_LINE_MAX)}`
      );
    }
    if (turn.expectResume !== undefined && turn.expectResume !== this.params.resume) {
      return (
        `scripted session: ${this.scriptPath} turn ${String(n)} expected to start from ` +
        `${turn.expectResume}; the open carried ${this.params.resume ?? 'no session'}`
      );
    }
    const missing = turn.expect.filter((part) => !incoming.includes(part));
    if (missing.length > 0) {
      return (
        `scripted session: ${this.scriptPath} turn ${String(n)} expected ` +
        `${JSON.stringify(missing)} in: ${oneLine(incoming, ONE_LINE_MAX)}`
      );
    }
    return null;
  }

  // The turn's steps; the error a step ended the session with, if any.
  private async playTurn(turn: ScriptTurn): Promise<string | undefined> {
    this.status('thinking');
    try {
      for (const step of turn.steps) {
        this.checkRunning();
        const outcome = await this.playStep(step);
        if (outcome === 'hang') return undefined;
        if (outcome !== undefined) return outcome.error;
      }
      this.checkRunning();
    } catch (error) {
      if (!(error instanceof TurnStopped)) throw error;
      // A close plays nothing more; an interrupt ends the turn as a turn ends.
      if (this.closed || this.terminal) return undefined;
    }
    this.status('idle');
    return undefined;
  }

  private checkRunning(): void {
    if (this.closed || this.terminal || this.interruptRequested) throw new TurnStopped();
  }

  // `hang` stops the turn with no `idle`; a terminal step reports how the session ended.
  private async playStep(step: ScriptStep): Promise<'hang' | { error?: string } | undefined> {
    if ('say' in step) {
      await this.say(step.say, step.chunks, step.ms);
      return undefined;
    }
    if ('tool' in step) {
      await this.tool(step);
      return undefined;
    }
    if ('questions' in step) {
      await this.questions(step.questions);
      return undefined;
    }
    if ('wait' in step) {
      await this.sleep(step.wait);
      return undefined;
    }
    if ('hang' in step) return 'hang';
    if ('error' in step) {
      this.fail(step.error);
      return { error: step.error };
    }
    this.end();
    return {};
  }

  private async say(text: string, chunks: number, ms: number): Promise<void> {
    const refId = randomUUID();
    for (const [i, delta] of splitInto(text, chunks).entries()) {
      if (i > 0) await this.sleep(ms);
      this.checkRunning();
      this.emit({ kind: 'agent.text.delta', actor: 'agent', refId, delta, transient: true });
    }
    this.emit({ kind: 'agent.text', actor: 'agent', refId, text, state: 'done' });
    this.lastText = text;
  }

  private async tool(step: Extract<ScriptStep, { tool: string }>): Promise<void> {
    this.toolCalls += 1;
    const refId = `${this.id}_call_${String(this.toolCalls)}`;
    const found = findSessionScriptTool(this.params.sessionTools, this.params.toolsets, step.tool);
    const startedAt = Date.now();
    if (found === undefined) {
      // A built-in the session does not host: only its started and ended, for the tool label.
      this.emit({
        kind: 'tool.started',
        actor: 'agent',
        refId,
        toolName: step.tool,
        category: toolCategoryFor(step.tool),
        label: step.label ?? toolLabelFor(step.tool, step.input),
        input: step.input,
      });
      await this.sleep(step.ms);
      this.checkRunning();
      this.emit({
        kind: 'tool.ended',
        actor: 'agent',
        refId,
        outcome: 'ok',
        durationMs: Date.now() - startedAt,
      });
      return;
    }
    const { server, def } = found;
    const wire = scriptToolWireName(server, def.name);
    this.emit({
      kind: 'tool.started',
      actor: 'agent',
      refId,
      toolName: wire,
      category: toolCategoryFor(wire),
      label: step.label ?? toolLabelFor(wire, step.input),
      input: step.input,
    });
    const answer = await callScriptTool(def, step.input, this.toolContext(refId));
    this.checkRunning();
    this.emit({
      kind: 'tool.ended',
      actor: 'agent',
      refId,
      outcome: answer.isError ? 'error' : 'ok',
      summary: answer.text.slice(0, SUMMARY_MAX),
      durationMs: Date.now() - startedAt,
    });
  }

  private async questions(questions: Record<string, unknown>[]): Promise<void> {
    this.toolCalls += 1;
    const refId = `${this.id}_questions_${String(this.toolCalls)}`;
    this.askQuestions(refId, questions);
    const ids = questions.map((q) => String(q['id']));
    await this.awaitOwnerAnswer(refId, ids);
    this.checkRunning();
  }

  // As the real session's tool host: events on this stream, an asked batch cached and waited on.
  private toolContext(callId: string): SessionToolContext {
    return {
      callId,
      ...(this.params.ticketId !== undefined && { ticketId: this.params.ticketId }),
      ...(this.params.correlationId !== undefined && { correlationId: this.params.correlationId }),
      emitEvent: (event: SessionEventBody): void => {
        if (event.kind === 'agent.questions' && event.status === 'asked') {
          this.askQuestions(event.refId, event.questions);
          return;
        }
        this.emit(event);
      },
      awaitOwnerAnswer: (id: string, questionIds: string[]): Promise<OwnerAnswer> =>
        this.awaitOwnerAnswer(id, questionIds),
      // An act's card (11-rogo-toolsets, A2): waited on as the real hosts wait on it.
      beginWaiting: (item) => {
        this.waitingOn.set(item.refId, item);
        this.emitWaitingStatus();
        return () => {
          if (this.waitingOn.delete(item.refId)) this.emitWaitingStatus();
        };
      },
    };
  }

  private askQuestions(refId: string, questions: Record<string, unknown>[]): void {
    this.questionBatches.set(refId, questions);
    this.emit({ kind: 'agent.questions', actor: 'agent', refId, questions, status: 'asked' });
    this.waitingOn.set(refId, { kind: 'question', refId });
    this.emitWaitingStatus();
  }

  private emitQuestionBatch(refId: string, status: 'partially_answered' | 'answered'): void {
    const questions = this.questionBatches.get(refId);
    if (questions === undefined) return;
    this.emit({ kind: 'agent.questions', actor: 'agent', refId, questions, status });
    if (status === 'answered' && this.waitingOn.delete(refId)) this.emitWaitingStatus();
  }

  private emitWaitingStatus(): void {
    const waiting = [...this.waitingOn.values()];
    if (waiting.length === 0) {
      this.status('thinking');
      return;
    }
    this.emit({
      kind: 'session.status',
      actor: 'system',
      status: 'waiting_owner',
      waitingOn: waiting,
    });
  }

  private awaitOwnerAnswer(callId: string, questionIds: string[]): Promise<OwnerAnswer> {
    if (questionIds.length === 0) return Promise.resolve({ pending: false, answers: [] });
    if (this.closed) return Promise.resolve({ pending: true, questionIds });
    return new Promise<OwnerAnswer>((resolve) => {
      this.pendingAsks.set(callId, { resolve, expected: new Set(questionIds), answers: new Map() });
    });
  }

  // ── Ends ──────────────────────────────────────────────────────────────────

  // A terminal `error`, `idle` right before it.
  private fail(reason: string): void {
    if (this.closed || this.terminal) return;
    this.terminal = true;
    this.status('idle');
    this.emit({ kind: 'session.status', actor: 'system', status: 'error', reason }, true);
    this.settleClosed({ cause: 'terminal' });
  }

  private end(): void {
    if (this.closed || this.terminal) return;
    this.terminal = true;
    this.status('idle');
    this.emit({ kind: 'session.status', actor: 'system', status: 'ended' }, true);
    const result: AgentSessionResult = {
      finalText: this.lastText,
      sessionId: this.providerSessionId,
    };
    this.settleClosed({ cause: 'terminal', result });
  }

  // ── The stream ────────────────────────────────────────────────────────────

  private status(status: 'thinking' | 'idle'): void {
    this.emit({ kind: 'session.status', actor: 'system', status });
  }

  private emit(event: SessionEventBody, terminal = false): void {
    if (this.closed || this.terminalQueued) return;
    if (terminal) this.terminalQueued = true;
    const waiter = this.waiters.shift();
    if (waiter === undefined) {
      this.queue.push(event);
      return;
    }
    waiter({ value: event, done: false });
    if (terminal) this.endStream();
  }

  private nextEvent(): Promise<IteratorResult<SessionEventBody>> {
    const value = this.queue.shift();
    if (value !== undefined) {
      if (this.terminalQueued && this.queue.length === 0) this.streamDone = true;
      return Promise.resolve({ value, done: false });
    }
    if (this.streamDone || this.closed) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }

  private endStream(): void {
    this.streamDone = true;
    if (this.closed) this.queue.length = 0;
    for (const waiter of this.waiters.splice(0)) waiter({ value: undefined, done: true });
  }

  private sleep(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const wake = (): void => {
        clearTimeout(timer);
        this.sleepers.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      this.sleepers.add(wake);
    });
  }

  private wakeSleepers(): void {
    // Deleting the current entry while iterating a Set is safe.
    for (const wake of this.sleepers) wake();
  }

  private settleInitialized(id: string | null): void {
    if (this.initializedSettled) return;
    this.initializedSettled = true;
    this.resolveInitialized(id);
  }

  private settleClosed(cause: SessionCloseCause): void {
    if (this.closedSettled) return;
    this.closedSettled = true;
    this.settleInitialized(null);
    this.resolveClosed(cause);
  }

  private async record(outcome: Omit<ScriptedTurnOutcome, 'key' | 'at'>): Promise<void> {
    const line: ScriptedTurnOutcome = { key: this.key, ...outcome, at: new Date().toISOString() };
    await appendLine(sessionRunsPathOf(this.scriptPath), line);
  }
}

// The provider session an open runs: the one it resumes, else a new one (a fork's is new too).
function providerSessionIdOf(params: AgentSessionParams): string {
  if (params.resume !== undefined && params.forkSession !== true) return params.resume;
  const prefix = params.forkSession === true ? 'scripted-fork-' : 'scripted-';
  return `${prefix}${randomUUID()}`;
}

// What an open plays: a first open, a resume of the anchor, or a fork of it.
function openTriggerOf(params: AgentSessionParams): Trigger {
  if (params.resume === undefined) return 'open';
  return params.forkSession === true ? 'fork' : 'resume';
}

// ── The runner ──────────────────────────────────────────────────────────────

export interface ScriptedAgentSessionRunnerOptions {
  readonly dataDir: string;
  // `NODE_ENV === 'production'`: the runner refuses to exist there.
  readonly production: boolean;
}

export class ScriptedAgentSessionRunner implements IAgentSessionRunner {
  private readonly cursors = new Map<string, Cursor>();
  private seq = 0;

  constructor(private readonly options: ScriptedAgentSessionRunnerOptions) {
    if (options.production) {
      throw new Error(
        'AGENT_SESSION_SCRIPTED is set in production — refusing to script hosted sessions',
      );
    }
  }

  async open(params: AgentSessionParams): Promise<AgentSession> {
    const key = params.sessionKey ?? params.ticketId;
    if (key === undefined) {
      throw new Error('scripted session: the open names no session key to read a script for');
    }
    const candidates = sessionScriptCandidates(this.options.dataDir, key);
    const found = await firstReadable(candidates);
    if (found === null) {
      throw new Error(`scripted session: no script for '${key}' at ${candidates.join(' or ')}`);
    }
    const script = parseSessionScript(found.raw, found.path, params.sessionTools, params.toolsets);
    let cursor = this.cursors.get(key);
    if (cursor === undefined) {
      cursor = { next: 0 };
      this.cursors.set(key, cursor);
    }
    this.seq += 1;
    const session = new ScriptedAgentSession({
      id: `scripted_ias_${String(this.seq)}`,
      key,
      params,
      script,
      scriptPath: found.path,
      cursor,
    });
    session.start();
    return session;
  }
}

async function firstReadable(
  paths: readonly string[],
): Promise<{ path: string; raw: string } | null> {
  for (const file of paths) {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- under DATA_DIR, from the key.
      return { path: file, raw: await readFile(file, 'utf8') };
    } catch (error: unknown) {
      // the next candidate
      getLogger().debug({ err: error, path: file }, 'scripted_session.script_unread');
    }
  }
  return null;
}

async function appendLine(file: string, line: unknown): Promise<void> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- under DATA_DIR, from the key.
  await mkdir(path.dirname(file), { recursive: true });
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- under DATA_DIR, from the key.
  await appendFile(file, `${JSON.stringify(line)}\n`);
}

// `text` in `n` pieces, none empty unless the text is.
function splitInto(text: string, n: number): string[] {
  const pieces = Math.max(1, Math.min(n, text.length));
  const size = Math.ceil(text.length / pieces);
  const out: string[] = [];
  for (let i = 0; i < pieces; i += 1) out.push(text.slice(i * size, (i + 1) * size));
  return out.filter((piece, i) => piece !== '' || i === 0);
}

const ONE_LINE_MAX = 400;
