// _plans/cr-live-session-transcript-tool.md 2.3: a transcript read through the subscription gate
// in front of the real ACP runner, as a Codex step's is (CR-12's final review, prod 2026-10-28) —
// the Codex profile reads its rollout, a profile that reads none (Grok) says
// `KEEPS_NO_TRANSCRIPT` and not "the file is not there", and a missing rollout is null.

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Logger } from 'pino';
import { describe, expect, it } from 'vitest';

import { KEEPS_NO_TRANSCRIPT } from '../../../src/agent-execution/core/domain/session-transcript.js';
import type { IHeadlessAgentRunner } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  type AcpHeadlessConfig,
  AcpHeadlessRunner,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { createCodexLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.js';
import { createGrokLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/grok/launch-profile.js';
import { SubscriptionGate } from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionGate.js';
import { FakeSubscriptionStore } from '../../../src/shared/core/ports/__fakes__/FakeSubscriptionStore.js';

const THREAD = '01a17000-0000-7000-8000-000000000012';
const noop = (): undefined => undefined;

// The runner as the wiring builds it; reading a transcript spawns nothing.
function acp(profile: LaunchProfile, dataDir: string): IHeadlessAgentRunner {
  const config = { profile, dataDir } as unknown as AcpHeadlessConfig;
  return new AcpHeadlessRunner(config, { info: noop, warn: noop } as unknown as Logger);
}

function gate(dataDir: string): SubscriptionGate {
  const store = new FakeSubscriptionStore();
  return new SubscriptionGate({
    harness: 'codex',
    runner: acp(createCodexLaunchProfile({ dataDir, codexPath: () => 'codex' }), dataDir),
    runners: () => new Map([['grok', acp(createGrokLaunchProfile({ dataDir }), dataDir)]]),
    store: () => store,
    logger: { info: noop, warn: noop },
  });
}

describe('a transcript through the subscription gate', () => {
  it('reads a Codex rollout, says a harness keeps none, and null for a missing file', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'gate-transcript-'));
    const day = path.join(dataDir, 'harness', 'codex', 'sessions', '2026', '10', '28');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a temp dir this spec made
    mkdirSync(day, { recursive: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a temp dir this spec made
    writeFileSync(
      path.join(day, `rollout-2026-10-28T12-18-00-${THREAD}.jsonl`),
      JSON.stringify({
        timestamp: '2026-10-28T12:18:06.000Z',
        type: 'response_item',
        payload: { type: 'custom_tool_call', name: 'exec', input: 'cat plan.yaml' },
      }),
    );
    const subscription = gate(dataDir);

    expect(
      await subscription.readTranscript({ sessionId: THREAD, cwd: '/w', harness: 'codex' }),
    ).toEqual([
      {
        at: '2026-10-28T12:18:06.000Z',
        role: 'assistant',
        text: null,
        toolCalls: [{ name: 'exec', input: 'cat plan.yaml' }],
        toolResults: [],
      },
    ]);
    expect(
      await subscription.readTranscript({ sessionId: 'gone', cwd: '/w', harness: 'codex' }),
    ).toBeNull();
    expect(
      await subscription.readTranscript({ sessionId: THREAD, cwd: '/w', harness: 'grok' }),
    ).toBe(KEEPS_NO_TRANSCRIPT);
  });
});
