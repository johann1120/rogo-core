// The IArtifactPersister port CONTRACT (architecture-review Phase 11) — the
// output-data half: the semantic cases every adapter must satisfy, run once
// against the fake (`pnpm check`) and once against the Prisma adapter on the
// e2e database (`check:all`). The one that matters: two merges of DISJOINT
// keys issued concurrently both land. A read-modify-write adapter lost
// whichever finished first — the interactive session's draft upserts and the
// reconciler's projection race exactly like that.

import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { IArtifactPersister } from '../../src/change-requests/core/ports/ArtifactPersister.port.js';

export interface ArtifactPersisterContractHarness {
  port: IArtifactPersister;
  // A fresh activity record with the given outputData (null = unset).
  seedRecord(outputData: Record<string, unknown> | null): Promise<string>;
  readRecord(id: string): Promise<{
    outputData: Record<string, unknown> | null;
    inputData: Record<string, unknown> | null;
    status: string;
    deliveredSha: string | null;
  }>;
  reset(): Promise<void>;
  teardown?(): Promise<void>;
}

export function describePortContract(
  name: string,
  factory: () => Promise<ArtifactPersisterContractHarness>,
): void {
  describe(`IArtifactPersister contract — ${name}`, () => {
    let h: ArtifactPersisterContractHarness;

    beforeAll(async () => {
      h = await factory();
    });

    afterEach(async () => {
      await h.reset();
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it('keeps the evidence summary on the attempt, the latest one, apart from its output', async () => {
      const id = await h.seedRecord({ verdict: 'unchanged' });
      const deliveryId = randomUUID();
      const summary = {
        state: 'interrupted' as const,
        deliveryId,
        source: null,
        evidenceId: null,
        agentSessionId: null,
        experiments: 0,
        summary: '',
      };
      await h.port.saveReviewEvidence(id, summary);
      const observed = {
        ...summary,
        state: 'observed' as const,
        source: { head: 'h', tree: 't', pins: { sibling: 'sha' } },
        evidenceId: 'e1',
        experiments: 2,
        summary: 'append grows the list',
      };
      await h.port.saveReviewEvidence(id, observed);
      expect(await h.readRecord(id)).toMatchObject({
        inputData: { reviewEvidence: observed },
        outputData: { verdict: 'unchanged' },
      });
      await expect(h.port.saveReviewEvidence(randomUUID(), observed)).rejects.toThrow(
        'Missing evidence attempt',
      );
    });

    it('mergeOutputData merges a patch over the existing top-level keys', async () => {
      const id = await h.seedRecord({ shape: 'human_task', keep: 1, over: 'old' });
      await h.port.mergeOutputData(id, { over: 'new', added: true });
      expect((await h.readRecord(id)).outputData).toEqual({
        shape: 'human_task',
        keep: 1,
        over: 'new',
        added: true,
      });
    });

    it('mergeOutputData into an unset outputData creates it', async () => {
      const id = await h.seedRecord(null);
      await h.port.mergeOutputData(id, { draft: { a: 1 } });
      expect((await h.readRecord(id)).outputData).toEqual({ draft: { a: 1 } });
    });

    it('two concurrent merges of disjoint keys both land', async () => {
      const id = await h.seedRecord({ shape: 'human_task' });
      await Promise.all([
        h.port.mergeOutputData(id, { deliverable: { state: 'invalid' } }),
        h.port.mergeOutputData(id, { sessionResult: { ok: true } }),
      ]);
      expect((await h.readRecord(id)).outputData).toEqual({
        shape: 'human_task',
        deliverable: { state: 'invalid' },
        sessionResult: { ok: true },
      });
    });

    it('readOutputData returns what is stored, null when unset', async () => {
      const a = await h.seedRecord({ x: 1 });
      const b = await h.seedRecord(null);
      await expect(h.port.readOutputData(a)).resolves.toEqual({ x: 1 });
      await expect(h.port.readOutputData(b)).resolves.toBeNull();
    });

    it('markDelivered records the sha and, when asked, the status', async () => {
      const id = await h.seedRecord({ shape: 'human_task' });
      await h.port.markDelivered(id, 'abc123', null);
      let row = await h.readRecord(id);
      expect(row.deliveredSha).toBe('abc123');
      await h.port.markDelivered(id, 'def456', 'success');
      row = await h.readRecord(id);
      expect(row.deliveredSha).toBe('def456');
      expect(row.status).toBe('success');
    });

    it('retains an accepted report while projecting its completion handoff as blocked', async () => {
      const output = {
        shape: 'structured',
        summary: 'Accepted incomplete report',
        payload: { steps: [{ step: 'S1', status: 'blocked' }] },
      };
      const id = await h.seedRecord(output);
      await h.port.markDelivered(id, 'retained-sha', 'blocked');
      expect(await h.port.readOutputData(id)).toEqual(output);
      expect(await h.readRecord(id)).toMatchObject({
        deliveredSha: 'retained-sha',
        status: 'blocked',
      });
    });

    it('an unknown record throws on merge and on read', async () => {
      await expect(h.port.mergeOutputData(randomUUID(), { a: 1 })).rejects.toThrow();
      await expect(h.port.readOutputData(randomUUID())).rejects.toThrow();
    });

    it('recordExecution sets inputData.execution, unset case', async () => {
      const id = await h.seedRecord(null);
      await h.port.recordExecution(id, {
        agentId: 'agent-1',
        mode: 'headless',
        harness: 'claude_code',
        model: 'claude-opus-4',
        effort: 'high',
      });
      expect((await h.readRecord(id)).inputData).toEqual({
        execution: {
          agentId: 'agent-1',
          mode: 'headless',
          harness: 'claude_code',
          model: 'claude-opus-4',
          effort: 'high',
        },
      });
    });

    it('a later recordExecution overwrites the earlier one', async () => {
      const id = await h.seedRecord(null);
      await h.port.recordExecution(id, {
        agentId: 'agent-1',
        mode: 'headless',
        harness: 'claude_code',
        model: 'claude-opus-4',
        effort: 'high',
      });
      await h.port.recordExecution(id, {
        agentId: 'agent-2',
        mode: null,
        harness: 'none',
        model: null,
        effort: null,
      });
      expect((await h.readRecord(id)).inputData).toEqual({
        execution: {
          agentId: 'agent-2',
          mode: null,
          harness: 'none',
          model: null,
          effort: null,
        },
      });
    });

    it('an unknown record throws on recordExecution', async () => {
      await expect(
        h.port.recordExecution(randomUUID(), {
          agentId: 'agent-1',
          mode: null,
          harness: 'none',
          model: null,
          effort: null,
        }),
      ).rejects.toThrow();
    });
  });
}
