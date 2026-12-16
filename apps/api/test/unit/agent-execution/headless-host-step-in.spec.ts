// 04-join-any-session, "Stopping a running run" — the host's part: the runner is handed the
// step-in wrapped so that it stops only while no submit has been accepted. A run stopped before it
// submitted comes back `stepped_in`, with no turn end asked; a step-in that lands during the
// submit call, or after it, does not stop the run — its turn end (where the ready turn and the
// judge live) is still asked, and the step delivers.
//
// Played through the real host and the scripted headless runner, which honours the intervention
// at every boundary (before a call, at a turn end).

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type {
  RunParams,
  SessionToolServer,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { createHeadlessHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import type { ObtainInput } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  ScriptedHeadlessRunner,
  scriptPathOf,
} from '../../../src/models/infrastructure/agents/subscriptions/ScriptedHeadlessRunner.js';
import { TestRunInterventions } from '../../_helpers/store-interventions.js';

const CR = 'cr-1';
const ACTIVITY = 'solution_architect';
const SLOT = 'design--solution_architect/cycle-1';
const STEP_IN = { stepInId: 'si-1', by: 'ann', at: '2026-10-19T00:00:00.000Z' };

let dataDir: string;

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'host-step-in-'));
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

// A run as the model agent hands it to the host, with its slot watched.
function setup(onSubmit: () => Promise<void> = () => Promise.resolve()) {
  const interventions = new TestRunInterventions();
  const watch = interventions.watch(CR, SLOT);
  const state: { submitted: unknown } = { submitted: undefined };
  const turnEnds: string[] = [];
  const tools: SessionToolServer = {
    serverName: 'rogo_solution_design',
    tools: [
      {
        name: 'submit_design',
        description: 'submit',
        inputSchema: { reason: z.string() },
        handler: async (input) => {
          // The submit is accepted inside its call, before its result.
          state.submitted = input;
          await onSubmit();
          return { accepted: true };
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
            id: 'probe',
            check: (ctx: { trigger: string }) => {
              turnEnds.push(ctx.trigger);
              return null;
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
      state: {
        submitted: () => state.submitted,
        rejections: () => [],
        draftPatch: () => ({}),
        hydrate: vi.fn(),
      },
    },
  } as unknown as ObtainInput;
  const baseParams: RunParams = {
    prompt: 'Design the change.',
    cwd: dataDir,
    model: 'claude-sonnet-5-5',
    authMode: 'subscription',
    intervention: watch,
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
  const host = createHeadlessHost(new ScriptedHeadlessRunner({ dataDir }), baseParams);
  return { interventions, watch, input, host, state, turnEnds };
}

const submit = { tool: 'submit_design', input: { reason: 'r' } };

describe('the headless host, stepped into', () => {
  it('a run stopped before it submitted comes back stepped_in, no turn end asked', async () => {
    await writeScript({ turns: [{ calls: [{ ...submit, delayMs: 200 }] }] });
    const { interventions, watch, input, host, turnEnds } = setup();
    const obtaining = host.obtainSubmission(input);
    await new Promise((r) => setTimeout(r, 30));
    await interventions.request(CR, SLOT, STEP_IN);
    const submission = await obtaining;
    watch.stop();

    expect(submission.payload).toBeUndefined();
    expect(submission.reason).toBe('stepped_in');
    expect(host.lastRun().stopReason).toBe('stepped_in');
    expect(turnEnds).toEqual([]);
  });

  it('a step-in that lands during the submit call does not stop the run: the turn end is asked, it delivers', async () => {
    await writeScript({ turns: [{ calls: [submit, { ...submit, delayMs: 20 }] }] });
    const late: { interventions?: TestRunInterventions } = {};
    const ran = setup(async () => {
      await late.interventions?.request(CR, SLOT, STEP_IN);
    });
    late.interventions = ran.interventions;
    const submission = await ran.host.obtainSubmission(ran.input);
    ran.watch.stop();

    // The raw step-in is there; the host's wrapper says no stop once the submit was accepted.
    expect(ran.watch.shouldStop()).toBe(true);
    expect(submission.payload).toEqual({ reason: 'r' });
    expect(ran.host.lastRun().stopReason).toBe('end_turn');
    expect(ran.turnEnds).toEqual(['end_turn']);
  });

  it('a step-in after an accepted submit, at the next boundary, does not stop the run either', async () => {
    await writeScript({ turns: [{ calls: [submit, { ...submit, delayMs: 150 }] }] });
    const { interventions, watch, input, host, turnEnds } = setup();
    const obtaining = host.obtainSubmission(input);
    await new Promise((r) => setTimeout(r, 30));
    await interventions.request(CR, SLOT, STEP_IN);
    const submission = await obtaining;
    watch.stop();
    expect(submission.payload).toEqual({ reason: 'r' });
    expect(host.lastRun().stopReason).toBe('end_turn');
    expect(turnEnds).toEqual(['end_turn']);
  });
});
