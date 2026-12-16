// A streaming ACP agent (codex-acp) sends one `agent_message_chunk` per delta of a message; dsh
// sends one per message. The headless runner joins the chunks of one message, so `finalText`,
// the turn's text and the transcript hold the whole message, not its last delta.
//
// Seen on local 2026-10-19 (01-session-resume's by-hand run, step 9): the obligation judge runs on
// Codex, answered valid JSON every time (its rollout's `last_agent_message`), and Rogo parsed only
// the last delta — every judgement `invalid`, every design attempt stopped.

import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { readJsonReply } from '../../../src/shared/core/domain/model-reply.js';
import { createFakeAcpAgent, type FakeScript } from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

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

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost(silentLogger);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

async function run(script: FakeScript) {
  const fake = createFakeAcpAgent({ script });
  const runner = new AcpHeadlessRunner(
    {
      profile,
      routes: routesThrough('ollama'),
      host,
      dataDir: '/data',
      spawn: () => fake.spawn(),
    },
    silentLogger,
  );
  return runner.run({
    prompt: 'judge the obligations',
    cwd: '/data/worktrees/cr-1',
    model: 'ollama/qwen3.8:27b',
    permissionMode: 'bypassPermissions',
    authMode: 'none',
  });
}

// A model's JSON answer, the shape the retired obligation judge read (verified-review-cycle 11.4):
// what matters is that a reader of one JSON object parses the joined message.
const judgeAnswerSchema = z.object({
  judgements: z.array(z.object({ obligationId: z.string(), call: z.string() })),
});

const ANSWER =
  '{"judgements":[{"obligationId":"rule.auth-on-every-route#1","call":"unsupported"}]}';

describe('AcpHeadlessRunner: a streamed message is one message', () => {
  it('joins the chunks of one message into finalText, the turn and the transcript', async () => {
    const chunks = [
      '{"judgements":[{"obligationId":"rule.auth',
      '-on-every-route#1",',
      '"call":"unsupported"}]}',
    ];
    const result = await run([
      [
        ...chunks.map((text) => ({ kind: 'text' as const, text })),
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ]);

    expect(result.finalText).toBe(ANSWER);
    expect(result.turns[0]?.text).toBe(ANSWER);
    expect(result.turns[0]?.textBytes).toBe(Buffer.byteLength(ANSWER, 'utf8'));
    expect(result.transcript).toEqual([{ turn: 1, type: 'assistant', text: ANSWER }]);
  });

  it('gives a JSON reader an answer it can parse', async () => {
    const result = await run([
      [
        { kind: 'text', text: 'Here is my judgement:\n{"judgements":[' },
        { kind: 'thought', text: 'checking the routes' },
        { kind: 'text', text: '{"obligationId":"a#1","quote":"q","sentence":"s",' },
        { kind: 'text', text: '"call":"unsupported"}' },
        { kind: 'text', text: ']}' },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ]);

    expect(result.finalText).toBe(
      'Here is my judgement:\n{"judgements":[{"obligationId":"a#1","quote":"q","sentence":"s","call":"unsupported"}]}',
    );
    expect(readJsonReply(result.finalText, judgeAnswerSchema, { mode: 'first_object' }).ok).toBe(
      true,
    );
  });

  it('starts a new message after a tool call: finalText is the last message alone', async () => {
    const result = await run([
      [
        { kind: 'text', text: 'Reading ' },
        { kind: 'text', text: 'the file.' },
        { kind: 'toolCall', title: 'Read src/app.ts', tool: 'read' },
        { kind: 'text', text: 'Done: ' },
        { kind: 'text', text: 'it is fine.' },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ]);

    expect(result.finalText).toBe('Done: it is fine.');
    expect(result.transcript.filter((e) => e.type === 'assistant').map((e) => e.text)).toEqual([
      'Reading the file.',
      'Done: it is fine.',
    ]);
  });
});
