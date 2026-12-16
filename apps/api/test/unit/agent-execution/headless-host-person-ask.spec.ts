// 05-asking-the-person, the headless host's part: a run offered `ask_person` that asked ends at
// its turn end — no follow-up, no completion check — and the engine is told `asked` with the ask;
// 01's driver is told so it keeps the session for the answer. A payload accepted in the same run
// wins: the ask is withdrawn, never shown.
//
// Played through the real host and the scripted headless runner.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type {
  IHeadlessAgentRunner,
  RunParams,
  SessionToolServer,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { createHeadlessHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { createPersonAskLatch } from '../../../src/change-requests/core/human-loop/asks/tool.js';
import type { ObtainInput } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  ScriptedHeadlessRunner,
  scriptPathOf,
} from '../../../src/models/infrastructure/agents/subscriptions/ScriptedHeadlessRunner.js';
import { TestPersonAsks } from '../../_helpers/store-asks.js';

const CR = 'cr-1';
const ACTIVITY = 'solution_architect';

let dataDir: string;

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'host-person-ask-'));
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

// A run as the model agent hands it to the host: a submit tool, an `ask_person` that stores a
// drafted ask and marks the latch (the engine's tool, reduced to what the host reads), and a
// completion check that says "not finished" at every turn end.
function setup(options: { overSubmission?: boolean } = {}) {
  const store = new TestPersonAsks();
  const latch = createPersonAskLatch(store);
  const state: { submitted: unknown } = { submitted: undefined };
  const turnEnds: string[] = [];
  const tools: SessionToolServer = {
    serverName: 'rogo_solution_design',
    tools: [
      {
        name: 'submit_design',
        description: 'submit',
        inputSchema: { reason: z.string() },
        handler: (input) => {
          state.submitted = input;
          return Promise.resolve({ accepted: true });
        },
      },
      {
        name: 'ask_person',
        description: 'ask',
        inputSchema: { question: z.string() },
        handler: async () => {
          const row = await store.create({
            changeRequestId: CR,
            phaseId: null,
            activityType: ACTIVITY,
            stepKey: 'k/cycle-1',
            activityRecordId: 'rec-1',
            state: 'drafted',
            sessionKey: 'step:abc',
            items: [],
            judge: { status: 'judged', tries: 0, verdicts: [] },
          });
          latch.markAsked(row.id, { overSubmission: options.overSubmission === true });
          return { asked: true, note: 'End your turn now.' };
        },
      },
    ],
  };
  const input = {
    spec: {
      contract: {
        serverName: 'rogo_solution_design',
        submitTool: 'submit_design',
        completionChecks: [
          {
            id: 'not-finished',
            check: (ctx: { trigger: string; submitted: unknown }) => {
              turnEnds.push(ctx.trigger);
              return ctx.submitted === undefined
                ? { checkId: 'not-finished', message: 'You are not finished: submit.' }
                : null;
            },
          },
        ],
      },
      activityRole: 'architect',
    },
    context: {
      activityType: ACTIVITY,
      activityRecordId: 'rec-1',
      stepParameters: {},
      priorOutputs: {},
    },
    gateContext: {},
    outputSchema: '## Output schema',
    session: {
      sessionTools: tools,
      tools: [],
      allowedTools: [],
      disallowedTools: [],
      personAsk: latch,
      state: {
        submitted: () => state.submitted,
        rejections: () => [],
        draftPatch: () => ({}),
        hydrate: vi.fn(),
      },
    },
  } as unknown as ObtainInput;
  const seen: { asked?: boolean | undefined } = {};
  const scripted = new ScriptedHeadlessRunner({ dataDir });
  // What 01's driver asks at the drive's end.
  const runner: IHeadlessAgentRunner = {
    run: async (params: RunParams) => {
      const result = await scripted.run(params);
      seen.asked = params.asked?.();
      return result;
    },
  };
  const baseParams: RunParams = {
    prompt: 'Design the change.',
    cwd: dataDir,
    model: 'claude-sonnet-5-5',
    authMode: 'subscription',
    decisionContext: {
      runKey: 'rec-1',
      activityRecordId: 'rec-1',
      activityType: ACTIVITY,
      phaseGoal: null,
      changeRequestId: CR,
      repositoryId: 'repo-1',
      customerId: null,
      clientId: null,
    },
  };
  const host = createHeadlessHost(runner, baseParams);
  return { store, latch, input, host, state, turnEnds, seen };
}

describe('the headless host, a run that asked the person', () => {
  it('declares it ends the attempt on an ask', () => {
    const { host } = setup();
    expect(host.personAsk).toBe('end_attempt');
  });

  it('ends the run at the turn end with no follow-up, and tells the engine `asked`', async () => {
    await writeScript({
      turns: [{ calls: [{ tool: 'ask_person', input: { question: 'Which policy?' } }] }],
    });
    const { input, host, turnEnds, seen, latch } = setup();
    const submission = await host.obtainSubmission(input);
    expect(submission).toMatchObject({
      payload: undefined,
      reason: 'asked',
      asked: { askId: latch.asked() },
    });
    // No completion check, no follow-up after the ask.
    expect(turnEnds).toEqual([]);
    expect(host.lastRun().numTurns).toBe(1);
    expect(host.lastRun().followUps).toBeUndefined();
    // 01's driver keeps the session for the answer.
    expect(seen.asked).toBe(true);
  });

  it('an accepted submit in the same run wins: the ask is withdrawn, never shown', async () => {
    await writeScript({
      turns: [
        {
          calls: [
            { tool: 'ask_person', input: { question: 'Which policy?' } },
            { tool: 'submit_design', input: { reason: 'r' } },
          ],
        },
      ],
    });
    const { input, host, store, seen } = setup();
    const submission = await host.obtainSubmission(input);
    expect(submission.payload).toEqual({ reason: 'r' });
    expect(submission.reason).toBeUndefined();
    expect([...store.rows.values()].map((row) => row.state)).toEqual(['withdrawn']);
    expect(seen.asked).toBe(false);
  });

  it('a run that did not ask follows up as before', async () => {
    await writeScript({
      turns: [
        { calls: [], expectFollowUp: ['You ended your turn without calling'] },
        { calls: [{ tool: 'submit_design', input: { reason: 'r' } }] },
      ],
    });
    const { input, host } = setup();
    const submission = await host.obtainSubmission(input);
    expect(submission.payload).toEqual({ reason: 'r' });
    expect(host.lastRun().followUps).toBe(1);
  });

  // verified-review-cycle 3.4: an ask made while a claim dispute held the accepted submission is
  // the attempt's end, not withdrawn by the submission: the step waits for the person's answer.
  it('an ask over a submission held for a claim dispute ends the run asked', async () => {
    await writeScript({
      turns: [
        {
          calls: [
            { tool: 'submit_design', input: { reason: 'r' } },
            { tool: 'ask_person', input: { question: 'Does k1 hold?' } },
          ],
        },
      ],
    });
    const { input, host, store, latch, seen } = setup({ overSubmission: true });
    const submission = await host.obtainSubmission(input);
    expect(submission).toMatchObject({
      payload: undefined,
      reason: 'asked',
      asked: { askId: latch.asked() },
    });
    expect([...store.rows.values()].map((row) => row.state)).toEqual(['drafted']);
    expect(seen.asked).toBe(true);
  });
});
