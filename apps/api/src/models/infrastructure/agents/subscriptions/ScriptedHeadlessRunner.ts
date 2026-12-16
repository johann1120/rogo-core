// A headless run played from a script, for the e2e specs that need a doer's or a reviewer's
// session to say exactly what a model would — submit this payload, be refused for that, answer
// the next prompt — with the real host around it: the submit gate, the ready-for-review turn, the
// obligation judge and every bound the host sets (in-session-doer-validation, Final verification).
// The Null agent never reaches the host and the plain `SUBSCRIPTION_STUB` steps never end a turn;
// this does both.
//
// It is a step of the subscription stub (`{ "scripted": true }`, `StubSubscriptionRunners.ts`),
// so it is refused in production with it and staged on the worker the same way. Its script is
// per change request and activity, read when the run starts:
//
//   $DATA_DIR/e2e-scripts/<changeRequestId>/<activityType>.json
//
//   { "turns": [
//       { "expectPrompt": ["Obligations you answer"],
//         "calls": [ { "tool": "submit_design", "input": { … }, "expect": "accepted" } ],
//         "expectFollowUp": ["Are you ready to be reviewed"] },
//       { "expectPrompt": ["An independent check"],
//         "calls": [ { "tool": "submit_design", "input": { … },
//                      "expect": { "refusedContaining": ["gives no reason"] } } ] } ] }
//
// Each turn calls its session tools in order, through the run's own `sessionTools` — the same
// handlers a harness's tool host calls, the input checked against the tool's schema first as the
// SDK checks it — then ends the turn: `onTurnEnd` while the run's `maxFollowUps` lets a follow-up
// through, `onFollowUpBoundReached` once it does not. A string is the next turn's prompt; null ends
// the run. `expectPrompt` is checked against the turn's prompt — the run's prompt and system
// prompt on the first turn, the follow-up that started it on every other — and `expectFollowUp`
// against the follow-up this turn's end sends. A follow-up the script has no turn for, a turn the
// run never reaches, a tool answer other than the one expected: each fails the run, naming what.
//
// The turns it returns are real `CapturedTurn`s — each call with its `isError` and result text —
// so the submit evidence, `last_rejection` and `agent_turns` read as they would for a model. And
// what each run came to is appended to `<activityType>.runs.ndjson` beside the script, because a
// run that fails after an accepted submit is delivered anyway (the host keeps the payload): the
// spec reads that file to know the script ran as written.
//
// For a person stepping in (_plans/mvp-rework/04-join-any-session.md, "Missing test ability"):
// a call may wait `delayMs` before it is made (a run still running when the spec steps in); the
// script may name the provider `sessionId` its run takes, which `onSessionStarted` is told before
// the first turn; the run's `intervention` is asked before every call and at every turn end, and
// a run it stops returns `stopReason: 'stepped_in'` with no turn end asked; a note waiting at a
// turn end is the next turn's prompt; a run handed `resume` plays the script's `resumed` turns
// instead, their first `expectPrompt` checked against the continuation it was given; and every
// call and turn is told to `onEvent` as the run's thread.
//
// For a model asking the person (_plans/mvp-rework/05-asking-the-person.md, "Test seams"): a
// script may instead hold `runs: [{ expectResume?, turns }]`, one per run of the step — run N
// plays `runs[N]`, N the count of lines the runs file already holds — and names one session per
// change request and activity (`scripted-<cr>-<activity>`, or its `sessionId`). A run whose
// `resume` does not match `expectResume` (default false) fails before its first turn, naming both.

import { appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { errorMessage, oneLine, splitLines } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import {
  toolCategoryFor,
  toolLabelFor,
} from '../../../../agent-execution/core/agent-sessions/session-event-envelope.js';
import type {
  CapturedToolCall,
  CapturedTurn,
} from '../../../../agent-execution/core/domain/agent.js';
import {
  HeadlessRunError,
  type IHeadlessAgentRunner,
  type RunParams,
  type RunResult,
  type SessionToolContext,
  type SessionToolServer,
  withHostStop,
} from '../../../../agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { noRun } from '../../../../agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import {
  callScriptTool,
  findScriptTool,
  hostedToolNames,
  scriptToolWireName,
} from '../../../../agent-execution/infrastructure/agents/harnesses/scripted/script-tool-call.js';
import { ActivityCancelledError } from '../../../../change-requests/core/domain/cancellation.js';
import { absentOn } from '../../../../shared/core/domain/absent-on.js';

// Under `$DATA_DIR`: the one path the spec's `docker exec` and the worker's runs share.
export const E2E_SCRIPTS_DIR = 'e2e-scripts';

// What a captured call keeps of its result, as the harnesses bound it.
const RESULT_SUMMARY_MAX = 2000;

const callSchema = z.object({
  // The tool's bare name (`submit_design`), as the contract's server hosts it.
  tool: z.string().min(1),
  input: z.record(z.string(), z.unknown()),
  expect: z
    .union([
      z.literal('accepted'),
      z.object({ refusedContaining: z.array(z.string().min(1)).min(1) }),
    ])
    .default('accepted'),
  // How long the model "thinks" before it makes the call.
  delayMs: z.number().int().nonnegative().default(0),
});

const turnSchema = z.object({
  // What the model says at the end of the turn.
  text: z.string().default(''),
  calls: z.array(callSchema).default([]),
  expectPrompt: z.array(z.string().min(1)).default([]),
  expectFollowUp: z.array(z.string().min(1)).default([]),
  // How long the turn runs on after its last call before it ends.
  delayMs: z.number().int().nonnegative().default(0),
});

// One run of the step, in a script that plays one per run (_plans/mvp-rework/05-asking-the-person.md,
// "Test seams"): `expectResume` says whether the run must be handed `resume` (the answer to an ask
// resumes the asking session) or must start fresh.
const scriptRunSchema = z.object({
  expectResume: z.boolean().default(false),
  turns: z.array(turnSchema).min(1),
});

const singleScriptSchema = z.object({
  // The provider session id a fresh run takes; absent: `scripted-<record id>`.
  sessionId: z.string().min(1).optional(),
  turns: z.array(turnSchema).min(1),
  // Played instead of `turns` when the run is handed `resume` (a carried-on or resumed drive).
  resumed: z.object({ turns: z.array(turnSchema).min(1) }).optional(),
});

// One script per run of the step: run N plays `runs[N]`, N the count of runs the runs file
// already holds. The session id is stable per change request and activity (absent: `scripted-
// <change request>-<activity>`), so a resumed run names the session the first one started.
const multiScriptSchema = z.object({
  sessionId: z.string().min(1).optional(),
  runs: z.array(scriptRunSchema).min(1),
});

export const runScriptSchema = z.union([singleScriptSchema, multiScriptSchema]);
export type RunScript = z.infer<typeof runScriptSchema>;
type SingleScript = z.infer<typeof singleScriptSchema>;
type MultiScript = z.infer<typeof multiScriptSchema>;
type ScriptTurn = SingleScript['turns'][number];
type ScriptCall = ScriptTurn['calls'][number];

function isMultiScript(script: RunScript): script is MultiScript {
  return 'runs' in script;
}

/** Where the script of one change request's activity lives. */
export function scriptPathOf(
  dataDir: string,
  changeRequestId: string,
  activityType: string,
): string {
  return path.join(dataDir, E2E_SCRIPTS_DIR, changeRequestId, `${activityType}.json`);
}

/** Where what each run of it came to is appended, one JSON line per run. */
export function runsPathOf(dataDir: string, changeRequestId: string, activityType: string): string {
  return path.join(dataDir, E2E_SCRIPTS_DIR, changeRequestId, `${activityType}.runs.ndjson`);
}

export function parseRunScript(raw: string, source: string): RunScript {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`scripted run: ${source} is not valid JSON: ${String(error)}`);
  }
  const script = runScriptSchema.safeParse(parsed);
  if (!script.success) {
    throw new Error(`scripted run: ${source} is not a script: ${script.error.message}`);
  }
  return script.data;
}

// What one run came to, as the runs file records it.
export interface ScriptedRunOutcome {
  readonly ok: boolean;
  readonly activityRecordId: string | null;
  readonly turns: number;
  readonly followUps: number;
  readonly error?: string;
  // Set when a person stepped in and the run stopped (04).
  readonly stopped?: 'stepped_in';
  // The provider session it ran on, and whether it resumed one.
  readonly sessionId?: string;
  readonly resumed?: boolean;
  readonly at: string;
}

export interface ScriptedHeadlessRunnerOptions {
  readonly dataDir: string;
}

// What a run has played so far.
interface Played {
  readonly turns: CapturedTurn[];
  followUps: number;
  // A person stepped in and the run stopped at a boundary.
  stopped: boolean;
}

// The run stopped at a boundary because a person stepped in.
class SteppedIn extends Error {}

// A script that does not hold: the run fails naming it.
class ScriptMismatch extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScriptMismatch';
  }
}

export class ScriptedHeadlessRunner implements IHeadlessAgentRunner {
  constructor(private readonly options: ScriptedHeadlessRunnerOptions) {}

  async run(params: RunParams): Promise<RunResult> {
    const context = params.decisionContext;
    const crId = context?.changeRequestId ?? null;
    if (context === undefined || crId === null) {
      throw this.failure('scripted run: the run names no change request to read a script for', []);
    }
    const scriptPath = scriptPathOf(this.options.dataDir, crId, context.activityType);
    const raw = await readOrNull(scriptPath);
    if (raw === null) throw this.failure(`scripted run: no script at ${scriptPath}`, []);
    const script = parseRunScript(raw, scriptPath);
    const played: Played = { turns: [], followUps: 0, stopped: false };
    const plan = isMultiScript(script)
      ? await this.multiRunPlan(script, params, crId, context.activityType)
      : singleRunPlan(script, params, context.activityRecordId);
    const { resumed, sessionId } = plan;
    const record = (outcome: { ok: boolean; error?: string }) =>
      this.recordOutcome(crId, context.activityType, {
        ...outcome,
        activityRecordId: context.activityRecordId,
        turns: played.turns.length,
        followUps: played.followUps,
        ...(played.stopped && { stopped: 'stepped_in' as const }),
        sessionId,
        resumed,
        at: new Date().toISOString(),
      });
    try {
      await params.onSessionStarted?.({
        providerSessionId: sessionId,
        link: {
          harness: params.resumeLink?.harness ?? 'claude_code',
          model: params.model,
          cwd: params.cwd,
          lookOnly: params.lookOnly === 'checked',
        },
      });
      if (plan.mismatch !== null) throw new ScriptMismatch(plan.mismatch);
      // A resumed drive's session already holds the task and the system prompt: its first prompt
      // is the continuation alone.
      const first = resumed
        ? params.prompt
        : [params.prompt, params.systemPromptAppend ?? ''].join('\n\n');
      await this.play(params, plan.turns, first, played);
    } catch (error) {
      if (error instanceof ActivityCancelledError) throw error;
      const message = errorMessage(error);
      await record({ ok: false, error: message });
      throw this.failure(message, played.turns, played.followUps, params, sessionId);
    }
    await record({ ok: true });
    return {
      ...this.resultOf(params, played.turns, played.followUps, sessionId),
      // The caller's own stop (`hostStop`) over a turn that ended on its own, as every runner.
      stopReason: played.stopped ? 'stepped_in' : withHostStop('end_turn', params),
    };
  }

  // Every turn of the script, each followed by its turn end; what was played is kept on `played`
  // as it goes, so a run that fails part-way still reports its turns. A step-in stops it at the
  // next boundary — before a call, or at a turn end — with no turn end asked.
  private async play(
    params: RunParams,
    turns: readonly ScriptTurn[],
    firstPrompt: string,
    played: Played,
  ): Promise<void> {
    let prompt = firstPrompt;
    let index = 0;
    try {
      for (const turn of turns) {
        index += 1;
        const n = index;
        expectContains(prompt, turn.expectPrompt, `turn ${String(n)}'s prompt`);
        await playTurn(params, turn, n, played.turns);
        await pause(turn.delayMs, params.signal, params.intervention);
        stopIfSteppedIn(params);
        // A note waiting at the turn end is the next turn's prompt, before any follow-up.
        const note = params.intervention?.takeNote() ?? null;
        const next = note ?? (await this.endTurn(params, played.turns, turn, played.followUps));
        const isLast = n === turns.length;
        if (next === null) {
          expectEnd(turn, n, turns.length);
          return;
        }
        if (note === null) played.followUps += 1;
        if (isLast) {
          throw new ScriptMismatch(
            `scripted run: after its last turn the run was told: ${oneLine(next, ONE_LINE_MAX)}`,
          );
        }
        if (note === null) {
          expectContains(next, turn.expectFollowUp, `the follow-up after turn ${String(n)}`);
        }
        prompt = next;
      }
    } catch (error) {
      if (!(error instanceof SteppedIn)) throw error;
      played.stopped = true;
    }
  }

  // The turn's end, as a runner keeps `maxFollowUps`: asked while a follow-up can still be sent,
  // told of the bound once it cannot. Null ends the run.
  private async endTurn(
    params: RunParams,
    turns: readonly CapturedTurn[],
    turn: ScriptTurn,
    followUps: number,
  ): Promise<string | null> {
    const snapshot = { trigger: 'end_turn' as const, turns: [...turns], finalText: turn.text };
    if (params.onTurnEnd === undefined) return null;
    if (followUps >= (params.maxFollowUps ?? 0)) {
      await params.onFollowUpBoundReached?.(snapshot);
      return null;
    }
    return await params.onTurnEnd(snapshot);
  }

  private resultOf(
    params: RunParams,
    turns: readonly CapturedTurn[],
    followUps: number,
    sessionId: string,
  ): RunResult {
    return {
      ...noRun(),
      sessionId,
      model: params.model,
      finalText: turns.at(-1)?.text ?? '',
      numTurns: turns.length,
      turns: [...turns],
      transcript: turns.flatMap((turn) => [
        ...turn.toolCalls.map((call) => ({
          turn: turn.index,
          type: 'tool_use' as const,
          toolName: call.name,
        })),
        { turn: turn.index, type: 'assistant' as const, text: turn.text ?? '' },
      ]),
      ...(followUps > 0 && { followUps }),
    };
  }

  // `bad_request`: a script and a run that disagree is not a reason to fail over — the step
  // parks, naming it.
  private failure(
    message: string,
    turns: readonly CapturedTurn[],
    followUps = 0,
    params?: RunParams,
    sessionId?: string,
  ): HeadlessRunError {
    const partial =
      params === undefined
        ? null
        : {
            ...this.resultOf(params, turns, followUps, sessionId ?? 'scripted-run'),
            stopReason: 'error' as const,
          };
    return new HeadlessRunError(new Error(message), partial, { errorClass: 'bad_request' });
  }

  // The run a one-script-per-run script plays: the next one the runs file has not recorded.
  private async multiRunPlan(
    script: MultiScript,
    params: RunParams,
    crId: string,
    activityType: string,
  ): Promise<RunPlan> {
    const index = await this.runsSoFar(crId, activityType);
    const stable = script.sessionId ?? `scripted-${crId}-${activityType}`;
    const resumed = params.resume !== undefined;
    const sessionId = resumed && params.forkSession !== true ? params.resume : stable;
    const run = script.runs.at(index);
    if (run === undefined) {
      return {
        turns: [],
        resumed,
        sessionId: sessionId ?? stable,
        mismatch: `scripted run: run ${String(index + 1)} of the step has no script (it scripts ${String(script.runs.length)})`,
      };
    }
    const expected = run.expectResume ? 'to resume a session' : 'a fresh start';
    const was = resumed ? 'handed resume' : 'started fresh';
    const mismatch =
      run.expectResume === resumed
        ? null
        : `scripted run: run ${String(index + 1)} expected ${expected} and was ${was}`;
    return { turns: run.turns, resumed, sessionId: sessionId ?? stable, mismatch };
  }

  // How many runs of the step the runs file already holds.
  private async runsSoFar(crId: string, activityType: string): Promise<number> {
    const raw = await readOrNull(runsPathOf(this.options.dataDir, crId, activityType));
    if (raw === null) return 0;
    return splitLines(raw).filter((line) => line.trim() !== '').length;
  }

  private async recordOutcome(
    crId: string,
    activityType: string,
    outcome: ScriptedRunOutcome,
  ): Promise<void> {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- under DATA_DIR, from ids.
    await appendFile(
      runsPathOf(this.options.dataDir, crId, activityType),
      `${JSON.stringify(outcome)}\n`,
    );
  }
}

async function readOrNull(file: string): Promise<string | null> {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- under DATA_DIR, from ids.
    return await readFile(file, 'utf8');
  } catch (error: unknown) {
    // Not there is no outcome; any other failure is thrown, never read as one.
    absentOn(error);
    return null;
  }
}

// One turn: its calls in order, each answered as its expectation says or the run fails. The turn
// is on `turns` from its first call, so a run that fails inside it still reports the call.
async function playTurn(
  params: RunParams,
  turn: ScriptTurn,
  index: number,
  turns: CapturedTurn[],
): Promise<void> {
  const captured: CapturedTurn = {
    index,
    text: turn.text,
    textBytes: Buffer.byteLength(turn.text, 'utf8'),
    toolCalls: [],
    startedAt: new Date().toISOString(),
    endedAt: new Date().toISOString(),
  };
  turns.push(captured);
  for (const [n, call] of turn.calls.entries()) {
    await pause(call.delayMs, params.signal, params.intervention);
    // A boundary: no call is pending before this one is made.
    stopIfSteppedIn(params);
    params.onProgress?.({ kind: 'tool_use', turn: index });
    const callId = `${String(index)}.${String(n + 1)}`;
    params.onEvent?.({
      kind: 'tool.started',
      actor: 'agent',
      refId: `scripted-${callId}`,
      toolName: call.tool,
      category: toolCategoryFor(call.tool),
      label: toolLabelFor(call.tool, call.input),
      input: call.input,
    });
    const answered = await callTool(params.sessionTools, call, callId);
    params.onEvent?.({
      kind: 'tool.ended',
      actor: 'agent',
      refId: `scripted-${callId}`,
      outcome: answered.isError === true ? 'error' : 'ok',
      ...(answered.resultSummary !== undefined && { summary: answered.resultSummary }),
    });
    captured.toolCalls.push(answered);
    captured.endedAt = new Date().toISOString();
    expectAnswer(call, answered, `turn ${String(index)} call ${String(n + 1)} (${call.tool})`);
  }
  if (turn.text !== '') {
    params.onEvent?.({
      kind: 'agent.text',
      actor: 'agent',
      refId: `scripted-text-${String(index)}`,
      text: turn.text,
      state: 'done',
    });
  }
  params.onProgress?.({ kind: 'assistant', turn: index });
}

// What one run plays, the session it names, and whether the script holds for it.
interface RunPlan {
  readonly turns: readonly ScriptTurn[];
  readonly resumed: boolean;
  readonly sessionId: string;
  // Why the run fails before its first turn, or null.
  readonly mismatch: string | null;
}

// A single-script run: its `resumed` turns when handed `resume` and it has them, else its turns.
function singleRunPlan(script: SingleScript, params: RunParams, recordId: string | null): RunPlan {
  const resumed = params.resume !== undefined && script.resumed !== undefined;
  return {
    turns: resumed ? (script.resumed?.turns ?? script.turns) : script.turns,
    resumed,
    sessionId: sessionIdOf(params, script, recordId),
    mismatch: null,
  };
}

// The provider session the run takes: the one it resumes, else the script's, else one per record.
function sessionIdOf(params: RunParams, script: SingleScript, recordId: string | null): string {
  if (params.resume !== undefined && params.forkSession !== true) return params.resume;
  if (params.forkSession === true) return params.sessionId ?? `scripted-fork-${recordId ?? 'run'}`;
  return script.sessionId ?? params.sessionId ?? `scripted-${recordId ?? 'run'}`;
}

function stopIfSteppedIn(params: RunParams): void {
  if (params.intervention?.shouldStop() === true) throw new SteppedIn('a person stepped in');
}

// A wait the run's cancel cuts short. The model "thinking" with no tool call pending, so a step-in
// ends it at once (`onStepIn`, as the Claude runner interrupts a model request): the boundary
// right after it then decides whether the run stops (no submit accepted) or goes on.
async function pause(
  ms: number,
  signal: AbortSignal | undefined,
  intervention?: RunParams['intervention'],
): Promise<void> {
  if (ms <= 0) return;
  if (signal?.aborted === true) throw new ActivityCancelledError();
  await new Promise<void>((resolve, reject) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    const onAbort = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(new ActivityCancelledError());
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
    intervention?.onStepIn(finish);
  });
}

// A headless tool call's context: no viewer for its events, no owner to ask.
function toolContext(callId: string): SessionToolContext {
  return {
    callId,
    emitEvent: () => {
      // no viewer: a headless run's events go nowhere
    },
    awaitOwnerAnswer: () =>
      Promise.reject(new Error('scripted run: a headless run has no owner to ask')),
  };
}

// The call as a harness's tool host makes it (`script-tool-call.ts`, shared with the hosted
// scripted runner), captured as a model's call is.
async function callTool(
  server: SessionToolServer | undefined,
  call: ScriptCall,
  callId: string,
): Promise<CapturedToolCall> {
  const def = findScriptTool(server, call.tool);
  if (server === undefined || def === undefined) {
    throw new ScriptMismatch(
      `scripted run: the run hosts no tool '${call.tool}' (hosted: ${hostedToolNames(server)})`,
    );
  }
  const answer = await callScriptTool(def, call.input, toolContext(`scripted-${callId}`));
  return {
    toolUseId: `scripted-${callId}`,
    name: scriptToolWireName(server, def.name),
    input: call.input,
    resultSummary: answer.text.slice(0, RESULT_SUMMARY_MAX),
    isError: answer.isError,
  };
}

// The run ended after turn `n`: right only on the last turn, and when that turn expected nothing
// more.
function expectEnd(turn: ScriptTurn, n: number, of: number): void {
  if (n < of) {
    throw new ScriptMismatch(
      `scripted run: the run ended after turn ${String(n)} of ${String(of)}`,
    );
  }
  if (turn.expectFollowUp.length > 0) {
    throw new ScriptMismatch(
      `scripted run: turn ${String(n)} expected a follow-up containing ${JSON.stringify(turn.expectFollowUp)}; none was sent`,
    );
  }
}

function expectAnswer(call: ScriptCall, captured: CapturedToolCall, what: string): void {
  const said = captured.resultSummary ?? '';
  if (call.expect === 'accepted') {
    if (captured.isError === true) {
      throw new ScriptMismatch(
        `scripted run: ${what} was expected accepted and was refused: ${oneLine(said, ONE_LINE_MAX)}`,
      );
    }
    return;
  }
  if (captured.isError !== true) {
    throw new ScriptMismatch(`scripted run: ${what} was expected refused and was accepted`);
  }
  expectContains(said, call.expect.refusedContaining, `${what}'s refusal`);
}

function expectContains(text: string, wanted: readonly string[], what: string): void {
  const missing = wanted.filter((part) => !text.includes(part));
  if (missing.length > 0) {
    throw new ScriptMismatch(
      `scripted run: ${what} does not contain ${JSON.stringify(missing)}: ${oneLine(text, ONE_LINE_MAX)}`,
    );
  }
}

// A message bounded for a log line and a run's error.
const ONE_LINE_MAX = 600;
