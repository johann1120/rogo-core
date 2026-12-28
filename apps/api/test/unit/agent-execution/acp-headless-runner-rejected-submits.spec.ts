// _plans/agent-submit-reliability-and-diagnosis.md 2b — a rejected-submit loop
// ends the run, instead of burning to a ceiling meant for something else.
//
// Nothing stopped such a loop before. On 2026-09-21 CR-27 was refused 17 times
// running and ran to its token cap; CR-28 was refused 4 times and ran to
// `maxTurns`. Both reported the ceiling they hit and not one of the refusals,
// and a bigger budget would only have bought more identical refusals.

import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { RunParams } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  CarriedItemRefusalError,
  GateDefectError,
  type SessionToolServer,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { createFakeAcpAgent, type FakeStep } from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

const SUBMIT = 'submit_design';

const profile: LaunchProfile = {
  id: 'fake',
  command: () => 'fake-agent',
  args: () => [],
  env: () => ({}),
  files: () => [],
  configOptions: () => [],
  toolNames: new Map(),
  untranslatedTools: new Map(),
  resume: 'resume',
  close: true,
  stateDir: (dataDir) => `${dataDir}/harness/fake`,
};

// A submit tool that refuses everything, the way the contract gate refuses a
// payload of the wrong shape.
function alwaysRefuses(): { server: SessionToolServer; calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    server: {
      serverName: 'solution_design',
      tools: [
        {
          name: SUBMIT,
          description: 'Submit the design.',
          inputSchema: { note: z.unknown() },
          handler: () => {
            calls += 1;
            return Promise.reject(
              new Error(`${SUBMIT} schema invalid — assumptions: expected object, received string`),
            );
          },
        },
      ],
    },
  };
}

function submits(count: number): FakeStep[] {
  return [
    ...Array.from(
      { length: count },
      (): FakeStep => ({ kind: 'mcpCall', tool: SUBMIT, args: { note: 'a paragraph' } }),
    ),
    { kind: 'end', stopReason: 'end_turn' },
  ];
}

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost(silentLogger);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

async function run(params: Partial<RunParams>, script: FakeStep[]) {
  const fake = createFakeAcpAgent({ script: [script] });
  const runner = new AcpHeadlessRunner(
    { profile, routes: routesThrough('ollama'), host, dataDir: '/data', spawn: () => fake.spawn() },
    silentLogger,
  );
  return await runner.run({
    prompt: 'go',
    cwd: '/data/worktrees/cr-27',
    model: 'ollama/qwen3.8:27b',
    permissionMode: 'bypassPermissions',
    authMode: 'none',
    ...params,
  });
}

it('exposes only successful repository read results from Codex MCP output to the event listener', async () => {
  const summaries: (string | undefined)[] = [];
  const rawOutput = { result: { content: [{ type: 'text', text: 'pinned lines' }] }, error: null };
  const read = { kind: 'toolCall', title: 'repository: read_file', rawOutput } as const;
  await run(
    {
      onEvent(event) {
        if (event.kind === 'tool.ended') summaries.push(event.summary);
      },
    },
    [
      read,
      { ...read, title: 'repository: other' },
      { ...read, outcome: 'failed' },
      { ...read, rawOutput: { ...rawOutput, error: 'failed' } },
      { kind: 'end', stopReason: 'end_turn' },
    ],
  );
  expect(summaries).toEqual(['pinned lines', undefined, undefined, undefined]);
});

describe('the rejected-submit ceiling', () => {
  it('a typed carried-item defect stops at the third submit before the generic rejection cap', async () => {
    let calls = 0;
    const server: SessionToolServer = {
      serverName: 'solution_design',
      tools: [
        {
          name: SUBMIT,
          description: 'Submit.',
          inputSchema: { note: z.unknown() },
          handler: () => {
            calls += 1;
            return Promise.reject(
              calls === 3
                ? new GateDefectError({
                    code: 'doc_unknown_id',
                    field: 'documentConformance',
                    key: 'documentId',
                    id: 'rule.old',
                  })
                : new CarriedItemRefusalError('Repair this submission.', {
                    code: 'doc_unknown_id',
                    field: 'documentConformance',
                    key: 'documentId',
                    id: 'rule.old',
                  }),
            );
          },
        },
      ],
    };
    const result = await run(
      { sessionTools: server, submitTool: SUBMIT, maxRejectedSubmits: 1 },
      submits(10),
    );
    expect(result.stopReason).toBe('gate_defect');
    expect(calls).toBe(3);
  });

  it('ends the run at the ceiling, with its own stop reason', async () => {
    const tool = alwaysRefuses();
    const result = await run(
      { sessionTools: tool.server, submitTool: SUBMIT, maxRejectedSubmits: 3 },
      submits(10),
    );

    // Named apart from max_turns and budget on purpose: this is the one cause
    // where raising a cap is exactly the wrong response.
    expect(result.stopReason).toBe('rejected_submits');
    // It stopped AT the ceiling rather than running the script out.
    expect(tool.calls()).toBeLessThan(10);
    expect(tool.calls()).toBeGreaterThanOrEqual(3);
  });

  it('runs to the end when no ceiling is set — the old behaviour, unchanged', async () => {
    const tool = alwaysRefuses();
    const result = await run({ sessionTools: tool.server, submitTool: SUBMIT }, submits(4));
    expect(result.stopReason).toBe('end_turn');
    expect(tool.calls()).toBe(4);
  });

  it('a run that never names its submit tool is never capped by this', async () => {
    const tool = alwaysRefuses();
    const result = await run({ sessionTools: tool.server, maxRejectedSubmits: 1 }, submits(3));
    expect(result.stopReason).toBe('end_turn');
    expect(tool.calls()).toBe(3);
  });

  it('counts the refused submits on the captured turn, so the record can say why', async () => {
    const tool = alwaysRefuses();
    const result = await run(
      { sessionTools: tool.server, submitTool: SUBMIT, maxRejectedSubmits: 2 },
      submits(6),
    );
    const refused = (result.turns[0]?.toolCalls ?? []).filter(
      (call) => call.name === SUBMIT && call.isError === true,
    );
    expect(refused.length).toBeGreaterThanOrEqual(2);
    // 1a: the reason survives, so the failure message can carry it.
    expect(refused.at(-1)?.resultSummary).toContain('expected object, received string');
  });
});
