import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  AgentSession,
  SessionEventBody,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import {
  HeadlessRunError,
  type RunParams,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { AcpClient } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpClient.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import { AcpSessionRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpSession.js';
import type {
  LaunchProfile,
  LaunchRun,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import {
  assertPromptInput,
  countInputCharacters,
  PromptInputTooLargeError,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/prompt-input.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { codexErrorClass } from '../../../src/agent-execution/infrastructure/agents/harnesses/codex/error-class.js';
import { createCodexLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.js';
import { getLogger } from '../../../src/logger.js';
import {
  createFakeAcpAgent,
  type FakeAcpAgent,
  type FakeSessionState,
} from '../../_helpers/acp/FakeAcpAgent.js';

const noop = (): undefined => undefined;
const logger = { info: noop, warn: noop, error: noop, debug: noop } as unknown as Logger;
const codex = createCodexLaunchProfile({ dataDir: '/data' });
const LIMIT = codex.maxInputCharacters ?? 0;
const base: LaunchProfile = {
  id: 'input-fixture',
  command: () => 'fake',
  args: () => [],
  env: () => ({}),
  files: () => [],
  configOptions: () => [],
  toolNames: new Map(),
  untranslatedTools: new Map(),
  resume: 'resume',
  close: true,
  stateDir: () => '/data',
  maxInputCharacters: 30,
};
const launch: Omit<LaunchRun, 'tmpDir'> = {
  model: 'fixture',
  route: null,
  contextWindow: null,
  effort: null,
  permissionMode: 'default',
  authMode: 'subscription',
  settingSources: [],
  systemPromptAppend: null,
  tools: null,
  disallowedTools: [],
  cwd: '/wt',
  mcp: null,
};
function headless(fake: FakeAcpAgent, profile = base, spawn = () => fake.spawn()) {
  return new AcpHeadlessRunner(
    {
      profile,
      ownsModelAccess: true,
      routes: {
        route: () => Promise.reject(new Error('no route')),
        entryById: () => Promise.resolve(null),
      },
      host,
      dataDir: '/data',
      spawn,
    },
    logger,
  );
}
function params(over: Partial<RunParams> = {}): RunParams {
  return {
    prompt: 'body',
    cwd: '/wt',
    model: 'fixture',
    authMode: 'subscription',
    permissionMode: 'default',
    ...over,
  };
}
let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost(logger);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

async function untilTurn(session: AgentSession) {
  const events: SessionEventBody[] = [];
  for await (const event of session.events()) {
    events.push(event);
    if (
      event.kind === 'session.status' &&
      (event.status === 'idle' || event.status === 'error' || event.status === 'ended')
    )
      break;
  }
  return events;
}

describe('ACP final prompt admission', () => {
  it('counts Unicode code points independently of UTF-16 units and UTF-8 bytes', () => {
    const text = 'é🦊e\u0301';
    expect(countInputCharacters(text)).toBe(4);
    expect(text.length).toBe(5);
    expect(Buffer.byteLength(text, 'utf8')).toBe(9);
  });
  it.each([
    [-1, false],
    [0, false],
    [1, true],
  ] as const)('Codex boundary %+i', (delta, refused) => {
    expect(LIMIT).toBe(1_048_576);
    const text = '🦊'.repeat(LIMIT + delta);
    if (refused)
      expect(() => {
        assertPromptInput(codex, text);
      }).toThrow(PromptInputTooLargeError);
    else
      expect(() => {
        assertPromptInput(codex, text);
      }).not.toThrow();
  });
  it('does not invent a limit for an undeclared profile', () => {
    expect(() => {
      assertPromptInput({ id: 'uncapped' }, '🦊'.repeat(LIMIT + 1));
    }).not.toThrow();
  });
  it('sends large text unchanged through a profile with no declared cap', async () => {
    const text = '🦊'.repeat(LIMIT + 1);
    const fake = createFakeAcpAgent({ script: [[]] });
    const { maxInputCharacters, ...uncapped } = base;
    expect(maxInputCharacters).toBe(30);
    await headless(fake, uncapped).run(params({ prompt: text }));
    expect(fake.prompts).toEqual([text]);
  });
  it('refuses synchronously before RPC, logs only counts/identity, and preserves accepted text', async () => {
    const fake = createFakeAcpAgent({ script: [[], []] });
    const client = new AcpClient(base, logger, () => fake.spawn());
    const warn = vi.spyOn(getLogger(), 'warn').mockImplementation(noop);
    try {
      await client.start(launch, {
        onPermission: () => Promise.resolve({ outcome: { outcome: 'cancelled' } }),
        onUpdate: noop,
        onExit: noop,
      });
      const open = await client.newSession('/wt', []);
      const accepted = '🦊'.repeat(30);
      await client.prompt(open.sessionId, accepted);
      const secretText = 'DO_NOT_LOG_'.repeat(4);
      expect(() => client.prompt(open.sessionId, secretText)).toThrow(PromptInputTooLargeError);
      expect(fake.prompts).toEqual([accepted]);
      expect(warn).toHaveBeenCalledWith(
        {
          harness: base.id,
          actualCharacters: secretText.length,
          maxCharacters: 30,
          sessionId: open.sessionId,
        },
        'acp.prompt.input_refused',
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain(secretText);
      expect(codexErrorClass(new PromptInputTooLargeError('codex', 31, 30))).toBe('bad_request');
      expect(codexErrorClass(new Error('ordinary failure'))).toBe('unknown');
      await client.close(open.sessionId);
    } finally {
      warn.mockRestore();
      await client.dispose();
    }
  });
  it('includes initial instructions/schema/separators and rejects before spawning', async () => {
    const fake = createFakeAcpAgent({ script: [[]] });
    const spawn = vi.fn(() => fake.spawn());
    const runner = headless(fake, { ...base, instructionsInPrompt: true }, spawn);
    const error = await runner
      .run(params({ prompt: 'fits', systemPromptAppend: 'schema-and-instructions'.repeat(2) }))
      .catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(HeadlessRunError);
    expect(error).toMatchObject({
      errorClass: 'bad_request',
      cause: { harness: base.id, maxCharacters: 30 },
    });
    expect(spawn).not.toHaveBeenCalled();
    expect(fake.prompts).toEqual([]);
  });
  it('never retries or acknowledges an oversized follow-up as sent', async () => {
    const fake = createFakeAcpAgent({ script: [[], []] });
    const sent = vi.fn();
    const runner = headless(fake, { ...base, upstreamError: () => true, emptyTurn: () => true });
    const error = await runner
      .run(
        params({
          onTurnEnd: () => Promise.resolve('b'.repeat(31)),
          onFollowUpDisposition: sent,
          maxFollowUps: 3,
          maxUpstreamRetries: 3,
        }),
      )
      .catch((failure: unknown) => failure);
    expect(error).toMatchObject({ errorClass: 'bad_request', cause: { actualCharacters: 31 } });
    expect(fake.prompts).toEqual(['body']);
    expect(sent).not.toHaveBeenCalled();
  });
  it.each([
    false,
    true,
  ])('checks a resumed drive (fork requested: %s) without repeating its instructions', async (forkSession) => {
    const persistence = new Map<string, FakeSessionState>();
    const first = createFakeAcpAgent({ script: [[]] }, persistence);
    const firstResult = await headless(first, { ...base, instructionsInPrompt: true }).run(
      params({ systemPromptAppend: 'instructions' }),
    );
    const resumed = createFakeAcpAgent({ script: [[]] }, persistence);
    const second = await headless(resumed, { ...base, instructionsInPrompt: true }).run(
      params({
        resume: firstResult.sessionId,
        forkSession,
        systemPromptAppend: 'must-not-repeat'.repeat(100),
      }),
    );
    expect(second.sessionId).toBe(firstResult.sessionId);
    expect(resumed.prompts).toEqual(['body']);
    const refused = createFakeAcpAgent({ script: [[]] }, persistence);
    const spawn = vi.fn(() => refused.spawn());
    await expect(
      headless(refused, base, spawn).run(
        params({ prompt: 'x'.repeat(31), resume: firstResult.sessionId, forkSession }),
      ),
    ).rejects.toMatchObject({ errorClass: 'bad_request' });
    expect(spawn).not.toHaveBeenCalled();
    expect(refused.prompts).toEqual([]);
  });
  it('applies to hosted initial and later sends without consuming a refused message', async () => {
    const fake = createFakeAcpAgent({ script: [[], []] });
    const spawn = vi.fn(() => fake.spawn());
    const runner = new AcpSessionRunner(
      {
        profile: base,
        ownsModelAccess: true,
        routes: {
          route: () => Promise.reject(new Error('no route')),
        },
        host,
        dataDir: '/data',
        spawn,
      },
      logger,
    );
    const consumed = vi.fn();
    const session = await runner.open({
      cwd: '/wt',
      model: 'fixture',
      initialPrompt: 'fits',
      authMode: 'subscription',
      permissionMode: 'default',
      onMessageConsumed: consumed,
    });
    await untilTurn(session);
    await expect(
      session.sendUserMessage('x'.repeat(31), 'next', { by: 'owner' }),
    ).rejects.toBeInstanceOf(PromptInputTooLargeError);
    expect(consumed).not.toHaveBeenCalled();
    expect(fake.prompts).toEqual(['fits']);
    await session.close();
    spawn.mockClear();
    const refused = await runner.open({
      cwd: '/wt',
      model: 'fixture',
      initialPrompt: 'x'.repeat(31),
      authMode: 'subscription',
      permissionMode: 'default',
    });
    const events = await untilTurn(refused);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'session.status', status: 'error' }),
      ]),
    );
    expect(spawn).not.toHaveBeenCalled();
  });
});
