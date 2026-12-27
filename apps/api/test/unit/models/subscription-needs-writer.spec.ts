import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type {
  IHeadlessAgentRunner,
  RunParams,
  RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { noRun } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { NeedsWriterUnavailableError } from '../../../src/change-requests/core/ports/NeedsWriter.port.js';
import {
  registerSubscriptionLogin,
  resetSubscriptionLogins,
} from '../../../src/models/core/ports/SubscriptionLogin.port.js';
import { SubscriptionGate } from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionGate.js';
import {
  INTAKE_NEEDS_ACTIVITY,
  SubscriptionNeedsWriter,
} from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionNeedsWriter.js';
import {
  acquireSlot,
  holdSlot,
} from '../../../src/models/infrastructure/agents/subscriptions/slots.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import { FakeSubscriptionStore } from '../../../src/shared/core/ports/__fakes__/FakeSubscriptionStore.js';
import { verifierAgent } from '../../_helpers/claim-verifier-agent.js';

const noop = (): undefined => undefined;
const logger = { info: noop, warn: noop };
const SCOPE = { intakeId: 'intake-1', repositoryId: 'repo-1' };

const OPUS = verifierAgent({
  id: 'agent-needs',
  name: 'claude-headless-needs',
  family: 'anthropic',
  harness: 'claude_code',
  model: 'claude-opus-5-5',
  effort: 'high',
});

function answering(reply: string, over: Partial<RunResult> = {}) {
  const asked: RunParams[] = [];
  const runner: IHeadlessAgentRunner = {
    run(params) {
      asked.push(params);
      return Promise.resolve({ ...noRun(), finalText: reply, ...over });
    },
  };
  return { asked, runner };
}

async function oneSlot(): Promise<FakeSubscriptionStore> {
  const store = new FakeSubscriptionStore();
  await store.ensure(['claude_code']);
  await store.updateSettings('claude_code', { maxConcurrent: 1 });
  return store;
}

function writerOn(
  runner: IHeadlessAgentRunner,
  agent: Agent | null = OPUS,
  scopes: unknown[] = [],
): SubscriptionNeedsWriter {
  return new SubscriptionNeedsWriter({
    agentOf: (scope) => {
      scopes.push(scope);
      return Promise.resolve(agent);
    },
    runner: () => runner,
    logger,
  });
}

function gated(store: FakeSubscriptionStore, runner: IHeadlessAgentRunner): SubscriptionGate {
  return new SubscriptionGate({
    harness: 'claude_code',
    runner,
    store: () => store,
    logger,
    beat: noop,
  });
}

async function unavailable(run: Promise<string>): Promise<NeedsWriterUnavailableError> {
  const error: unknown = await run.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof NeedsWriterUnavailableError)) {
    throw new Error(`expected the writer to be unavailable, got ${String(error)}`);
  }
  return error;
}

beforeEach(() => {
  registerSubscriptionLogin('claude_code', { hasLogin: () => Promise.resolve(true) });
});
afterEach(() => {
  resetSubscriptionLogins();
});

describe('the needs writer on the subscription', () => {
  it('runs the agent its assignment names, at its model and effort, with no tools', async () => {
    const { asked, runner } = answering('{"needs":[]}');
    const scopes: unknown[] = [];

    const text = await writerOn(runner, OPUS, scopes).write('the prompt', SCOPE);

    expect(text).toBe('{"needs":[]}');
    expect(scopes).toEqual([SCOPE]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      prompt: 'the prompt',
      model: 'claude-opus-5-5',
      effort: 'high',
      authMode: 'subscription',
      apiKeyUse: 'intake',
      tools: [],
      settingSources: [],
      identity: { purpose: INTAKE_NEEDS_ACTIVITY },
    });
    expect(asked[0]?.subscription?.leaseKind).toBe('judge');
    expect(asked[0]?.subscription?.holder).toMatch(/^intake-needs:/);
  });

  it('follows a changed assignment: another agent, another model', async () => {
    const { asked, runner } = answering('ok');
    await writerOn(runner, { ...OPUS, model: 'claude-sonnet-5-6', effort: 'low' }).write(
      'p',
      SCOPE,
    );
    expect(asked[0]).toMatchObject({ model: 'claude-sonnet-5-6', effort: 'low' });
  });

  it('is unavailable when the assignment names no headless model agent', async () => {
    const { asked, runner } = answering('ok');
    for (const agent of [
      null,
      { ...OPUS, type: 'human' as const },
      { ...OPUS, mode: 'auto_session' as const },
    ]) {
      const error = await unavailable(writerOn(runner, agent).write('p', SCOPE));
      expect(error.reason).toBe('no_agent');
      expect(error.detail).toContain(INTAKE_NEEDS_ACTIVITY);
    }
    expect(asked).toEqual([]);
  });

  it('runs while the analyst that asked holds the only slot', async () => {
    const store = await oneSlot();
    const held = await acquireSlot({
      store,
      harness: 'claude_code',
      kind: 'headless',
      holder: 'intake-run',
      waitMs: 0,
    });
    if (held === null) throw new Error('the analyst took no slot');
    const release = holdSlot(store, held, logger);
    const { asked, runner } = answering('written');

    await expect(writerOn(gated(store, runner)).write('p', SCOPE)).resolves.toBe('written');

    expect(asked).toHaveLength(1);
    expect((await store.get('claude_code'))?.leases.map((lease) => lease.kind)).toEqual([
      'headless',
    ]);
    await release();
  });

  it('is not logged in when its subscription has no login, and nothing runs', async () => {
    registerSubscriptionLogin('claude_code', { hasLogin: () => Promise.resolve(false) });
    const store = await oneSlot();
    const { asked, runner } = answering('written');

    const error = await unavailable(writerOn(gated(store, runner)).write('p', SCOPE));

    expect(error.reason).toBe('not_logged_in');
    expect(error.detail).toBe('claude_code/claude-opus-5-5');
    expect(asked).toEqual([]);
  });

  it('is unavailable, with the reason, when its subscription is turned off', async () => {
    const store = await oneSlot();
    await store.updateSettings('claude_code', { enabled: false });
    const { runner } = answering('written');

    const error = await unavailable(writerOn(gated(store, runner)).write('p', SCOPE));

    expect(error.reason).toBe('unavailable');
    expect(error.detail).toContain('claude_code/claude-opus-5-5');
  });

  it('fails, and is not unavailable, when the run stops without an answer', async () => {
    const { runner } = answering('half', { stopReason: 'max_turns' });
    await expect(writerOn(runner).write('p', SCOPE)).rejects.toThrow('stopped on max_turns');
  });
});
