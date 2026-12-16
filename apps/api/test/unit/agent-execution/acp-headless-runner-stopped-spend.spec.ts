// A drive that does not succeed still records what it spent (01-session-resume, Decision 4).
//
// 01's by-hand run, step 4: every interrupted dsh drive (a worker shutdown, a lost lease) and every
// one a completion check stopped recorded 0 requests and 0 tokens, though dsh's own session log
// held their model steps. The runner threw a bare `ActivityCancelledError` (or the refusal itself)
// with nothing attached; only a `HeadlessRunError` carried a partial. Now a cancelled or refused
// drive keeps its error's class — the cancel is what Temporal and the session's driver read — with
// the run's partial attached (`runPartialOf`).

import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ModelRequest } from '../../../src/agent-execution/core/domain/agent.js';
import { runPartialOf } from '../../../src/agent-execution/core/ports/run-partial.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import {
  ActivityCancelledError,
  WorkerInterruptedError,
} from '../../../src/change-requests/core/domain/cancellation.js';
import { createFakeAcpAgent } from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

const USAGE = { inputTokens: 52_000, outputTokens: 1900, totalTokens: 53_900 };

function request(index: number): ModelRequest {
  return {
    index,
    prompt: 1,
    provider: 'ollama',
    model: 'qwen3.8:27b',
    answeredModel: null,
    responseId: `chatcmpl-${String(index)}`,
    stopReason: 'toolUse',
    uncachedInputTokens: 300,
    cachedInputTokens: 25_000,
    outputTokens: 950,
    toolCalls: ['bash'],
    retries: 0,
    startedAt: '2026-10-19T19:30:00.000Z',
    firstTokenAt: '2026-10-19T19:30:05.000Z',
    endedAt: '2026-10-19T19:30:20.000Z',
    error: null,
  };
}

// The harness's own record of the session: what dsh's session log holds.
const profile: LaunchProfile = {
  id: 'fake',
  command: () => 'fake-agent',
  args: () => [],
  env: () => ({}),
  files: () => [],
  configOptions: () => [],
  toolNames: new Map([['bash', 'Bash']]),
  untranslatedTools: new Map(),
  resume: 'resume',
  close: true,
  stateDir: (dataDir) => `${dataDir}/harness/fake`,
  recordedSession: () => Promise.resolve({ usage: USAGE, requests: [request(1), request(2)] }),
};

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost(silentLogger);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

// A drive that works (two tool calls) and then holds until it is stopped; `reason` is the abort.
async function stoppedDrive(reason: Error): Promise<unknown> {
  const controller = new AbortController();
  const fake = createFakeAcpAgent({
    script: [
      [
        { kind: 'toolCall', title: 'bash' },
        { kind: 'toolCall', title: 'bash' },
        { kind: 'hold' },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ],
    onEvent: (_sessionId, event) => {
      if (event.kind === 'prompt')
        setTimeout(() => {
          controller.abort(reason);
        }, 20);
    },
  });
  const runner = new AcpHeadlessRunner(
    { profile, routes: routesThrough('ollama'), host, dataDir: '/data', spawn: () => fake.spawn() },
    silentLogger,
  );
  return runner
    .run({
      prompt: 'design it',
      cwd: '/data/worktrees/cr-8',
      model: 'ollama/qwen3.8:27b',
      permissionMode: 'bypassPermissions',
      authMode: 'none',
      signal: controller.signal,
    })
    .then(
      () => null,
      (error: unknown) => error,
    );
}

describe('AcpHeadlessRunner: a stopped drive carries what it spent', () => {
  it('an interrupted drive rejects as a cancel, with the recorded usage and requests attached', async () => {
    const failure = await stoppedDrive(new WorkerInterruptedError());

    // Still the cancel Temporal reports as cancelled (`AbortError`).
    expect(failure).toBeInstanceOf(ActivityCancelledError);
    expect((failure as Error).name).toBe('AbortError');
    const partial = runPartialOf(failure);
    expect(partial).not.toBeNull();
    expect(partial?.usage).toEqual(USAGE);
    expect(partial?.requests?.map((r) => r.index)).toEqual([1, 2]);
    expect(partial?.turns[0]?.toolCalls).toHaveLength(2);
    expect(partial?.stopReason).toBe('error');
  });

  it('a person’s cancel carries its spend too', async () => {
    const failure = await stoppedDrive(new ActivityCancelledError());
    expect(failure).toBeInstanceOf(ActivityCancelledError);
    expect(runPartialOf(failure)?.usage).toEqual(USAGE);
  });
});
