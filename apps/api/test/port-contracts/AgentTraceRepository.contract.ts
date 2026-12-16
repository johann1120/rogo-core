// The IAgentTraceRepository port CONTRACT: a model run's turns and requests
// recorded under either owner (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4b) — a change request's activity, as every run was before, or a
// feature's record. Run once against the fake (in `pnpm check`,
// AgentTraceRepository.fake.spec.ts) and once against the Prisma adapter on
// the e2e database (in `check:all`, agent-trace-repository.contract.e2e.spec.ts).
//
// A turn or a request hangs off a session, and a session is a row the port
// does not write, so the factory seeds one under each kind of owner.

import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ModelRequest } from '../../src/agent-execution/core/domain/agent.js';
import type { PersistableAgentTurn } from '../../src/agent-execution/core/domain/agent-trace.js';
import type { IAgentTraceRepository } from '../../src/agent-execution/core/ports/AgentTraceRepository.port.js';
import {
  type FeatureRunOwner,
  featureOwner,
} from '../../src/change-requests/core/domain/run-owner.js';

// The feature label the contract's owners carry; the adapters' reset removes
// every session under it.
export const CONTRACT_FEATURE = 'port-contract';

export interface ActivitySession {
  agentSessionId: string;
  activityRecordId: string;
  changeRequestId: string;
}

// A `model_requests` row as the table holds it, read past the port: whether its
// start is NULL, the start itself, and the cost at the column's stored scale
// (`Decimal(14, 10)`, as text).
export interface StoredRequestFact {
  agentSessionId: string;
  index: number;
  startIsNull: boolean;
  startedAt: string | null;
  costUsd: string | null;
  costSource: string | null;
}

export interface AgentTraceContractHarness {
  port: IAgentTraceRepository;
  // A change request's activity with one session under it.
  seedActivitySession(): Promise<ActivitySession>;
  // A session a feature owns; returns its id.
  seedFeatureSession(owner: FeatureRunOwner): Promise<string>;
  // The stored request rows of an activity, by session then index — the
  // runner's own read of the table, not the port's.
  storedActivityRequests(activityRecordId: string): Promise<StoredRequestFact[]>;
  reset(): Promise<void>;
  teardown?(): Promise<void>;
}

function turn(index: number): PersistableAgentTurn {
  return {
    index,
    textBytes: 0,
    toolCalls: [{ toolUseId: `t${String(index)}`, name: 'read', input: { bytes: 10 } }],
    usage: { inputTokens: 100 * index, outputTokens: 10 * index, totalTokens: 110 * index },
    startedAt: `2026-09-27T10:00:0${String(index)}.000Z`,
    endedAt: `2026-09-27T10:00:0${String(index)}.500Z`,
    flags: [],
  };
}

function request(index: number): ModelRequest {
  return {
    index,
    prompt: 1,
    provider: 'openrouter',
    model: 'qwen/qwen3.8',
    answeredModel: null,
    responseId: `gen-${String(index)}`,
    stopReason: 'toolUse',
    uncachedInputTokens: 40,
    cachedInputTokens: 2000,
    outputTokens: 120,
    toolCalls: ['read', 'ask_owner'],
    retries: 0,
    startedAt: `2026-09-27T10:00:0${String(index)}.000Z`,
    firstTokenAt: `2026-09-27T10:00:0${String(index)}.300Z`,
    endedAt: `2026-09-27T10:00:0${String(index)}.900Z`,
    error: null,
    costUsd: 0.0012,
    costSource: 'charged',
  };
}

// A historical request, timestamped at `second` — so its index and its start
// can disagree on order.
function timedAt(index: number, second: number): ModelRequest {
  const at = `2026-09-27T10:00:${String(second).padStart(2, '0')}`;
  return {
    ...request(index),
    startedAt: `${at}.000Z`,
    firstTokenAt: `${at}.300Z`,
    endedAt: `${at}.900Z`,
  };
}

// A request the harness recorded no start for (a Codex rollout record, CR-15):
// a subscription route's estimate, ended at the record's own timestamp.
function untimed(index: number): ModelRequest {
  return {
    ...request(index),
    responseId: null,
    startedAt: null,
    firstTokenAt: null,
    endedAt: `2026-09-27T10:01:0${String(index)}.000Z`,
    costUsd: 0.000_345_678_9,
    costSource: 'estimated',
  };
}

// Session then index, the order the table reads requests in.
function bySessionThenIndex<T extends { agentSessionId: string; index: number }>(rows: T[]): T[] {
  return rows.toSorted((a, b) => {
    if (a.agentSessionId === b.agentSessionId) return a.index - b.index;
    return a.agentSessionId < b.agentSessionId ? -1 : 1;
  });
}

function ownerOf(): FeatureRunOwner {
  return featureOwner(CONTRACT_FEATURE, randomUUID(), randomUUID());
}

export function describeAgentTraceContract(
  name: string,
  factory: () => Promise<AgentTraceContractHarness>,
): void {
  describe(`IAgentTraceRepository contract — ${name}`, () => {
    let h: AgentTraceContractHarness;

    beforeAll(async () => {
      h = await factory();
    });

    afterEach(async () => {
      await h.reset();
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it("records a change request's turns under its activity and CR, read as before", async () => {
      const run = await h.seedActivitySession();
      await h.port.recordTurns({
        agentSessionId: run.agentSessionId,
        activityRecordId: run.activityRecordId,
        changeRequestId: run.changeRequestId,
        correlationId: 'corr-1',
        turns: [turn(1), turn(2)],
      });

      const byActivity = await h.port.listTurnsForActivity(run.activityRecordId);
      expect(byActivity.map((t) => t.turnIndex)).toEqual([1, 2]);
      expect(byActivity[0]).toMatchObject({
        agentSessionId: run.agentSessionId,
        activityRecordId: run.activityRecordId,
        changeRequestId: run.changeRequestId,
        correlationId: 'corr-1',
        tokensInput: 100,
        tokensOutput: 10,
      });
      await expect(h.port.listTurnsForCr(run.changeRequestId, 10)).resolves.toHaveLength(2);
    });

    it("records a feature's turns and priced requests under its owner, read back by owner", async () => {
      const owner = ownerOf();
      const agentSessionId = await h.seedFeatureSession(owner);
      await h.port.recordTurns({
        agentSessionId,
        owner,
        correlationId: null,
        turns: [turn(1), turn(2)],
      });
      await h.port.recordRequests({ agentSessionId, owner, requests: [request(1), request(2)] });

      const turns = await h.port.listTurnsByOwner(owner.feature, owner.id);
      expect(turns.map((t) => t.turnIndex)).toEqual([1, 2]);
      expect(turns[1]).toMatchObject({
        agentSessionId,
        owner,
        correlationId: null,
        role: 'assistant',
        tokensInput: 200,
        tokensOutput: 20,
        toolCalls: [{ toolUseId: 't2', name: 'read', input: { bytes: 10 } }],
        startedAt: '2026-09-27T10:00:02.000Z',
        endedAt: '2026-09-27T10:00:02.500Z',
      });

      const requests = await h.port.listRequestsByOwner(owner.feature, owner.id);
      expect(requests.map((r) => r.index)).toEqual([1, 2]);
      expect(requests[0]).toMatchObject({ ...request(1), agentSessionId, owner });
    });

    it('reads by owner only what that owner recorded', async () => {
      const mine = ownerOf();
      const other = ownerOf();
      const mineSession = await h.seedFeatureSession(mine);
      const otherSession = await h.seedFeatureSession(other);
      await h.port.recordTurns({
        agentSessionId: mineSession,
        owner: mine,
        correlationId: null,
        turns: [turn(1)],
      });
      await h.port.recordTurns({
        agentSessionId: otherSession,
        owner: other,
        correlationId: null,
        turns: [turn(1), turn(2)],
      });
      await h.port.recordRequests({
        agentSessionId: otherSession,
        owner: other,
        requests: [request(1)],
      });

      await expect(h.port.listTurnsByOwner(CONTRACT_FEATURE, mine.id)).resolves.toHaveLength(1);
      await expect(h.port.listRequestsByOwner(CONTRACT_FEATURE, mine.id)).resolves.toEqual([]);
      // The same record id under another feature's label is another owner.
      await expect(h.port.listTurnsByOwner('another-feature', other.id)).resolves.toEqual([]);
    });

    it("keeps a feature's run out of every change request read", async () => {
      const run = await h.seedActivitySession();
      const owner = ownerOf();
      const featureSession = await h.seedFeatureSession(owner);
      await h.port.recordTurns({
        agentSessionId: run.agentSessionId,
        activityRecordId: run.activityRecordId,
        changeRequestId: run.changeRequestId,
        correlationId: null,
        turns: [turn(1)],
      });
      await h.port.recordTurns({
        agentSessionId: featureSession,
        owner,
        correlationId: null,
        turns: [turn(1), turn(2), turn(3)],
      });

      await expect(h.port.listTurnsForCr(run.changeRequestId, 10)).resolves.toHaveLength(1);
      await expect(h.port.listTurnsForActivity(run.activityRecordId)).resolves.toHaveLength(1);
      // And a CR's run never reads as a feature's.
      await expect(h.port.listTurnsByOwner(owner.feature, owner.id)).resolves.toHaveLength(3);
    });

    it("stores a change request's untimed requests with a NULL start beside timestamped ones", async () => {
      const run = await h.seedActivitySession();
      // Index 3 started before index 1: the index, not the start, is the order.
      await h.port.recordRequests({
        agentSessionId: run.agentSessionId,
        activityRecordId: run.activityRecordId,
        changeRequestId: run.changeRequestId,
        requests: [timedAt(1, 5), untimed(2), timedAt(3, 1), untimed(4)],
      });

      await expect(h.storedActivityRequests(run.activityRecordId)).resolves.toEqual([
        {
          agentSessionId: run.agentSessionId,
          index: 1,
          startIsNull: false,
          startedAt: '2026-09-27T10:00:05.000Z',
          costUsd: '0.0012000000',
          costSource: 'charged',
        },
        {
          agentSessionId: run.agentSessionId,
          index: 2,
          startIsNull: true,
          startedAt: null,
          costUsd: '0.0003456789',
          costSource: 'estimated',
        },
        {
          agentSessionId: run.agentSessionId,
          index: 3,
          startIsNull: false,
          startedAt: '2026-09-27T10:00:01.000Z',
          costUsd: '0.0012000000',
          costSource: 'charged',
        },
        {
          agentSessionId: run.agentSessionId,
          index: 4,
          startIsNull: true,
          startedAt: null,
          costUsd: '0.0003456789',
          costSource: 'estimated',
        },
      ]);
    });

    it("reads a feature's untimed requests back verbatim, by session then index", async () => {
      const owner = ownerOf();
      const first = await h.seedFeatureSession(owner);
      const second = await h.seedFeatureSession(owner);
      // Each session's indices out of time order, and the later-recorded
      // session's starts earlier than the other's.
      await h.port.recordRequests({
        agentSessionId: second,
        owner,
        requests: [untimed(1), timedAt(2, 1)],
      });
      await h.port.recordRequests({
        agentSessionId: first,
        owner,
        requests: [timedAt(1, 9), untimed(2), timedAt(3, 2)],
      });

      const requests = await h.port.listRequestsByOwner(owner.feature, owner.id);
      const expected = bySessionThenIndex([
        { agentSessionId: first, ...timedAt(1, 9) },
        { agentSessionId: first, ...untimed(2) },
        { agentSessionId: first, ...timedAt(3, 2) },
        { agentSessionId: second, ...untimed(1) },
        { agentSessionId: second, ...timedAt(2, 1) },
      ]);
      expect(requests.map((r) => [r.agentSessionId, r.index])).toEqual(
        expected.map((r) => [r.agentSessionId, r.index]),
      );
      expect(requests).toMatchObject(expected.map((r) => ({ ...r, owner })));
      // Null, never an epoch or any other stand-in.
      expect(requests.filter((r) => r.startedAt === null)).toHaveLength(2);
      expect(requests.map((r) => r.startedAt)).not.toContain('1970-01-01T00:00:00.000Z');
    });
  });
}
