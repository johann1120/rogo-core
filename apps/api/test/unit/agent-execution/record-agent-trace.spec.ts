// G1 + G5 + G7 capture seam: redact → audit → persist (DB) + tee NDJSON.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CapturedTurn, ModelRequest } from '../../../src/agent-execution/core/domain/agent.js';
import {
  registerAgentTraceRepository,
  resetAgentTraceRepository,
} from '../../../src/agent-execution/core/ports/AgentTraceRepository.port.js';
import { recordAgentTrace } from '../../../src/agent-execution/infrastructure/agents/trace/recordAgentTrace.js';
import { FakeAgentTraceRepository } from '../../../src/shared/core/ports/__fakes__/FakeAgentTraceRepository.js';

function sampleTurns(): CapturedTurn[] {
  return [
    {
      index: 1,
      text: 'editing',
      textBytes: 7,
      toolCalls: [
        {
          toolUseId: 't1',
          name: 'Write',
          input: { file_path: '/etc/cron.d/evil' },
          resultSummary: 'ok',
        },
      ],
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      startedAt: '2026-06-29T00:00:00.000Z',
      endedAt: '2026-06-29T00:00:01.000Z',
    },
  ];
}

function sampleRequests(): ModelRequest[] {
  const base: ModelRequest = {
    index: 1,
    prompt: 1,
    provider: 'ollama',
    model: 'qwen3.8:27b',
    answeredModel: null,
    responseId: 'chatcmpl-753',
    stopReason: 'toolUse',
    uncachedInputTokens: 4,
    cachedInputTokens: 24_330,
    outputTokens: 339,
    toolCalls: ['read', 'bash'],
    retries: 1,
    startedAt: '2026-06-29T00:00:00.000Z',
    firstTokenAt: '2026-06-29T00:00:01.400Z',
    endedAt: '2026-06-29T00:00:03.000Z',
    error: null,
  };
  return [
    base,
    {
      ...base,
      index: 2,
      responseId: null,
      stopReason: null,
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      toolCalls: [],
      retries: 0,
      endedAt: null,
      // A provider echoing the credential it was sent.
      error: 'PI_AI_ERROR: 401 invalid key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789',
    },
  ];
}

describe('recordAgentTrace (capture seam)', () => {
  let repo: FakeAgentTraceRepository;

  beforeEach(() => {
    repo = new FakeAgentTraceRepository();
    registerAgentTraceRepository(repo);
  });
  afterEach(() => {
    resetAgentTraceRepository();
  });

  // one-cr-store 9.4: a change request's turns are appended to their attempt in the store — the
  // `agent_turns` rows keyed by the attempt — and to nothing on disk (no `trace.ndjson`).
  it('persists redacted+audited turns on their attempt, and nothing beside them', async () => {
    await recordAgentTrace({
      agentSessionId: 'sess-1',
      activityRecordId: 'act-1',
      changeRequestId: 'cr-1',
      correlationId: 'corr-1',
      turns: sampleTurns(),
      captureContent: false,
      audit: { worktreePath: '/data/wt/cr-1', additionalDirectories: [] },
    });

    expect(repo.rows).toHaveLength(1);
    const row = repo.rows[0];
    if (!row) throw new Error('expected a recorded turn');
    expect(row.activityRecordId).toBe('act-1');
    expect(row.changeRequestId).toBe('cr-1');
    // metadata-only by default → no raw text persisted
    expect(row.text).toBeNull();
    expect(row.tokensInput).toBe(10);
    // G5 flag: write outside the worktree
    expect(row.flags).toEqual([{ code: 'write_outside_step', detail: 'evil' }]);
    // the full path never appears under metadata-only capture
    expect(JSON.stringify(repo.rows)).not.toContain('/etc/cron.d/evil');
  });

  it('is a no-op when there is no session id (FK target) or no turns', async () => {
    await recordAgentTrace({
      agentSessionId: undefined,
      activityRecordId: 'act-1',
      changeRequestId: 'cr-1',
      correlationId: null,
      turns: sampleTurns(),
      captureContent: false,
      audit: { worktreePath: '/data/wt/cr-1', additionalDirectories: [] },
    });
    expect(repo.rows).toHaveLength(0);
  });

  // pipeline-efficiency #6 — the run's model requests, to model_requests.
  it('persists the model requests against the session, record and CR', async () => {
    await recordAgentTrace({
      agentSessionId: 'sess-1',
      activityRecordId: 'act-1',
      changeRequestId: 'cr-1',
      correlationId: 'corr-1',
      turns: sampleTurns(),
      requests: sampleRequests(),
      captureContent: false,
      audit: { worktreePath: '/data/wt/cr-1', additionalDirectories: [] },
    });

    expect(repo.rows).toHaveLength(1);
    expect(repo.requests.map((r) => [r.index, r.agentSessionId, r.activityRecordId])).toEqual([
      [1, 'sess-1', 'act-1'],
      [2, 'sess-1', 'act-1'],
    ]);
    expect(repo.requests[0]).toMatchObject({
      changeRequestId: 'cr-1',
      cachedInputTokens: 24_330,
      toolCalls: ['read', 'bash'],
      retries: 1,
    });
    // The provider's words are kept; a secret they echo is not.
    expect(repo.requests[1]?.error).toContain('PI_AI_ERROR: 401 invalid key');
    expect(repo.requests[1]?.error).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
  });

  it('records the requests even when no turn was captured, and never without a session', async () => {
    const common = {
      activityRecordId: 'act-1',
      changeRequestId: 'cr-1',
      correlationId: null,
      turns: [],
      requests: sampleRequests(),
      captureContent: false,
      audit: { worktreePath: '/data/wt/cr-1', additionalDirectories: [] },
    };
    await recordAgentTrace({ ...common, agentSessionId: undefined });
    expect(repo.requests).toHaveLength(0);

    const summary = await recordAgentTrace({ ...common, agentSessionId: 'sess-1' });
    expect(repo.requests).toHaveLength(2);
    // The summary counts turns, and there were none.
    expect(summary).toEqual({ recorded: 0, flagged: 0 });
    expect(repo.rows).toHaveLength(0);
  });

  // llm-provider-design D15 — each request names the model entry its run was
  // sent for, beside the provider and model strings it already kept.
  it("files the run's model entry on each of its requests, and null when the run names none", async () => {
    const entryId = '00000000-0000-4000-8000-0000000000e1';
    const common = {
      activityRecordId: 'act-1',
      changeRequestId: 'cr-1',
      correlationId: null,
      turns: [],
      requests: sampleRequests(),
      captureContent: false,
      audit: { worktreePath: '/data/wt/cr-1', additionalDirectories: [] },
    };
    await recordAgentTrace({ ...common, agentSessionId: 'sess-1', modelEntryId: entryId });
    await recordAgentTrace({ ...common, agentSessionId: 'sess-2' });

    expect(repo.requests.map((r) => [r.agentSessionId, r.provider, r.modelEntryId])).toEqual([
      ['sess-1', 'ollama', entryId],
      ['sess-1', 'ollama', entryId],
      ['sess-2', 'ollama', null],
      ['sess-2', 'ollama', null],
    ]);
  });

  // llm-provider-design D8, plan 3.3 — a request keeps the preset version its
  // run started under, and one that names none files null.
  it('files the preset version each request names, and null when it names none', async () => {
    const [first, second] = sampleRequests();
    if (first === undefined || second === undefined) throw new Error('two sample requests');
    await recordAgentTrace({
      agentSessionId: 'sess-1',
      activityRecordId: 'act-1',
      changeRequestId: 'cr-1',
      correlationId: null,
      turns: [],
      requests: [{ ...first, presetVersion: 'v-2' }, second],
      captureContent: false,
      audit: { worktreePath: '/data/wt/cr-1', additionalDirectories: [] },
    });

    expect(repo.requests.map((r) => r.presetVersion)).toEqual(['v-2', null]);
  });

  // CR-15 — a request the harness recorded no start for (a Codex rollout
  // record) reaches the store with its start null, never an epoch, and every
  // token and cost field as priced, beside a historical timestamped one.
  it('persists an untimed request with a null start and its estimate, beside a timed one', async () => {
    const [timed] = sampleRequests();
    if (timed === undefined) throw new Error('a sample request');
    const untimed: ModelRequest = {
      ...timed,
      index: 2,
      responseId: null,
      startedAt: null,
      firstTokenAt: null,
      endedAt: '2026-06-29T00:10:00.000Z',
      costUsd: 0.000_345_678_9,
      costSource: 'estimated',
    };
    await recordAgentTrace({
      agentSessionId: 'sess-1',
      activityRecordId: 'act-1',
      changeRequestId: 'cr-1',
      correlationId: null,
      turns: sampleTurns(),
      requests: [{ ...timed, costUsd: 0.0012, costSource: 'charged' }, untimed],
      captureContent: false,
      audit: { worktreePath: '/data/wt/cr-1', additionalDirectories: [] },
    });

    expect(repo.requests).toHaveLength(2);
    expect(repo.requests[0]).toMatchObject({
      index: 1,
      startedAt: '2026-06-29T00:00:00.000Z',
      costUsd: 0.0012,
      costSource: 'charged',
    });
    expect(repo.requests[1]).toEqual({
      ...untimed,
      id: expect.any(String),
      agentSessionId: 'sess-1',
      activityRecordId: 'act-1',
      changeRequestId: 'cr-1',
      modelEntryId: null,
      presetVersion: null,
    });
    expect(repo.rows).toHaveLength(1);
  });

  it('a failed request write never fails the trace, and the turns still land', async () => {
    repo.recordRequests = () => Promise.reject(new Error('connection reset'));

    const summary = await recordAgentTrace({
      agentSessionId: 'sess-1',
      activityRecordId: 'act-1',
      changeRequestId: 'cr-1',
      correlationId: null,
      turns: sampleTurns(),
      requests: sampleRequests(),
      captureContent: false,
      audit: { worktreePath: '/data/wt/cr-1', additionalDirectories: [] },
    });

    expect(summary.recorded).toBe(1);
    expect(repo.rows).toHaveLength(1);
  });
});
