// H1 — record/replay round-trip for the batch headless runner. Record a (faked)
// run to a keyed cassette, then replay it back with no SDK; assert a miss throws
// (no silent live fallback) and the key is stable per inputs.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunParams } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { RecordedClaudeCodeRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/record-replay/RecordedClaudeCodeRunner.js';
import { RecordingClaudeCodeRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/record-replay/RecordingClaudeCodeRunner.js';
import { cassetteKey } from '../../../src/agent-execution/infrastructure/agents/harnesses/record-replay/runCassette.js';
import { getLogger } from '../../../src/logger.js';
import { FakeClaudeCodeRunner } from '../../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';

const PARAMS: RunParams = {
  prompt: 'implement the guard',
  cwd: '/data/wt/cr-1',
  model: 'claude-sonnet-4-5',
  authMode: 'subscription',
  systemPromptAppend: 'You are a developer.',
};

describe('claude run cassette (H1)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'rogo-cassette-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('records a run and replays it verbatim with no SDK', async () => {
    const inner = new FakeClaudeCodeRunner(() => ({
      finalText: 'done',
      totalCostUsd: 0.04,
      numTurns: 3,
      turns: [
        {
          index: 1,
          textBytes: 4,
          toolCalls: [{ toolUseId: 't1', name: 'Edit', input: { file_path: 'a.ts' } }],
          startedAt: 'T',
          endedAt: 'T',
        },
      ],
    }));
    const recorder = new RecordingClaudeCodeRunner(inner, dir, getLogger(), () => 'T0');
    const recorded = await recorder.run(PARAMS);

    const replayer = new RecordedClaudeCodeRunner(dir);
    const replayed = await replayer.run(PARAMS);

    expect(replayed.finalText).toBe('done');
    expect(replayed.numTurns).toBe(3);
    expect(replayed.turns[0]?.toolCalls[0]?.name).toBe('Edit');
    expect(replayed).toEqual(recorded);
    // The replay made no inner SDK call.
    expect(inner.calls).toHaveLength(1);
  });

  it('throws on a cassette miss (no silent live fallback)', async () => {
    const replayer = new RecordedClaudeCodeRunner(dir);
    await expect(replayer.run(PARAMS)).rejects.toThrow(/no cassette/);
  });

  it('keys by behaviour-determining inputs', () => {
    expect(cassetteKey(PARAMS)).toBe(cassetteKey({ ...PARAMS }));
    expect(cassetteKey(PARAMS)).not.toBe(cassetteKey({ ...PARAMS, prompt: 'something else' }));
    // authMode is a credential selector, not behaviour — same key.
    expect(cassetteKey(PARAMS)).toBe(cassetteKey({ ...PARAMS, authMode: 'subscription' }));
  });
});
