// The scripted headless run (in-session-doer-validation, Final verification): a per-CR, per-activity
// script played through the run's own session tools and the host's turn ends — each call answered
// as it expects, each follow-up the next turn's prompt, and anything else a failed run that says
// what did not hold, recorded beside the script.

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  HeadlessRunError,
  type RunDecisionContext,
  type RunParams,
  type SessionToolServer,
  type TurnEndSnapshot,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  parseRunScript,
  runsPathOf,
  ScriptedHeadlessRunner,
  type ScriptedRunOutcome,
  scriptPathOf,
} from '../../../src/models/infrastructure/agents/subscriptions/ScriptedHeadlessRunner.js';
import {
  parseSubscriptionStub,
  stubRunner,
} from '../../../src/models/infrastructure/agents/subscriptions/StubSubscriptionRunners.js';
import {
  ANSWER_PROMPT_MARK,
  askingConsolidatorScript,
  PANEL_QUESTION,
} from '../../_helpers/design-panel-script.js';
import { TestRunInterventions } from '../../_helpers/store-interventions.js';

const CR = 'cr-1';
const ACTIVITY = 'solution_architect';

// A submit tool that refuses a payload without `reason` and accepts one with it.
function submitServer(): { server: SessionToolServer; received: unknown[] } {
  const received: unknown[] = [];
  return {
    received,
    server: {
      serverName: 'rogo_solution_design',
      tools: [
        {
          name: 'submit_design',
          description: 'submit',
          inputSchema: { reason: z.string().optional(), n: z.number().optional() },
          handler: (input) => {
            received.push(input);
            if (input['reason'] === undefined) {
              return Promise.reject(
                new Error('upstreamConformance confirms #1 but gives no reason.'),
              );
            }
            return Promise.resolve({ accepted: true });
          },
        },
      ],
    },
  };
}

function context(): RunDecisionContext {
  return {
    runKey: 'rec-1',
    activityRecordId: 'rec-1',
    activityType: ACTIVITY,
    phaseGoal: null,
    changeRequestId: CR,
    repositoryId: 'repo-1',
    customerId: null,
    clientId: null,
  };
}

describe('ScriptedHeadlessRunner', () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'scripted-run-'));
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the test's own temp dir.
    await mkdir(path.dirname(scriptPathOf(dataDir, CR, ACTIVITY)), { recursive: true });
  });
  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  async function writeScript(script: unknown): Promise<void> {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the test's own temp dir.
    await writeFile(scriptPathOf(dataDir, CR, ACTIVITY), JSON.stringify(script), 'utf8');
  }

  async function outcomes(): Promise<ScriptedRunOutcome[]> {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the test's own temp dir.
    const raw = await readFile(runsPathOf(dataDir, CR, ACTIVITY), 'utf8');
    return raw
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as ScriptedRunOutcome);
  }

  // A run as the host makes one: its prompt, its tools, its turn ends answered from a list.
  function params(
    server: SessionToolServer,
    answers: (string | null)[],
    extra: Partial<RunParams> = {},
  ): { params: RunParams; snapshots: TurnEndSnapshot[]; boundReached: () => number } {
    const snapshots: TurnEndSnapshot[] = [];
    let bound = 0;
    return {
      snapshots,
      boundReached: () => bound,
      params: {
        prompt: 'Design the change. Obligations you answer: check.x#1',
        systemPromptAppend: 'The output schema.',
        cwd: dataDir,
        model: 'claude-sonnet-5-5',
        authMode: 'subscription',
        sessionTools: server,
        submitTool: 'submit_design',
        maxFollowUps: 3,
        decisionContext: context(),
        onTurnEnd: (snapshot) => {
          snapshots.push(snapshot);
          return Promise.resolve(answers.shift() ?? null);
        },
        onFollowUpBoundReached: () => {
          bound += 1;
          return Promise.resolve();
        },
        ...extra,
      },
    };
  }

  it('parses a script, filling what a turn leaves out, and refuses one that is not', () => {
    const script = parseRunScript(
      JSON.stringify({ turns: [{ calls: [{ tool: 'submit_design', input: {} }] }] }),
      'x.json',
    );
    expect('turns' in script ? script.turns[0] : undefined).toEqual({
      text: '',
      calls: [{ tool: 'submit_design', input: {}, expect: 'accepted', delayMs: 0 }],
      expectPrompt: [],
      expectFollowUp: [],
      delayMs: 0,
    });
    expect(() => parseRunScript('{', 'x.json')).toThrow(/x.json is not valid JSON/);
    expect(() => parseRunScript('{"turns":[]}', 'x.json')).toThrow(/x.json is not a script/);
  });

  it('plays each turn through the run’s tools; each follow-up is the next turn’s prompt', async () => {
    await writeScript({
      turns: [
        {
          expectPrompt: ['Obligations you answer', 'The output schema.'],
          calls: [
            {
              tool: 'submit_design',
              input: { n: 1 },
              expect: { refusedContaining: ['gives no reason'] },
            },
            { tool: 'submit_design', input: { n: 1, reason: 'checked' } },
          ],
          expectFollowUp: ['Are you ready to be reviewed'],
          text: 'Submitted.',
        },
        {
          expectPrompt: ['Are you ready'],
          calls: [{ tool: 'submit_design', input: { n: 2, reason: 'still' } }],
        },
      ],
    });
    const { server, received } = submitServer();
    const run = params(server, ['Your submit was accepted. Are you ready to be reviewed?', null]);

    const result = await new ScriptedHeadlessRunner({ dataDir }).run(run.params);

    expect(received).toEqual([{ n: 1 }, { n: 1, reason: 'checked' }, { n: 2, reason: 'still' }]);
    expect(result.stopReason).toBe('end_turn');
    expect(result.followUps).toBe(1);
    expect(result.numTurns).toBe(2);
    expect(result.finalText).toBe('');
    const [first] = result.turns;
    expect(first?.text).toBe('Submitted.');
    expect(first?.toolCalls.map((call) => [call.name, call.isError])).toEqual([
      ['mcp__rogo_solution_design__submit_design', true],
      ['mcp__rogo_solution_design__submit_design', false],
    ]);
    expect(first?.toolCalls[0]?.resultSummary).toContain('gives no reason');
    // The host saw every turn so far at each turn end.
    expect(run.snapshots.map((snapshot) => snapshot.turns.length)).toEqual([1, 2]);
    expect(await outcomes()).toMatchObject([
      { ok: true, activityRecordId: 'rec-1', turns: 2, followUps: 1 },
    ]);
  });

  it('a call answered otherwise than the script expects fails the run, and says so beside it', async () => {
    await writeScript({ turns: [{ calls: [{ tool: 'submit_design', input: { n: 1 } }] }] });
    const { server } = submitServer();
    const error = await new ScriptedHeadlessRunner({ dataDir })
      .run(params(server, []).params)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HeadlessRunError);
    const failed = error as HeadlessRunError;
    expect(failed.errorClass).toBe('bad_request');
    expect(failed.message).toMatch(/turn 1 call 1 \(submit_design\) was expected accepted/);
    // What it did is kept: the refused call is on its captured turn.
    expect(failed.partial?.turns[0]?.toolCalls[0]?.isError).toBe(true);
    expect(await outcomes()).toMatchObject([{ ok: false, turns: 1 }]);
  });

  it('a follow-up the script has no turn for, and a turn the run never reaches, fail the run', async () => {
    const { server } = submitServer();
    const call = { tool: 'submit_design', input: { reason: 'ok' } };

    await writeScript({ turns: [{ calls: [call] }] });
    const told = await new ScriptedHeadlessRunner({ dataDir })
      .run(params(server, ['An independent check read the evidence you cited']).params)
      .catch((e: unknown) => e);
    expect((told as Error).message).toMatch(/after its last turn the run was told: An independent/);

    await writeScript({ turns: [{ calls: [call] }, { calls: [call] }] });
    const ended = await new ScriptedHeadlessRunner({ dataDir })
      .run(params(server, [null]).params)
      .catch((e: unknown) => e);
    expect((ended as Error).message).toMatch(/the run ended after turn 1 of 2/);

    await writeScript({ turns: [{ calls: [call], expectFollowUp: ['ready'] }] });
    const silent = await new ScriptedHeadlessRunner({ dataDir })
      .run(params(server, [null]).params)
      .catch((e: unknown) => e);
    expect((silent as Error).message).toMatch(/expected a follow-up containing \["ready"\]/);
  });

  it('checks a prompt and a follow-up for what the script expects in them', async () => {
    const { server } = submitServer();
    const call = { tool: 'submit_design', input: { reason: 'ok' } };
    await writeScript({ turns: [{ expectPrompt: ['judged **contradicts**'], calls: [call] }] });
    const prompt = await new ScriptedHeadlessRunner({ dataDir })
      .run(params(server, []).params)
      .catch((e: unknown) => e);
    expect((prompt as Error).message).toMatch(
      /turn 1's prompt does not contain \["judged \*\*contradicts\*\*"\]/,
    );

    await writeScript({
      turns: [{ calls: [call], expectFollowUp: ['An independent check'] }, { calls: [call] }],
    });
    const followUp = await new ScriptedHeadlessRunner({ dataDir })
      .run(params(server, ['Are you ready to be reviewed?']).params)
      .catch((e: unknown) => e);
    expect((followUp as Error).message).toMatch(/the follow-up after turn 1 does not contain/);
  });

  it('keeps the run’s follow-up bound: past it the host is told, and the run ends', async () => {
    const { server } = submitServer();
    const call = { tool: 'submit_design', input: { reason: 'ok' } };
    await writeScript({ turns: [{ calls: [call] }, { calls: [call] }] });
    const run = params(server, ['again'], { maxFollowUps: 1 });
    // One follow-up allowed: turn 1's end is asked, turn 2's is told of the bound.
    const result = await new ScriptedHeadlessRunner({ dataDir }).run(run.params);
    expect(result.followUps).toBe(1);
    expect(run.snapshots).toHaveLength(1);
    expect(run.boundReached()).toBe(1);
  });

  it('checks a call’s input against the tool’s schema first, as the SDK does', async () => {
    const { server, received } = submitServer();
    await writeScript({
      turns: [
        {
          calls: [
            {
              tool: 'submit_design',
              input: { n: 'one' },
              expect: { refusedContaining: ['expected number'] },
            },
          ],
        },
      ],
    });
    await new ScriptedHeadlessRunner({ dataDir }).run(params(server, [null]).params);
    expect(received).toEqual([]);
  });

  it('a run with no script, or no change request to read one for, fails naming why', async () => {
    const { server } = submitServer();
    const missing = await new ScriptedHeadlessRunner({ dataDir })
      .run(params(server, []).params)
      .catch((e: unknown) => e);
    expect((missing as HeadlessRunError).errorClass).toBe('bad_request');
    expect((missing as Error).message).toMatch(/no script at .*cr-1\/solution_architect\.json/);

    const unnamed = await new ScriptedHeadlessRunner({ dataDir })
      .run(params(server, [], { decisionContext: { ...context(), changeRequestId: null } }).params)
      .catch((e: unknown) => e);
    expect((unnamed as Error).message).toMatch(/names no change request/);
  });

  it('is a step of the subscription stub, which needs the data dir and never submits beside it', async () => {
    await writeScript({ turns: [{ calls: [{ tool: 'submit_design', input: { reason: 'ok' } }] }] });
    const stub = parseSubscriptionStub(
      JSON.stringify({ login: ['claude_code'], script: { claude_code: [{ scripted: true }] } }),
      false,
    );
    if (stub === null) throw new Error('parsed to null');
    const { server, received } = submitServer();
    await stubRunner(stub, 'claude_code', { dataDir }).run(params(server, [null]).params);
    expect(received).toEqual([{ reason: 'ok' }]);

    const without = await stubRunner(stub, 'claude_code')
      .run(params(server, [null]).params)
      .catch((e: unknown) => e);
    expect((without as Error).message).toMatch(/a scripted step needs a data dir/);
    expect(() =>
      parseSubscriptionStub(
        JSON.stringify({ script: { claude_code: [{ scripted: true, submit: true }] } }),
        false,
      ),
    ).toThrow(/neither fails nor submits/);
  });

  // ── 04-join-any-session: the step-in seams ─────────────────────────────────

  describe('step in', () => {
    it('names the session the script gives before the first turn, and on its result', async () => {
      await writeScript({ sessionId: 'scripted-session-7', turns: [{ calls: [call(1)] }] });
      const { server } = submitServer();
      const started: string[] = [];
      const run = params(server, [null], {
        onSessionStarted: (s) => {
          started.push(`${s.providerSessionId}@${s.link.harness}`);
          return Promise.resolve();
        },
      });
      const result = await new ScriptedHeadlessRunner({ dataDir }).run(run.params);
      expect(started).toEqual(['scripted-session-7@claude_code']);
      expect(result.sessionId).toBe('scripted-session-7');
    });

    it('a delay holds the call; a step-in during it stops the run before the call, no turn end asked', async () => {
      await writeScript({ turns: [{ calls: [call(1), call(2, 200)] }, { calls: [call(3)] }] });
      const { server, received } = submitServer();
      const interventions = new TestRunInterventions();
      const watch = interventions.watch(CR, 'step/cycle-1');
      const run = params(server, ['go on'], { intervention: watch });
      const running = new ScriptedHeadlessRunner({ dataDir }).run(run.params);
      await new Promise((r) => setTimeout(r, 50));
      await interventions.request(CR, 'step/cycle-1', {
        stepInId: 'si-1',
        by: 'ann',
        at: new Date().toISOString(),
      });
      const result = await running;
      watch.stop();

      expect(result.stopReason).toBe('stepped_in');
      // The first call was made; the delayed second never was.
      expect(received).toEqual([{ n: 1, reason: 'r' }]);
      expect(run.snapshots).toHaveLength(0);
      expect(await outcomes()).toMatchObject([{ ok: true, stopped: 'stepped_in', turns: 1 }]);
    });

    // The delay is the model "thinking" with no tool pending: a step-in ends it at once, as the
    // Claude runner interrupts a model request, instead of waiting it out.
    it('a step-in cuts a long delay short: the run stops at once, the delayed call never made', async () => {
      await writeScript({ turns: [{ calls: [call(1), call(2, 60_000)] }] });
      const { server, received } = submitServer();
      const interventions = new TestRunInterventions();
      const watch = interventions.watch(CR, 'step/cycle-1');
      const run = params(server, [null], { intervention: watch });
      const startedAt = Date.now();
      const running = new ScriptedHeadlessRunner({ dataDir }).run(run.params);
      await new Promise((r) => setTimeout(r, 50));
      await interventions.request(CR, 'step/cycle-1', {
        stepInId: 'si-1',
        by: 'ann',
        at: new Date().toISOString(),
      });
      const result = await running;
      watch.stop();

      expect(result.stopReason).toBe('stepped_in');
      expect(Date.now() - startedAt).toBeLessThan(5000);
      expect(received).toEqual([{ n: 1, reason: 'r' }]);
    });

    it('a step-in that arrives during a turn stops it at the turn end, never mid call', async () => {
      await writeScript({ turns: [{ calls: [call(1)], delayMs: 100 }, { calls: [call(2)] }] });
      const { server, received } = submitServer();
      const interventions = new TestRunInterventions();
      const watch = interventions.watch(CR, 'k');
      const run = params(server, ['next'], { intervention: watch });
      const running = new ScriptedHeadlessRunner({ dataDir }).run(run.params);
      await new Promise((r) => setTimeout(r, 20));
      await interventions.request(CR, 'k', { stepInId: 'si', by: 'b', at: 'now' });
      const result = await running;
      watch.stop();
      expect(result.stopReason).toBe('stepped_in');
      expect(received).toEqual([{ n: 1, reason: 'r' }]);
      expect(run.snapshots).toHaveLength(0);
    });

    it('a note waiting at a turn end is the next turn’s prompt, ahead of any follow-up', async () => {
      await writeScript({
        turns: [
          { calls: [call(1)], delayMs: 50 },
          { expectPrompt: ['A note from Ann', 'use the old table'], calls: [call(2)] },
        ],
      });
      const { server, received } = submitServer();
      const interventions = new TestRunInterventions();
      const watch = interventions.watch(CR, 'k');
      const run = params(server, [null], { intervention: watch });
      const running = new ScriptedHeadlessRunner({ dataDir }).run(run.params);
      await interventions.pushNote(CR, 'k', {
        text: 'use the old table',
        by: 'ann',
        byName: 'Ann',
        at: 'now',
      });
      const result = await running;
      watch.stop();
      expect(result.stopReason).toBe('end_turn');
      expect(received).toHaveLength(2);
      // The note is no follow-up: only the last turn end asked the host.
      expect(result.followUps).toBeUndefined();
      expect(run.snapshots).toHaveLength(1);
    });

    it('a resumed run plays the resumed section, checked against the continuation it is given', async () => {
      await writeScript({
        turns: [{ calls: [call(1)] }],
        resumed: {
          turns: [{ expectPrompt: ['Carry on with your task'], calls: [call(9)] }],
        },
      });
      const { server, received } = submitServer();
      const started: string[] = [];
      const run = params(server, [null], {
        resume: 'scripted-run-1',
        prompt:
          'Ann stepped in and talked with you above. Carry on with your task from where you are.',
        onSessionStarted: (s) => {
          started.push(s.providerSessionId);
          return Promise.resolve();
        },
      });
      const result = await new ScriptedHeadlessRunner({ dataDir }).run(run.params);
      expect(received).toEqual([{ n: 9, reason: 'r' }]);
      expect(started).toEqual(['scripted-run-1']);
      expect(await outcomes()).toMatchObject([{ ok: true, resumed: true }]);
      expect(result.sessionId).toBe('scripted-run-1');

      await writeScript({
        turns: [{ calls: [call(1)] }],
        resumed: { turns: [{ expectPrompt: ['the person said X'], calls: [call(9)] }] },
      });
      const wrong = await new ScriptedHeadlessRunner({ dataDir })
        .run(params(server, [null], { resume: 'scripted-run-1', prompt: 'carry on' }).params)
        .catch((e: unknown) => e);
      expect((wrong as Error).message).toMatch(/turn 1's prompt does not contain/);
    });

    it('tells every call and turn to onEvent as the run’s thread', async () => {
      await writeScript({ turns: [{ calls: [call(1)], text: 'Done.' }] });
      const { server } = submitServer();
      const events: { kind: string; refId?: string | undefined }[] = [];
      await new ScriptedHeadlessRunner({ dataDir }).run(
        params(server, [null], {
          onEvent: (body) =>
            events.push({ kind: body.kind, refId: (body as { refId?: string }).refId }),
        }).params,
      );
      expect(events).toEqual([
        { kind: 'tool.started', refId: 'scripted-1.1' },
        { kind: 'tool.ended', refId: 'scripted-1.1' },
        { kind: 'agent.text', refId: 'scripted-text-1' },
      ]);
    });

    it('a cancel during a delay rejects as a cancel, never a script failure', async () => {
      await writeScript({ turns: [{ calls: [call(1, 5000)] }] });
      const { server } = submitServer();
      const ac = new AbortController();
      const running = new ScriptedHeadlessRunner({ dataDir }).run(
        params(server, [null], { signal: ac.signal }).params,
      );
      setTimeout(() => {
        ac.abort();
      }, 10);
      await expect(running).rejects.toThrow('activity cancelled');
    });
  });

  // One script per run of the step (05-asking-the-person, "Test seams"): the answer to an ask
  // re-runs the step resuming the asking session.
  describe('one script per run', () => {
    it('plays run N from the runs file’s count, names one session per change request and activity', async () => {
      await writeScript({
        runs: [
          { turns: [{ expectPrompt: ['Design the change'], calls: [call(1)] }] },
          {
            expectResume: true,
            turns: [{ expectPrompt: ['Answers from the person'], calls: [call(2)] }],
          },
        ],
      });
      const { server, received } = submitServer();
      const first = await new ScriptedHeadlessRunner({ dataDir }).run(
        params(server, [null]).params,
      );
      expect(first.sessionId).toBe(`scripted-${CR}-${ACTIVITY}`);

      const second = await new ScriptedHeadlessRunner({ dataDir }).run(
        params(server, [null], {
          resume: first.sessionId,
          prompt: 'Answers from the person: use the old table.',
        }).params,
      );
      expect(received).toEqual([
        { n: 1, reason: 'r' },
        { n: 2, reason: 'r' },
      ]);
      expect(second.sessionId).toBe(first.sessionId);
      expect(await outcomes()).toMatchObject([
        { ok: true, resumed: false, sessionId: `scripted-${CR}-${ACTIVITY}` },
        { ok: true, resumed: true, sessionId: `scripted-${CR}-${ACTIVITY}` },
      ]);
    });

    it('a run whose resume does not match expectResume fails, naming both', async () => {
      await writeScript({
        runs: [{ turns: [{ calls: [call(1)] }] }, { expectResume: true, turns: [{ calls: [] }] }],
      });
      const { server, received } = submitServer();
      const resumedFirst = await new ScriptedHeadlessRunner({ dataDir })
        .run(params(server, [null], { resume: 'scripted-x' }).params)
        .catch((e: unknown) => e);
      expect(resumedFirst).toBeInstanceOf(HeadlessRunError);
      expect((resumedFirst as Error).message).toMatch(
        /run 1 expected a fresh start and was handed resume/,
      );
      // The failed run is on the runs file: the next run is run 2, which expects a resume.
      const freshSecond = await new ScriptedHeadlessRunner({ dataDir })
        .run(params(server, [null]).params)
        .catch((e: unknown) => e);
      expect((freshSecond as Error).message).toMatch(
        /run 2 expected to resume a session and was started fresh/,
      );
      expect(received).toEqual([]);
      expect(await outcomes()).toMatchObject([{ ok: false }, { ok: false }]);
    });

    it('a run past the last scripted one fails, naming the count', async () => {
      await writeScript({ runs: [{ turns: [{ calls: [call(1)] }] }] });
      const { server } = submitServer();
      await new ScriptedHeadlessRunner({ dataDir }).run(params(server, [null]).params);
      const extra = await new ScriptedHeadlessRunner({ dataDir })
        .run(params(server, [null]).params)
        .catch((e: unknown) => e);
      expect((extra as Error).message).toMatch(/run 2 of the step has no script \(it scripts 1\)/);
    });

    // 09-design-panel, Implement 1: the design consolidator that asks, as the e2e spec stages it.
    it('a design consolidator asks on run 1, and submits its disposition on the resumed run 2', async () => {
      const disposition = [
        { member: 'm1', itemId: 'decision:dd-1', outcome: 'merged', into: 'decision:dd-1' },
        { member: 'm2', itemId: 'decision:dd-1', outcome: 'merged', into: 'decision:dd-1' },
      ];
      await writeScript(
        askingConsolidatorScript({
          submitTool: 'submit_design',
          payload: { n: 1, reason: 'one design' },
          disposition,
          answerSeen: ['Its own table'],
        }),
      );
      const asked: unknown[] = [];
      const { server, received } = submitServer();
      const submit = server.tools[0];
      if (submit === undefined) throw new Error('no submit tool');
      const consolidatorServer: SessionToolServer = {
        serverName: server.serverName,
        tools: [
          {
            ...submit,
            inputSchema: { ...submit.inputSchema, disposition: z.array(z.unknown()).optional() },
          },
          {
            name: 'ask_person',
            description: 'ask',
            inputSchema: { items: z.array(z.unknown()) },
            handler: (input) => {
              asked.push(input);
              return Promise.resolve({ asked: true });
            },
          },
        ],
      };

      // Run 1 is a consolidator's: the lead block in the system prompt, its members in the prompt.
      const first = await new ScriptedHeadlessRunner({ dataDir }).run(
        params(consolidatorServer, [null], {
          prompt: "## The panel members' outputs\n\n2 panel members did this same step.",
          systemPromptAppend: "# You are this step's consolidator",
        }).params,
      );
      expect(asked).toEqual([{ items: [PANEL_QUESTION] }]);
      expect(received).toEqual([]);

      const second = await new ScriptedHeadlessRunner({ dataDir }).run(
        params(consolidatorServer, [null], {
          resume: first.sessionId,
          prompt: `${ANSWER_PROMPT_MARK}:\n- q1: Its own table`,
        }).params,
      );
      expect(second.sessionId).toBe(first.sessionId);
      expect(received).toEqual([{ n: 1, reason: 'one design', disposition }]);
      expect(asked).toHaveLength(1);
      expect(await outcomes()).toMatchObject([
        { ok: true, resumed: false },
        { ok: true, resumed: true },
      ]);
    });

    it('an old single-turns script still plays every run as its one run', async () => {
      await writeScript({ turns: [{ calls: [call(1)] }] });
      const { server, received } = submitServer();
      await new ScriptedHeadlessRunner({ dataDir }).run(params(server, [null]).params);
      await new ScriptedHeadlessRunner({ dataDir }).run(params(server, [null]).params);
      expect(received).toHaveLength(2);
      expect(await outcomes()).toMatchObject([
        { ok: true, sessionId: 'scripted-rec-1' },
        { ok: true, sessionId: 'scripted-rec-1' },
      ]);
    });
  });
});

// A submit the step-in cases' scripts make: accepted, after `delayMs`.
function call(
  n: number,
  delayMs = 0,
): { tool: string; input: Record<string, unknown>; delayMs: number } {
  return { tool: 'submit_design', input: { n, reason: 'r' }, delayMs };
}
