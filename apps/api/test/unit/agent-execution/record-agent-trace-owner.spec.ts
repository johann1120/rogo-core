// A feature's model run through the capture seam
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4b): the same
// redaction, audit, pricing fields and NDJSON trail a change request's run
// gets, recorded under the feature's owner in place of an activity and a CR.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CapturedTurn, ModelRequest } from '../../../src/agent-execution/core/domain/agent.js';
import {
  registerAgentTraceRepository,
  resetAgentTraceRepository,
  traceOwnerInput,
  traceOwnerOf,
} from '../../../src/agent-execution/core/ports/AgentTraceRepository.port.js';
import { recordAgentTrace } from '../../../src/agent-execution/infrastructure/agents/trace/recordAgentTrace.js';
import { activityOwner, featureOwner } from '../../../src/change-requests/core/domain/run-owner.js';
import { FakeAgentTraceRepository } from '../../../src/shared/core/ports/__fakes__/FakeAgentTraceRepository.js';

const error = vi.hoisted(() => vi.fn());
vi.mock('../../../src/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/logger.js')>();
  return { ...actual, getLogger: () => ({ ...actual.getLogger(), error }) };
});

const OWNER = featureOwner('cr-intake', 'intake-1', 'customer-1');
const WORKSPACE = '/data/intake/intake-1';

function turns(): CapturedTurn[] {
  return [
    {
      index: 1,
      text: 'reading the request',
      textBytes: 19,
      toolCalls: [
        {
          toolUseId: 't1',
          name: 'Write',
          input: { file_path: '/data/wt/other/escape.md' },
          resultSummary: 'ok',
        },
      ],
      usage: { inputTokens: 30, outputTokens: 7, totalTokens: 37 },
      startedAt: '2026-09-27T10:00:00.000Z',
      endedAt: '2026-09-27T10:00:01.000Z',
    },
  ];
}

function requests(): ModelRequest[] {
  return [
    {
      index: 1,
      prompt: 1,
      provider: 'openrouter',
      model: 'qwen/qwen3.8',
      answeredModel: null,
      responseId: 'gen-1',
      stopReason: 'toolUse',
      uncachedInputTokens: 30,
      cachedInputTokens: 0,
      outputTokens: 7,
      toolCalls: ['Write'],
      retries: 0,
      startedAt: '2026-09-27T10:00:00.000Z',
      firstTokenAt: '2026-09-27T10:00:00.400Z',
      endedAt: '2026-09-27T10:00:01.000Z',
      error: 'upstream said sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789',
      costUsd: 0.000_42,
      costSource: 'charged',
    },
  ];
}

describe('recordAgentTrace — a feature-owned run', () => {
  let repo: FakeAgentTraceRepository;

  beforeEach(() => {
    repo = new FakeAgentTraceRepository();
    registerAgentTraceRepository(repo);
    error.mockClear();
  });
  afterEach(() => {
    resetAgentTraceRepository();
  });

  it('records turns and priced requests under the owner, with no activity or CR', async () => {
    const summary = await recordAgentTrace({
      agentSessionId: 'sess-f',
      owner: OWNER,
      correlationId: null,
      turns: turns(),
      requests: requests(),
      captureContent: false,
      audit: { worktreePath: WORKSPACE, additionalDirectories: [] },
    });

    expect(summary).toEqual({ recorded: 1, flagged: 1 });
    const [turn] = await repo.listTurnsByOwner('cr-intake', 'intake-1');
    expect(turn).toMatchObject({
      agentSessionId: 'sess-f',
      owner: OWNER,
      // Content-gated exactly as a CR's run is.
      text: null,
      tokensInput: 30,
      // The audit ran against the feature's workspace.
      flags: [{ code: 'write_outside_step', detail: 'escape.md' }],
    });
    const [request] = await repo.listRequestsByOwner('cr-intake', 'intake-1');
    expect(request).toMatchObject({
      agentSessionId: 'sess-f',
      owner: OWNER,
      responseId: 'gen-1',
      costUsd: 0.000_42,
      costSource: 'charged',
    });
    expect(request?.error).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');

    // Nothing reads as a change request's.
    expect(repo.rows.map((r) => [r.activityRecordId, r.changeRequestId])).toEqual([[null, null]]);
    expect(repo.requests.map((r) => [r.activityRecordId, r.changeRequestId])).toEqual([
      [null, null],
    ]);
    await expect(repo.listTurnsByOwner('cr-intake', 'intake-2')).resolves.toEqual([]);
  });

  // CR-15 — a hosted run's untimed request keeps its owner and its estimate,
  // and its start reads back null, in session and index order.
  it('records an untimed request under the owner with a null start and its estimate', async () => {
    const [timed] = requests();
    if (timed === undefined) throw new Error('a sample request');
    const untimed: ModelRequest = {
      ...timed,
      index: 2,
      responseId: null,
      error: null,
      startedAt: null,
      firstTokenAt: null,
      endedAt: '2026-09-27T10:10:00.000Z',
      costUsd: 0.000_123_456_7,
      costSource: 'estimated',
    };
    await recordAgentTrace({
      agentSessionId: 'sess-f',
      owner: OWNER,
      correlationId: null,
      turns: [],
      requests: [untimed, { ...timed, index: 1 }],
      captureContent: false,
      audit: { worktreePath: WORKSPACE, additionalDirectories: [] },
    });

    const owned = await repo.listRequestsByOwner('cr-intake', 'intake-1');
    expect(owned.map((r) => [r.index, r.startedAt])).toEqual([
      [1, '2026-09-27T10:00:00.000Z'],
      [2, null],
    ]);
    expect(owned[1]).toMatchObject({
      agentSessionId: 'sess-f',
      owner: OWNER,
      uncachedInputTokens: 30,
      outputTokens: 7,
      firstTokenAt: null,
      endedAt: '2026-09-27T10:10:00.000Z',
      costUsd: 0.000_123_456_7,
      costSource: 'estimated',
    });
    expect(error).not.toHaveBeenCalled();
  });

  // one-cr-store 9.4: a feature's run outside a change request has no attempt in the CR store —
  // its turns are its owner's rows, and nothing is written beside them.
  it('files a feature run’s turns under its owner, with no attempt', async () => {
    await recordAgentTrace({
      agentSessionId: 'sess-f',
      owner: OWNER,
      correlationId: null,
      turns: turns(),
      captureContent: false,
      audit: { worktreePath: WORKSPACE, additionalDirectories: [] },
    });

    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0]?.activityRecordId).toBeNull();
    expect(repo.rows[0]?.changeRequestId).toBeNull();
    expect(await repo.listTurnsByOwner('cr-intake', 'intake-1')).toHaveLength(1);
  });

  it('logs a failed write by owner, and the failure never fails the run', async () => {
    repo.recordTurns = () => Promise.reject(new Error('connection reset'));
    repo.recordRequests = () => Promise.reject(new Error('connection reset'));

    const summary = await recordAgentTrace({
      agentSessionId: 'sess-f',
      owner: OWNER,
      correlationId: null,
      turns: turns(),
      requests: requests(),
      captureContent: false,
      audit: { worktreePath: WORKSPACE, additionalDirectories: [] },
    });

    expect(summary.recorded).toBe(1);
    expect(error.mock.calls).toEqual([
      [
        {
          ownerFeature: 'cr-intake',
          ownerId: 'intake-1',
          err: expect.objectContaining({ message: 'connection reset' }),
        },
        'agent_trace.requests.persist.failed',
      ],
      [
        {
          ownerFeature: 'cr-intake',
          ownerId: 'intake-1',
          err: expect.objectContaining({ message: 'connection reset' }),
        },
        'agent_trace.persist.failed',
      ],
    ]);
  });
});

describe('traceOwnerOf / traceOwnerInput', () => {
  it("reads a CR run's two ids as its activity owner, and a feature's owner as given", () => {
    expect(traceOwnerOf({ activityRecordId: 'act-1', changeRequestId: 'cr-1' })).toEqual(
      activityOwner('act-1', 'cr-1'),
    );
    expect(traceOwnerOf({ owner: OWNER })).toEqual(OWNER);
  });

  it('gives back the input fields an owner is recorded with', () => {
    expect(traceOwnerInput(activityOwner('act-1', 'cr-1'))).toEqual({
      activityRecordId: 'act-1',
      changeRequestId: 'cr-1',
    });
    expect(traceOwnerInput(OWNER)).toEqual({ owner: OWNER });
  });
});
