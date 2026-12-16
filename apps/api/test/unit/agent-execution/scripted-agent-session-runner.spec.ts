// The scripted hosted session (_plans/mvp-rework/02-base-conversation.md, B1): a conversation played
// from a script under `$DATA_DIR/e2e-scripts/sessions/`, one turn per trigger, each ending `idle`;
// its session tools called for real; an ask blocking until the person answers; a park stopping the
// turn; and anything the script did not say a terminal `error` naming it.

/* eslint-disable security/detect-non-literal-fs-filename -- paths under a per-test temp dir */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type {
  AgentSession,
  AgentSessionParams,
  SessionEventBody,
  SessionToolServer,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import {
  parseSessionScript,
  ScriptedAgentSessionRunner,
  type ScriptedTurnOutcome,
  sessionRunsPathOf,
  sessionScriptCandidates,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/scripted/ScriptedAgentSessionRunner.js';

const KEY = 'cr-intake:intake-1';

let dataDir: string;
let runner: ScriptedAgentSessionRunner;

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'rogo-scripted-session-'));
  runner = new ScriptedAgentSessionRunner({ dataDir, production: false });
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

const scriptsDir = (): string => path.join(dataDir, 'e2e-scripts', 'sessions');

async function writeScript(name: string, script: unknown): Promise<string> {
  await mkdir(scriptsDir(), { recursive: true });
  const file = path.join(scriptsDir(), `${name}.json`);
  await writeFile(file, JSON.stringify(script));
  return file;
}

// What the runs file says once it holds `count` lines (a turn is recorded as it finishes, after its
// last event).
async function runsOf(name: string, count: number): Promise<ScriptedTurnOutcome[]> {
  const file = sessionRunsPathOf(path.join(scriptsDir(), `${name}.json`));
  let lines: string[] = [];
  for (let i = 0; i < 200 && lines.length < count; i += 1) {
    lines = await readFile(file, 'utf8')
      .then((raw) => raw.trim().split('\n'))
      .catch(() => []);
    if (lines.length < count) await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return lines.map((line) => JSON.parse(line) as ScriptedTurnOutcome);
}

// An intake-shaped tool server: `ask_owner` blocks on the person, as the real one does; the others
// record what they were called with.
function intakeTools(): { server: SessionToolServer; calls: { name: string; input: unknown }[] } {
  const calls: { name: string; input: unknown }[] = [];
  const recorded = (name: string) => (input: Record<string, unknown>) => {
    calls.push({ name, input });
    return Promise.resolve({ ok: true });
  };
  return {
    calls,
    server: {
      serverName: 'rogo_cr_intake',
      tools: [
        {
          name: 'update_proposal',
          description: 'update',
          inputSchema: { verdict: z.string() },
          handler: recorded('update_proposal'),
        },
        {
          name: 'ask_owner',
          description: 'ask',
          inputSchema: { questions: z.array(z.object({ id: z.string(), question: z.string() })) },
          handler: async (input, ctx) => {
            calls.push({ name: 'ask_owner', input });
            const questions = input['questions'] as { id: string; question: string }[];
            ctx.emitEvent({
              kind: 'agent.questions',
              actor: 'agent',
              refId: ctx.callId,
              questions,
              status: 'asked',
            });
            const outcome = await ctx.awaitOwnerAnswer(
              ctx.callId,
              questions.map((q) => q.id),
            );
            return outcome.pending ? { pausing: true } : { answers: outcome.answers };
          },
        },
        {
          name: 'submit_proposal',
          description: 'submit',
          inputSchema: { version: z.number() },
          handler: recorded('submit_proposal'),
        },
      ],
    },
  };
}

function params(over: Partial<AgentSessionParams> = {}): AgentSessionParams {
  return {
    cwd: '/tmp',
    initialPrompt: 'Read the work item WI-1.',
    systemPromptAppend: 'You are the analyst.',
    model: 'scripted',
    permissionMode: 'default',
    authMode: 'none',
    sessionKey: KEY,
    ...over,
  };
}

// Everything the session emits, read as the bridge reads it.
function collect(session: AgentSession): { events: SessionEventBody[]; done: Promise<void> } {
  const events: SessionEventBody[] = [];
  const done = (async () => {
    for await (const event of session.events()) events.push(event);
  })();
  return { events, done };
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const statuses = (events: SessionEventBody[]): string[] =>
  events.flatMap((e) => (e.kind === 'session.status' ? [e.status] : []));

const idleCount = (events: SessionEventBody[]): number =>
  statuses(events).filter((s) => s === 'idle').length;

describe('ScriptedAgentSessionRunner', () => {
  it('plays one turn per trigger, each ending idle, the cursor kept across opens', async () => {
    await writeScript('cr-intake', {
      turns: [
        {
          on: 'open',
          expect: ['Read the work item', 'You are the analyst'],
          steps: [{ say: 'Reading the code.', chunks: 3 }],
        },
        { on: 'message', expect: ['Also on the credit notes'], steps: [{ say: 'Noted.' }] },
        { on: 'resume', expect: ['The owner answered'], steps: [{ say: 'Back.' }] },
      ],
    });
    const session = await runner.open(params());
    const { events } = collect(session);
    const providerId = await session.initialized();
    expect(providerId).toMatch(/^scripted-/);
    await until(() => idleCount(events) === 1, 'the opening turn');

    // started, thinking, three deltas, one agent.text, idle
    expect(events.map((e) => e.kind)).toEqual([
      'session.status',
      'session.status',
      'agent.text.delta',
      'agent.text.delta',
      'agent.text.delta',
      'agent.text',
      'session.status',
    ]);
    expect(statuses(events)).toEqual(['started', 'thinking', 'idle']);
    const deltas = events.flatMap((e) => (e.kind === 'agent.text.delta' ? [e.delta] : []));
    expect(deltas.join('')).toBe('Reading the code.');
    const text = events.find((e) => e.kind === 'agent.text');
    expect(text).toMatchObject({ text: 'Reading the code.', state: 'done' });

    await session.sendUserMessage('Also on the credit notes, please.');
    await until(() => idleCount(events) === 2, 'the message turn');
    expect(events.findLast((e) => e.kind === 'agent.text')).toMatchObject({ text: 'Noted.' });

    // A park and a re-open with the resume anchor: the next turn is the resume turn.
    await session.close();
    const resumed = await runner.open(
      params({ resume: providerId ?? '', initialPrompt: 'The owner answered Q1.' }),
    );
    const again = collect(resumed);
    expect(await resumed.initialized()).toBe(providerId);
    await until(() => idleCount(again.events) === 1, 'the resume turn');
    expect(again.events.find((e) => e.kind === 'agent.text')).toMatchObject({ text: 'Back.' });

    const runs = await runsOf('cr-intake', 3);
    expect(runs.map((r) => [r.turn, r.on, r.ok])).toEqual([
      [1, 'open', true],
      [2, 'message', true],
      [3, 'resume', true],
    ]);
    expect(runs.every((r) => r.key === KEY)).toBe(true);
    await resumed.close();
  });

  it('a message during a running turn waits for it', async () => {
    await writeScript('cr-intake', {
      turns: [
        { on: 'open', steps: [{ wait: 40 }, { say: 'First.' }] },
        { on: 'message', steps: [{ say: 'Second.' }] },
      ],
    });
    const session = await runner.open(params());
    const { events } = collect(session);
    await session.sendUserMessage('hello');
    await until(() => idleCount(events) === 2, 'both turns');
    const texts = events.flatMap((e) => (e.kind === 'agent.text' ? [e.text] : []));
    expect(texts).toEqual(['First.', 'Second.']);
    // The first turn's idle comes before the second turn's thinking.
    expect(statuses(events)).toEqual(['started', 'thinking', 'idle', 'thinking', 'idle']);
    await session.close();
  });

  it('hang ends the turn with no idle', async () => {
    await writeScript('cr-intake', {
      turns: [{ on: 'open', steps: [{ say: 'Thinking hard…' }, { hang: true }] }],
    });
    const session = await runner.open(params());
    const { events } = collect(session);
    await until(() => events.some((e) => e.kind === 'agent.text'), 'the text');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(statuses(events)).toEqual(['started', 'thinking']);
    await session.close();
  });

  it('error: idle right before a terminal error, the stream ends, onClosed is terminal', async () => {
    await writeScript('cr-intake', {
      turns: [{ on: 'open', steps: [{ say: 'Oops.' }, { error: 'the model fell over' }] }],
    });
    const session = await runner.open(params());
    const { events, done } = collect(session);
    await done;
    expect(statuses(events)).toEqual(['started', 'thinking', 'idle', 'error']);
    expect(events.at(-1)).toMatchObject({ status: 'error', reason: 'the model fell over' });
    expect(await session.onClosed()).toEqual({ cause: 'terminal' });
    const runs = await runsOf('cr-intake', 1);
    expect(runs).toMatchObject([{ turn: 1, ok: false, error: 'the model fell over' }]);
  });

  it('end: idle right before ended, the result carries the last text and the session id', async () => {
    await writeScript('cr-intake', {
      turns: [{ on: 'open', steps: [{ say: 'Done.' }, { end: true }] }],
    });
    const session = await runner.open(params());
    const { events, done } = collect(session);
    await done;
    expect(statuses(events)).toEqual(['started', 'thinking', 'idle', 'ended']);
    const providerId = await session.initialized();
    expect(await session.onClosed()).toEqual({
      cause: 'terminal',
      result: { finalText: 'Done.', sessionId: providerId },
    });
    // A message after the end plays nothing.
    await session.sendUserMessage('anyone there?');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await runsOf('cr-intake', 1)).length).toBe(1);
  });

  it('calls session tools for real, by bare or wire name, and fakes a labelled built-in', async () => {
    const { server, calls } = intakeTools();
    await writeScript('cr-intake', {
      turns: [
        {
          on: 'open',
          steps: [
            { tool: 'Read', label: 'read src/app.ts', ms: 5 },
            { tool: 'update_proposal', input: { verdict: 'one CR' } },
            { tool: 'mcp__rogo_cr_intake__update_proposal', input: { verdict: 'two CRs' } },
            { tool: 'update_proposal', input: { verdict: 3 } },
          ],
        },
      ],
    });
    const session = await runner.open(params({ sessionTools: server }));
    const { events } = collect(session);
    await until(() => idleCount(events) === 1, 'the turn');

    expect(calls).toEqual([
      { name: 'update_proposal', input: { verdict: 'one CR' } },
      { name: 'update_proposal', input: { verdict: 'two CRs' } },
    ]);
    const started = events.filter((e) => e.kind === 'tool.started');
    expect(started.map((e) => [e.toolName, e.label])).toEqual([
      ['Read', 'read src/app.ts'],
      ['mcp__rogo_cr_intake__update_proposal', 'mcp__rogo_cr_intake__update_proposal'],
      ['mcp__rogo_cr_intake__update_proposal', 'mcp__rogo_cr_intake__update_proposal'],
      ['mcp__rogo_cr_intake__update_proposal', 'mcp__rogo_cr_intake__update_proposal'],
    ]);
    const ended = events.filter((e) => e.kind === 'tool.ended');
    // The input failing the tool's schema is the model's error, not the script's.
    expect(ended.map((e) => e.outcome)).toEqual(['ok', 'ok', 'ok', 'error']);
    await session.close();
  });

  it('ask_owner blocks the turn until the answers cover it, waiting_owner naming the batch', async () => {
    const { server, calls } = intakeTools();
    await writeScript('cr-intake', {
      turns: [
        {
          on: 'open',
          steps: [
            {
              tool: 'ask_owner',
              input: {
                questions: [
                  { id: 'Q1', question: 'Which customers?' },
                  { id: 'Q2', question: 'By when?' },
                ],
              },
            },
            { tool: 'submit_proposal', input: { version: 1 } },
          ],
        },
      ],
    });
    const session = await runner.open(params({ sessionTools: server }));
    const { events } = collect(session);
    await until(() => statuses(events).includes('waiting_owner'), 'the ask');

    const asked = events.find((e) => e.kind === 'agent.questions');
    if (asked?.kind !== 'agent.questions') throw new Error('no batch');
    expect(asked.status).toBe('asked');
    const waiting = events.find((e) => e.kind === 'session.status' && e.status === 'waiting_owner');
    expect(waiting).toMatchObject({ waitingOn: [{ kind: 'question', refId: asked.refId }] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls.map((c) => c.name)).toEqual(['ask_owner']);

    // A partial answer re-emits the card and blocks on.
    await session.answerOwnerQuestion(asked.refId, [{ questionId: 'Q1', text: 'All of them' }]);
    expect(events.filter((e) => e.kind === 'agent.questions').map((e) => e.status)).toEqual([
      'asked',
      'partially_answered',
    ]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls.map((c) => c.name)).toEqual(['ask_owner']);

    await session.answerOwnerQuestion(asked.refId, [{ questionId: 'Q2', text: 'Friday' }]);
    await until(() => idleCount(events) === 1, 'the rest of the turn');
    expect(calls.map((c) => c.name)).toEqual(['ask_owner', 'submit_proposal']);
    expect(statuses(events)).toEqual(['started', 'thinking', 'waiting_owner', 'thinking', 'idle']);
    await session.close();
  });

  it('a questions step is an answerable batch with no tool', async () => {
    await writeScript('target-chat', {
      turns: [
        {
          on: 'open',
          steps: [{ questions: [{ id: 'Q1', question: 'Which field?' }] }, { say: 'Thanks.' }],
        },
      ],
    });
    const session = await runner.open(params({ sessionKey: 'target-chat:chat-1' }));
    const { events } = collect(session);
    await until(() => statuses(events).includes('waiting_owner'), 'the batch');
    expect(events.some((e) => e.kind === 'agent.text')).toBe(false);
    const asked = events.find((e) => e.kind === 'agent.questions');
    if (asked?.kind !== 'agent.questions') throw new Error('no batch');
    await session.answerOwnerQuestion(asked.refId, [{ questionId: 'Q1', text: 'title' }]);
    await until(() => idleCount(events) === 1, 'the reply');
    expect(events.filter((e) => e.kind === 'agent.text').map((e) => e.text)).toEqual(['Thanks.']);
    await session.close();
  });

  it('close resolves an open ask pending and stops the step loop', async () => {
    const { server, calls } = intakeTools();
    await writeScript('cr-intake', {
      turns: [
        {
          on: 'open',
          steps: [
            { tool: 'ask_owner', input: { questions: [{ id: 'Q1', question: 'Which?' }] } },
            { tool: 'submit_proposal', input: { version: 1 } },
          ],
        },
      ],
    });
    const session = await runner.open(params({ sessionTools: server }));
    const { events, done } = collect(session);
    await until(() => statuses(events).includes('waiting_owner'), 'the ask');
    await session.close();
    await done;
    await new Promise((resolve) => setTimeout(resolve, 20));
    // No submit after a parked ask.
    expect(calls.map((c) => c.name)).toEqual(['ask_owner']);
    expect(await session.onClosed()).toEqual({ cause: 'cancelled' });
  });

  it('interrupt ends the running turn idle and keeps the session open', async () => {
    await writeScript('cr-intake', {
      turns: [
        { on: 'open', steps: [{ wait: 5000 }, { say: 'never said' }] },
        { on: 'message', steps: [{ say: 'Next.' }] },
      ],
    });
    const session = await runner.open(params());
    const { events } = collect(session);
    await until(() => statuses(events).includes('thinking'), 'the turn');
    await session.interrupt();
    await until(() => idleCount(events) === 1, 'the interrupted turn');
    await session.sendUserMessage('go on');
    await until(() => idleCount(events) === 2, 'the next turn');
    expect(events.filter((e) => e.kind === 'agent.text').map((e) => e.text)).toEqual(['Next.']);
    await session.close();
  });

  it('a misspelled tool fails the parse: it never becomes a fake built-in', async () => {
    const { server } = intakeTools();
    await writeScript('cr-intake', {
      turns: [{ on: 'open', steps: [{ tool: 'submit_propsal', input: {} }] }],
    });
    await expect(runner.open(params({ sessionTools: server }))).rejects.toThrow(
      /names tool 'submit_propsal', which the session does not host/,
    );
    expect(() =>
      parseSessionScript(
        JSON.stringify({ turns: [{ on: 'open', steps: [{ sya: 'typo' }] }] }),
        'x.json',
        server,
      ),
    ).toThrow(/is not a script/);
  });

  it('reads the key, then the feature, then `ticket` for a ticket key', async () => {
    expect(sessionScriptCandidates(dataDir, 'cr-intake:i-9')).toEqual([
      path.join(scriptsDir(), 'cr-intake:i-9.json'),
      path.join(scriptsDir(), 'cr-intake.json'),
    ]);
    expect(sessionScriptCandidates(dataDir, 'ticket-7')).toEqual([
      path.join(scriptsDir(), 'ticket-7.json'),
      path.join(scriptsDir(), 'ticket.json'),
    ]);

    await writeScript('cr-intake', {
      turns: [{ on: 'open', steps: [{ say: 'from the feature' }] }],
    });
    await writeScript(KEY, { turns: [{ on: 'open', steps: [{ say: 'from the key' }] }] });
    await writeScript('ticket', { turns: [{ on: 'open', steps: [{ say: 'from ticket' }] }] });

    const texts = async (over: Partial<AgentSessionParams>): Promise<string[]> => {
      const session = await runner.open(params(over));
      const { events } = collect(session);
      await until(() => idleCount(events) === 1, 'the turn');
      await session.close();
      return events.flatMap((e) => (e.kind === 'agent.text' ? [e.text] : []));
    };
    expect(await texts({})).toEqual(['from the key']);
    expect(await texts({ sessionKey: 'cr-intake:other' })).toEqual(['from the feature']);
    // A ticket's session: the key is the ticket id.
    expect(await texts({ sessionKey: 'ticket-7', ticketId: 'ticket-7' })).toEqual(['from ticket']);

    await expect(runner.open(params({ sessionKey: 'run-analysis:r-1' }))).rejects.toThrow(
      /no script for 'run-analysis:r-1'/,
    );
  });

  it('an unscripted trigger or a failed expect ends the session with a terminal error', async () => {
    await writeScript('cr-intake', {
      turns: [{ on: 'open', steps: [{ say: 'Hello.' }] }],
    });
    const session = await runner.open(params());
    const { events, done } = collect(session);
    await until(() => idleCount(events) === 1, 'the opening turn');
    await session.sendUserMessage('one more thing');
    await done;
    expect(events.at(-1)).toMatchObject({ kind: 'session.status', status: 'error' });
    const last = events.at(-1);
    expect(last?.kind === 'session.status' && last.reason).toMatch(
      /has no turn 2 for the message it got: one more thing/,
    );
    expect(statuses(events).slice(-2)).toEqual(['idle', 'error']);

    await writeScript('cr-intake:wrong', {
      turns: [{ on: 'open', expect: ['Design the thing'], steps: [{ say: 'never' }] }],
    });
    const wrong = await runner.open(params({ sessionKey: 'cr-intake:wrong' }));
    const second = collect(wrong);
    await second.done;
    const reason = second.events.at(-1);
    expect(reason?.kind === 'session.status' && reason.reason).toMatch(
      /turn 1 expected \["Design the thing"\]/,
    );
    expect(second.events.some((e) => e.kind === 'agent.text')).toBe(false);
    expect(await runsOf('cr-intake:wrong', 1)).toMatchObject([{ turn: 1, on: 'open', ok: false }]);

    await writeScript('cr-intake:trigger', {
      turns: [{ on: 'message', steps: [{ say: 'never' }] }],
    });
    const trigger = await runner.open(params({ sessionKey: 'cr-intake:trigger' }));
    const third = collect(trigger);
    await third.done;
    const why = third.events.at(-1);
    expect(why?.kind === 'session.status' && why.reason).toMatch(
      /turn 1 is on 'message'; the session got 'open'/,
    );
  });

  it('is refused in production', () => {
    expect(() => new ScriptedAgentSessionRunner({ dataDir, production: true })).toThrow(
      /AGENT_SESSION_SCRIPTED is set in production/,
    );
  });

  // 04-join-any-session: a person's chat on a headless run's key resumes the session another
  // process started; a copy forks it.
  it('an open with another process’s anchor plays `resume`, checked against the session it carries', async () => {
    const stepKey = 'step:4b3c-run';
    await writeScript('step', {
      turns: [
        {
          on: 'resume',
          expectResume: 'scripted-run-1',
          expect: ['What are you unsure about?'],
          steps: [{ say: 'The table.' }],
        },
      ],
    });
    const session = await runner.open(
      params({
        sessionKey: stepKey,
        resume: 'scripted-run-1',
        initialPrompt: 'What are you unsure about?',
      }),
    );
    const { events } = collect(session);
    expect(await session.initialized()).toBe('scripted-run-1');
    await until(() => idleCount(events) === 1, 'the resume turn');
    expect(events.find((e) => e.kind === 'agent.text')).toMatchObject({ text: 'The table.' });
    await session.close();

    await writeScript('step:other', {
      turns: [{ on: 'resume', expectResume: 'scripted-run-1', steps: [{ say: 'never' }] }],
    });
    const wrong = await runner.open(params({ sessionKey: 'step:other', resume: 'scripted-run-2' }));
    const second = collect(wrong);
    await second.done;
    const why = second.events.at(-1);
    expect(why?.kind === 'session.status' && why.reason).toMatch(
      /expected to start from scripted-run-1; the open carried scripted-run-2/,
    );
  });

  it('an open that forks the anchor plays `fork` on a session of its own', async () => {
    await writeScript('run-copy', {
      turns: [{ on: 'fork', expectResume: 'scripted-run-1', steps: [{ say: 'A copy.' }] }],
    });
    const session = await runner.open(
      params({ sessionKey: 'run-copy:si-1', resume: 'scripted-run-1', forkSession: true }),
    );
    const { events } = collect(session);
    const id = await session.initialized();
    expect(id).toMatch(/^scripted-fork-/);
    expect(id).not.toBe('scripted-run-1');
    await until(() => idleCount(events) === 1, 'the fork turn');
    expect(events.find((e) => e.kind === 'agent.text')).toMatchObject({ text: 'A copy.' });
    expect(await runsOf('run-copy', 1)).toMatchObject([{ turn: 1, on: 'fork', ok: true }]);
    await session.close();
  });
});
