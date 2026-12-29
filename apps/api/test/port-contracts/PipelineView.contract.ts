// The PipelineView port CONTRACT (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6a): what the CR workflow's one derivation answers, from records written the
// way the pipeline writes them. Run over the in-memory facts
// (PipelineView.fake.spec.ts, in `pnpm check`) and over Prisma
// (test/e2e/change-requests/pipeline-view.contract.e2e.spec.ts, in `check:all`): the two
// batch readers must lead CorePipelineView to the same answers.
//
// Temporal and the system status are the contract's own stand-ins: the Prisma
// run cannot measure Temporal, and neither run needs it to.

import { randomUUID } from 'node:crypto';

import type { CrStatus } from '@rogo/api-schemas';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LazyBase } from '../../src/change-requests/core/pipeline/basis.js';
import type { PipelineFactsReader } from '../../src/change-requests/core/pipeline/in-flight/facts.js';
import { CorePipelineView } from '../../src/change-requests/core/pipeline/in-flight/pipeline-view.js';
import type { loadCrStateView } from '../../src/change-requests/core/pipeline/read-cr-state-view.js';
import type { PipelineView } from '../../src/change-requests/core/ports/PipelineView.port.js';
import type { SystemStatusReport } from '../../src/platform/core/domain/system-status.js';
import type { WorkflowHealth } from '../../src/shared/core/ports/WorkflowEngine.port.js';

export interface ContractChangeRequest {
  status: CrStatus;
  createdAt: Date;
  // Stamped as the state service stamps them.
  startedAt?: Date | null;
  completedAt?: Date | null;
  pausedAt?: Date | null;
  prUrl?: string | null;
  // `metadata.areas`, each the primary or a touched area.
  areas?: string[];
  // What it was written against (stage 4, 7b).
  briefSha?: string | null;
  baseSha?: string | null;
  // Its stop point (_plans/mvp-rework/10-cr-orchestration.md).
  stopAfter?: string | null;
  stoppedAt?: Date | null;
  releasedBy?: string | null;
  releasedAt?: Date | null;
}

// As the executor writes a record: its step key, its round in its
// parameters, `in_progress` while it runs.
export interface ContractRecord {
  activityType: string;
  stepKey: string;
  cycle?: number;
  phaseId?: string | null;
  // `asked`: a run that asked the person (05-asking-the-person).
  status: 'in_progress' | 'success' | 'failed' | 'blocked' | 'waiting' | 'asked';
  startedAt: Date;
  completedAt?: Date | null;
  lastProgressAt?: Date | null;
  errorMessage?: string | null;
  outputData?: Record<string, unknown> | null;
  // The commit its deliverable was projected from.
  deliveredSha?: string | null;
}

export interface PipelineWriter {
  changeRequest(input: ContractChangeRequest): Promise<string>;
  record(changeRequestId: string, input: ContractRecord): Promise<string>;
  // Explicit current design authority; other records remain immutable history.
  designDelivery?(changeRequestId: string, activityType: string, recordId: string): Promise<void>;
  // A phase, and what its commit changed (`op` `M` unless given; a rename's former path in
  // `from`); a superseded one is a redo's past. `committed`: its commit landed (a commit id
  // recorded), with or without a capture of what it changed.
  phase(
    changeRequestId: string,
    input: {
      number: number;
      superseded?: boolean;
      committed?: boolean;
      files?: { path: string; pipeline: boolean; op?: 'A' | 'M' | 'D' | 'R'; from?: string }[];
    },
  ): Promise<string>;
  ticket(
    changeRequestId: string,
    input: {
      kind: 'human' | 'auto_session' | 'user_session' | 'ask';
      activityType: string;
      createdAt: Date;
    },
  ): Promise<string>;
  // As the archiver keeps it: a phase event's phase in its entity.
  event(
    changeRequestId: string,
    input: {
      type: 'cr.blocked' | 'cr.gate.max_cycles';
      occurredAt: Date;
      data: Record<string, unknown>;
      phaseId?: string | null;
    },
  ): Promise<void>;
  // An agent session of the record; `ended` once the run is over.
  session(recordId: string, input: { costUsd: number | null; ended: boolean }): Promise<void>;
}

export interface PipelineViewContractHarness {
  facts: PipelineFactsReader;
  repositoryId: string;
  write: PipelineWriter;
  teardown?(): Promise<void>;
  loadStateView?: typeof loadCrStateView;
}

const MIN = 60_000;

// A commit id of its own for each case: the Prisma run shares its database.
function sha(): string {
  return randomUUID().replaceAll('-', '').padEnd(40, '0');
}

function ago(minutes: number): Date {
  return new Date(Date.now() - minutes * MIN);
}

function report(failing: string | null): SystemStatusReport {
  return {
    status: failing === null ? 'operational' : 'degraded',
    version: 'contract',
    uptimeSeconds: 1,
    checks:
      failing === null
        ? []
        : [{ id: failing, title: failing, blocking: false, latencyMs: 1, passed: false }],
  };
}

export function describePipelineViewContract(
  name: string,
  setup: () => Promise<PipelineViewContractHarness>,
): void {
  describe(`PipelineView contract — ${name}`, () => {
    let h: PipelineViewContractHarness;
    let view: PipelineView;
    let health: Map<string, WorkflowHealth>;
    let failing: string | null;
    // The base reader's clone, and what it stored: a start commit's parent.
    let parents: Map<string, string>;
    let recorded: Map<string, string>;

    // One harness for the suite: every case writes change requests of its
    // own and reads them by id.
    beforeAll(async () => {
      h = await setup();
    });
    beforeEach(() => {
      health = new Map();
      failing = null;
      parents = new Map();
      recorded = new Map();
      const lazy = new LazyBase({
        parentOf: (_repositoryId, start) => Promise.resolve(parents.get(start) ?? null),
        record: (id, base) => {
          recorded.set(id, base);
          return Promise.resolve();
        },
        warn: () => {
          /* nothing fails here */
        },
      });
      view = new CorePipelineView({
        facts: h.facts,
        ...(h.loadStateView === undefined ? {} : { loadStateView: h.loadStateView }),
        health: (id) =>
          Promise.resolve(
            health.get(id) ?? {
              stuck: false,
              attempt: 1,
              reason: null,
              pending: null,
              runId: null,
            },
          ),
        systemStatus: () => Promise.resolve(report(failing)),
        areaIndex: () => Promise.resolve(null),
        activityNames: () =>
          Promise.resolve(new Map([['solution_architect', 'Solution architect']])),
        pendingTickets: () => Promise.resolve([]),
        vscodeLinks: () => Promise.resolve(new Map()),
        typical: { get: () => ({}) },
        now: () => new Date(),
        thresholds: {
          quietAfterMs: 10 * MIN,
          notPickedUpAfterMs: 2 * MIN,
          waitOverdueMs: 72 * 60 * MIN,
        },
        baseOf: (cr) => lazy.baseOf(cr),
      });
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    const DESIGN_KEY = 'default-cr-2--solution_architect/cycle-1';

    async function started(status: CrStatus = 'design'): Promise<string> {
      return h.write.changeRequest({ status, createdAt: ago(60), startedAt: ago(59) });
    }

    async function architect(
      crId: string,
      overrides: Partial<ContractRecord> = {},
    ): Promise<string> {
      return h.write.record(crId, {
        activityType: 'solution_architect',
        stepKey: DESIGN_KEY,
        status: 'in_progress',
        startedAt: ago(30),
        lastProgressAt: ago(1),
        outputData: { payload: {} },
        ...overrides,
      });
    }

    // A completed CR whose closer recorded a merge, or an open PR.
    async function closed(merged: boolean, mergeSha: string | null = null): Promise<string> {
      const id = await h.write.changeRequest({
        status: 'completed',
        createdAt: ago(60),
        startedAt: ago(59),
        completedAt: ago(2),
        prUrl: 'https://github.com/o/r/pull/9',
      });
      await h.write.record(id, {
        activityType: 'cr_closer',
        stepKey: 'default-cr-11--cr_closer/cycle-1',
        status: 'success',
        startedAt: ago(3),
        completedAt: ago(2),
        outputData: { merged, prUrl: 'https://github.com/o/r/pull/9', summary: 'x', mergeSha },
      });
      return id;
    }

    async function stateOf(crId: string) {
      return (await view.states([crId])).get(crId);
    }

    async function rowOf(crId: string) {
      const rows = await view.inFlight({
        repositoryIds: [h.repositoryId],
        doneSince: ago(24 * 60),
      });
      return rows.find((row) => row.id === crId);
    }

    it('stamps an opt-in position with the exact durable generation and sequence it decided', async () => {
      const id = await h.write.changeRequest({ status: 'draft', createdAt: ago(10) });
      const [facts] = await h.facts.byIds([id]);
      const versioned = (await view.states([id], { versioned: true })).get(id);
      if (facts?.projection === undefined) throw new Error('missing durable projection');
      expect(versioned?.positionVersion).toEqual({
        generation: facts.projection.generation,
        seq: facts.projection.seq,
      });
      const normal = (await view.states([id])).get(id);
      expect(normal?.state).toBe(versioned?.state);
      expect(normal).not.toHaveProperty('positionVersion');
    });

    it('reads the design and the overlap facts by id only when asked for', async () => {
      const id = await h.write.changeRequest({ status: 'draft', createdAt: ago(10) });
      const [plain] = await h.facts.byIds([id]);
      expect(plain).not.toHaveProperty('design');
      expect(plain).not.toHaveProperty('overlapIdentity');
      const [designed] = await h.facts.byIds([id], 'design');
      expect(designed).toHaveProperty('design');
      expect(designed).not.toHaveProperty('overlapIdentity');
      const [whole] = await h.facts.byIds([id], 'overlap');
      expect(whole).toHaveProperty('overlapSources');
      expect(whole).toHaveProperty('overlapIdentity');
      expect(whole).toMatchObject({ ...plain, design: designed?.design });
    });

    it('a draft is queued, at Queued', async () => {
      const id = await h.write.changeRequest({ status: 'draft', createdAt: ago(10) });
      expect(await stateOf(id)).toMatchObject({ state: 'queued', attention: null });
      expect(await rowOf(id)).toMatchObject({ station: 'queued', state: 'queued' });
    });

    it('a step making progress is moving, at its station, since it started', async () => {
      const id = await started();
      await architect(id);
      const row = await rowOf(id);
      expect(row).toMatchObject({
        station: 'design',
        step: { activityType: 'solution_architect', label: 'Solution architect' },
        state: 'moving',
      });
      expect(Date.parse(row?.since ?? '')).toBeCloseTo(ago(30).getTime(), -4);
    });

    it('a running agent step with no progress is stuck: quiet', async () => {
      const id = await started();
      await architect(id, { lastProgressAt: ago(20) });
      expect(await stateOf(id)).toMatchObject({ state: 'stuck', attention: { kind: 'quiet' } });
    });

    it('a pending ticket is yours', async () => {
      const id = await started('blocked');
      await architect(id, { status: 'waiting', lastProgressAt: null });
      await h.write.ticket(id, { kind: 'human', activityType: 'cr_reviewer', createdAt: ago(5) });
      await h.write.event(id, {
        type: 'cr.blocked',
        occurredAt: ago(5),
        data: { stepIndex: 8, activityType: null, blockKind: 'human', reason: null },
      });
      expect(await stateOf(id)).toMatchObject({
        state: 'yours',
        attention: { kind: 'ticket_review' },
      });
    });

    // 05-asking-the-person: the facts reader knows an ask (`ticketKindOf`), so the rule makes it
    // `ticket_ask` — never a person's task with Mark done.
    it('a run’s ask of the person is yours: ticket_ask', async () => {
      const id = await started('blocked');
      await architect(id, { status: 'asked', lastProgressAt: null });
      await h.write.ticket(id, {
        kind: 'ask',
        activityType: 'solution_architect',
        createdAt: ago(5),
      });
      expect(await stateOf(id)).toMatchObject({
        state: 'yours',
        attention: { kind: 'ticket_ask' },
      });
    });

    it('a gate that ran out of cycles is stuck: gate_parked', async () => {
      const id = await started('blocked');
      await h.write.record(id, {
        activityType: 'design_review_l2',
        stepKey: 'default-cr-3--design_review_l2/cycle-5',
        cycle: 5,
        status: 'success',
        startedAt: ago(20),
        completedAt: ago(15),
      });
      const gate = { phaseId: null, producer: 'solution_architect' };
      await h.write.event(id, {
        type: 'cr.gate.max_cycles',
        occurredAt: ago(14),
        data: {
          producer: 'solution_architect',
          validators: [],
          accumulated: [],
          passed: false,
          mustFixOutstanding: false,
        },
      });
      await h.write.event(id, {
        type: 'cr.blocked',
        occurredAt: ago(13),
        data: {
          stepIndex: 3,
          activityType: null,
          blockKind: 'error',
          reason: 'gate cycle: 5 cycles exhausted',
          gate,
        },
      });
      expect(await stateOf(id)).toMatchObject({
        state: 'stuck',
        attention: { kind: 'gate_parked', gateLabel: 'Design review' },
      });
      expect(await rowOf(id)).toMatchObject({
        station: 'design_review',
        step: { label: 'Design review', cycle: { number: 5, of: 5 } },
      });
    });

    it('a spent session is stuck: session_capped', async () => {
      const id = await started('blocked');
      await architect(id, { status: 'blocked', completedAt: ago(4) });
      await h.write.event(id, {
        type: 'cr.blocked',
        occurredAt: ago(4),
        data: {
          stepIndex: 2,
          activityType: 'solution_architect',
          blockKind: 'error',
          reason: 'session capped (budget)',
        },
      });
      expect(await stateOf(id)).toMatchObject({
        state: 'stuck',
        attention: { kind: 'session_capped' },
      });
    });

    it('a failed step is stuck: step_failed, with the park’s reason', async () => {
      const id = await started('blocked');
      await architect(id, { status: 'failed', completedAt: ago(4), errorMessage: 'crash' });
      await h.write.event(id, {
        type: 'cr.blocked',
        occurredAt: ago(4),
        data: {
          stepIndex: 2,
          activityType: 'solution_architect',
          blockKind: 'error',
          reason: 'crash',
        },
      });
      expect(await stateOf(id)).toMatchObject({
        state: 'stuck',
        attention: { kind: 'step_failed', reason: 'crash' },
      });
    });

    it('a pause is paused, and stuck once overdue', async () => {
      const recent = await h.write.changeRequest({
        status: 'paused',
        createdAt: ago(60),
        startedAt: ago(59),
        pausedAt: ago(5),
      });
      const old = await h.write.changeRequest({
        status: 'paused',
        createdAt: ago(6000),
        startedAt: ago(5999),
        pausedAt: ago(4 * 24 * 60),
      });
      expect(await stateOf(recent)).toMatchObject({ state: 'paused' });
      expect(await stateOf(old)).toMatchObject({
        state: 'stuck',
        attention: { kind: 'paused_long' },
      });
    });

    it('running work is held in an outage', async () => {
      const id = await started();
      await architect(id);
      failing = 'temporal.worker_queue';
      expect(await stateOf(id)).toMatchObject({ state: 'held', attention: null });
    });

    it('a step no worker picked up is stuck; a workflow that cannot replay is stuck', async () => {
      const waiting = await started('planning');
      health.set(waiting, {
        stuck: false,
        attempt: 1,
        reason: null,
        runId: null,
        pending: {
          state: 'scheduled',
          scheduledAt: ago(5).toISOString(),
          attempt: 1,
          lastHeartbeatAt: null,
        },
      });
      expect(await stateOf(waiting)).toMatchObject({
        state: 'stuck',
        attention: { kind: 'not_picked_up' },
      });

      const wedged = await started();
      await architect(wedged);
      health.set(wedged, {
        stuck: true,
        attempt: 5,
        reason: 'nondeterminism',
        pending: null,
        runId: null,
      });
      expect(await stateOf(wedged)).toMatchObject({
        state: 'stuck',
        attention: { kind: 'cannot_replay' },
      });
    });

    it('tells merged from completed with its PR open, as the closer recorded it', async () => {
      const merged = await closed(true);
      const open = await closed(false);
      expect(await rowOf(merged)).toMatchObject({
        state: 'done',
        station: 'done',
        done: { merged: true, prUrl: 'https://github.com/o/r/pull/9' },
      });
      expect(await rowOf(open)).toMatchObject({ state: 'done', done: { merged: false } });
    });

    it('carries the merge commit the closer recorded, and names it by its sha', async () => {
      const merge = sha();
      const merged = await closed(true, merge);
      const open = await closed(false);
      expect((await rowOf(merged))?.done).toMatchObject({ merged: true, mergeSha: merge });
      expect((await rowOf(open))?.done).toMatchObject({ merged: false, mergeSha: null });

      const other = sha();
      expect(await h.facts.mergedBy(h.repositoryId, [merge, other])).toEqual(
        new Map([[merge, merged]]),
      );
      expect(await h.facts.mergedBy(randomUUID(), [merge])).toEqual(new Map());
      expect(await h.facts.mergedBy(h.repositoryId, [])).toEqual(new Map());
    });

    // Phase 5 of _plans/functional-areas/functional-area-hierarchy.md: a completed CR is
    // started work until its merge is seen; only a reader that asks keeps it.
    it('keeps a completed CR its closer integrated and nobody merged, when asked, until it is seen', async () => {
      const pull = `https://github.com/o/r/pull/${String(Date.now() % 1_000_000_000)}`;
      const completed = async (output: Record<string, unknown>): Promise<string> => {
        const id = await h.write.changeRequest({
          status: 'completed',
          createdAt: ago(600),
          startedAt: ago(599),
          completedAt: ago(500),
          prUrl: pull,
        });
        await h.write.record(id, {
          activityType: 'cr_closer',
          stepKey: 'default-cr-11--cr_closer/cycle-1',
          status: 'success',
          startedAt: ago(501),
          completedAt: ago(500),
          outputData: { summary: 'x', prUrl: pull, mergeSha: null, ...output },
        });
        return id;
      };
      const open = await completed({ merged: false, integrated: true });
      const merged = await completed({ merged: true, integrated: true, mergeSha: sha() });
      const declined = await completed({ merged: false, integrated: false });
      const seen = await completed({ merged: false, integrated: true });
      const idsOf = async (unmerged?: { seen: string[] }) =>
        (
          await view.inFlight({
            repositoryIds: [h.repositoryId],
            doneSince: ago(60),
            ...(unmerged !== undefined && { unmerged }),
          })
        ).map((row) => row.id);

      const asked = await idsOf({ seen: [seen] });
      expect(asked).toContain(open);
      expect(asked).not.toContain(merged);
      expect(asked).not.toContain(declined);
      expect(asked).not.toContain(seen);
      // Kept as done, with its PR open.
      const row = (
        await view.inFlight({
          repositoryIds: [h.repositoryId],
          doneSince: ago(60),
          unmerged: { seen: [] },
        })
      ).find((r) => r.id === open);
      expect(row).toMatchObject({ state: 'done', done: { merged: false, prUrl: pull } });
      // The Dashboard never asks: completed long ago, it is not in the view.
      expect(await idsOf()).not.toContain(open);
    });

    it('names a merge made on the host by the pull request its subject names', async () => {
      const number = 100_000 + (Date.now() % 1_000_000);
      const id = await h.write.changeRequest({
        status: 'completed',
        createdAt: ago(60),
        prUrl: `https://github.com/o/r/pull/${String(number)}`,
      });
      const squash = sha();
      const other = sha();
      expect(
        await h.facts.mergedOnHost(h.repositoryId, [
          { sha: squash, pullRequest: number, branches: [] },
          { sha: other, pullRequest: number + 1, branches: [] },
        ]),
      ).toEqual(new Map([[squash, id]]));
      expect(await h.facts.mergedOnHost(h.repositoryId, [])).toEqual(new Map());
      expect(
        await h.facts.mergedOnHost(randomUUID(), [
          { sha: squash, pullRequest: number, branches: [] },
        ]),
      ).toEqual(new Map());
    });

    it('carries what a CR was written against: its brief’s commit, its base, its times', async () => {
      const brief = sha();
      const base = sha();
      const createdAt = ago(60);
      const startedAt = ago(59);
      const id = await h.write.changeRequest({
        status: 'design',
        createdAt,
        startedAt,
        briefSha: brief,
        baseSha: base,
      });
      expect((await rowOf(id))?.basis).toEqual({
        briefSha: brief,
        baseSha: base,
        createdAt: createdAt.toISOString(),
        startedAt: startedAt.toISOString(),
      });

      // A draft with neither is judged from when it was created (7c).
      const draftAt = ago(5);
      const draft = await h.write.changeRequest({ status: 'draft', createdAt: draftAt });
      expect((await rowOf(draft))?.basis).toEqual({
        briefSha: null,
        baseSha: null,
        createdAt: draftAt.toISOString(),
        startedAt: null,
      });
    });

    it('reads the base of a CR started before it was recorded from its start commit, once', async () => {
      const start = sha();
      const base = sha();
      parents.set(start, base);
      const id = await started();
      await h.write.record(id, {
        activityType: 'request_intake',
        stepKey: 'request_intake',
        status: 'success',
        startedAt: ago(60),
        completedAt: ago(60),
        deliveredSha: start,
      });
      expect((await rowOf(id))?.basis.baseSha).toBe(base);
      expect(recorded.get(id)).toBe(base);

      // A draft has no branch, and a CR with no start commit has nothing to read.
      const draft = await h.write.changeRequest({ status: 'draft', createdAt: ago(5) });
      expect((await rowOf(draft))?.basis.baseSha).toBeNull();
      expect((await rowOf(await started()))?.basis.baseSha).toBeNull();
      expect([...recorded.keys()]).toEqual([id]);
    });

    it('sums finished sessions, null when one is unpriced; a running one waits', async () => {
      const priced = await started();
      const record = await architect(priced, { status: 'success', completedAt: ago(10) });
      await h.write.session(record, { costUsd: 0.5, ended: true });
      await h.write.session(record, { costUsd: 0.25, ended: true });
      await h.write.session(record, { costUsd: null, ended: false });
      expect((await rowOf(priced))?.costUsd).toBeCloseTo(0.75, 10);

      const unpriced = await started();
      const other = await architect(unpriced, { status: 'success', completedAt: ago(10) });
      await h.write.session(other, { costUsd: 0.5, ended: true });
      await h.write.session(other, { costUsd: null, ended: true });
      expect((await rowOf(unpriced))?.costUsd).toBeNull();

      expect((await rowOf(await started()))?.costUsd).toBe(0);
    });

    it('counts phases not superseded, and the files their commits changed', async () => {
      const id = await started('implementation');
      await h.write.phase(id, {
        number: 1,
        superseded: true,
        files: [{ path: 'old.ts', pipeline: false }],
      });
      const phase = await h.write.phase(id, {
        number: 1,
        files: [
          { path: 'src/pay.ts', pipeline: false },
          { path: '_rogo/change-requests/cr-1/plan.yaml', pipeline: true },
        ],
      });
      await h.write.phase(id, { number: 2 });
      await h.write.record(id, {
        activityType: 'developer',
        stepKey: 'phase-1--default-phase-1--developer/cycle-1',
        phaseId: phase,
        status: 'in_progress',
        startedAt: ago(5),
        lastProgressAt: ago(1),
      });
      expect(await rowOf(id)).toMatchObject({
        station: 'build',
        step: { activityType: 'developer', phase: { number: 1, of: 2 } },
        areas: { declared: [], changed: [], unclaimed: 1 },
      });
    });

    it('reads the areas a CR declared, the unmapped one left out', async () => {
      const id = await h.write.changeRequest({
        status: 'draft',
        createdAt: ago(3),
        areas: ['billing', 'unmapped', 'payments'],
      });
      expect((await view.changedAreas([id])).get(id)).toEqual({
        repositoryId: h.repositoryId,
        areas: { declared: ['billing', 'payments'], changed: [], unclaimed: 0 },
      });
    });

    // _plans/mvp-rework/10-cr-orchestration.md, "Data model": the stop point the start gave it,
    // when its run reached it and its release, alike on both adapters; none without a stop.
    it('carries the stop point: the stop, when it was reached, its release', async () => {
      const at = ago(5);
      const waiting = await h.write.changeRequest({
        status: 'paused',
        createdAt: ago(60),
        startedAt: ago(59),
        stopAfter: 'detailed_design',
        stoppedAt: at,
      });
      const releasedAt = ago(2);
      const released = await h.write.changeRequest({
        status: 'design',
        createdAt: ago(60),
        startedAt: ago(59),
        stopAfter: 'detailed_design',
        releasedBy: 'system:dispatcher',
        releasedAt,
      });
      const none = await started();
      expect((await rowOf(waiting))?.stop).toEqual({
        after: 'detailed_design',
        stoppedAt: at.toISOString(),
        releasedAt: null,
        source: { kind: 'unknown' },
        explanation: expect.objectContaining({
          source: { kind: 'unknown' },
          automation: 'unknown',
        }),
      });
      expect((await rowOf(released))?.stop).toEqual({
        after: 'detailed_design',
        stoppedAt: null,
        releasedAt: releasedAt.toISOString(),
        source: { kind: 'unknown' },
        explanation: expect.objectContaining({ source: { kind: 'unknown' }, release: 'released' }),
      });
      expect((await rowOf(none))?.stop).toBeUndefined();
    });

    // _plans/mvp-rework/10-cr-orchestration.md, "Designed areas": where the latest succeeded
    // detailed design lands (its hoisted `areas`), alike on both adapters — a failed later run
    // does not count, an earlier success is replaced. None before a detailed design exists.
    it('reads where the latest succeeded detailed design lands', async () => {
      const id = await h.write.changeRequest({
        status: 'design',
        createdAt: ago(60),
        startedAt: ago(59),
        areas: ['billing'],
      });
      expect((await view.changedAreas([id])).get(id)?.areas.designed).toBeUndefined();
      await architect(id, {
        status: 'success',
        completedAt: ago(40),
        outputData: {
          payload: { mapProposal: [{ kind: 'add', functionalArea: 'wallet', reason: 'x' }] },
          renderedDocuments: { 'design.md': 'x'.repeat(2000) },
        },
      });
      const detailed = (status: ContractRecord['status'], areas: string[], minutes: number) =>
        h.write.record(id, {
          activityType: 'detailed_design',
          stepKey: 'default-cr-4--detailed_design/cycle-1',
          status,
          startedAt: ago(minutes),
          completedAt: ago(minutes - 1),
          outputData: { areas, files: [], renderedDocuments: { 'detailed-design.md': 'x' } },
        });
      await detailed('success', ['ledger'], 30);
      const accepted = await detailed('success', ['payments', 'wallet'], 20);
      await detailed('failed', ['catalog'], 10);
      if (h.write.designDelivery === undefined)
        throw new Error('Missing explicit design fixture writer');
      await h.write.designDelivery(id, 'detailed_design', accepted);
      expect((await view.changedAreas([id])).get(id)).toEqual({
        repositoryId: h.repositoryId,
        areas: {
          declared: ['billing'],
          changed: [],
          unclaimed: 0,
          designed: ['payments', 'wallet'],
          // Its design lists no file: the files are not all known (6.2).
          files: { paths: [], incomplete: ['no_file_list'] },
        },
      });
      expect((await rowOf(id))?.areas.designed).toEqual(['payments', 'wallet']);
    });

    // _plans/dispatcher-keeps-work-moving.md, 6.2: the files its work touches, alike on both
    // adapters — every file its accepted detailed design names (a removed one too) and its
    // non-path artifacts by kind, every code path its committed phases changed (a rename by both
    // paths), and why that is not all of it. None before a detailed design exists.
    it('reads the files its work touches: its design’s, and what its committed phases changed', async () => {
      const id = await h.write.changeRequest({
        status: 'implementation',
        createdAt: ago(60),
        startedAt: ago(59),
        areas: ['payments'],
      });
      expect((await rowOf(id))?.areas.files).toBeUndefined();
      const accepted = await h.write.record(id, {
        activityType: 'detailed_design',
        stepKey: 'default-cr-4--detailed_design/cycle-1',
        status: 'success',
        startedAt: ago(30),
        completedAt: ago(29),
        outputData: {
          areas: ['payments'],
          files: [
            { path: 'src/pay.ts', status: 'existing', areas: ['payments'] },
            { path: 'src/legacy.ts', status: 'removed', areas: ['payments'] },
          ],
          payload: { otherArtifacts: [{ kind: 'migration', name: 'add_wallet' }] },
          renderedDocuments: { 'detailed-design.md': 'x' },
        },
      });
      if (h.write.designDelivery === undefined)
        throw new Error('Missing explicit design fixture writer');
      await h.write.designDelivery(id, 'detailed_design', accepted);
      await h.write.phase(id, {
        number: 1,
        committed: true,
        files: [
          { path: 'src/beyond.ts', pipeline: false, op: 'A' },
          { path: 'src/new-name.ts', pipeline: false, op: 'R', from: 'src/old-name.ts' },
          { path: '_rogo/change-requests/cr-1/plan.yaml', pipeline: true },
        ],
      });
      // Planned, not committed: nothing to read yet.
      await h.write.phase(id, { number: 2 });
      expect((await rowOf(id))?.areas.files).toEqual({
        paths: [
          '<artifact:migration>',
          'src/beyond.ts',
          'src/legacy.ts',
          'src/new-name.ts',
          'src/old-name.ts',
          'src/pay.ts',
        ],
        incomplete: [],
      });
      expect((await view.changedAreas([id])).get(id)?.areas.files?.incomplete).toEqual([]);

      // A committed phase whose changes were never captured: the set is no longer all of it.
      await h.write.phase(id, { number: 3, committed: true });
      expect((await rowOf(id))?.areas.files?.incomplete).toEqual(['changes_unrecorded']);
    });

    it('leaves a failed or cancelled CR out of flight, and says so of its state', async () => {
      const failed = await h.write.changeRequest({
        status: 'failed',
        createdAt: ago(9),
        startedAt: ago(8),
      });
      const cancelled = await h.write.changeRequest({ status: 'cancelled', createdAt: ago(9) });
      const rows = await view.inFlight({ repositoryIds: [h.repositoryId], doneSince: ago(60) });
      expect(rows.map((row) => row.id)).not.toContain(failed);
      expect(rows.map((row) => row.id)).not.toContain(cancelled);
      expect(await stateOf(failed)).toEqual({ state: null, attention: null, since: null });
      expect(await stateOf(cancelled)).toEqual({ state: null, attention: null, since: null });
    });

    it('keeps done work to its period, and another repository’s work out', async () => {
      const old = await h.write.changeRequest({
        status: 'completed',
        createdAt: ago(3000),
        startedAt: ago(2999),
        completedAt: ago(2000),
      });
      const rows = await view.inFlight({ repositoryIds: [h.repositoryId], doneSince: ago(60) });
      expect(rows.map((row) => row.id)).not.toContain(old);
      expect(await view.inFlight({ repositoryIds: [randomUUID()], doneSince: ago(60) })).toEqual(
        [],
      );
    });
    it('pages every terminal outcome newest first, fifty at a time, without customer crossover', async () => {
      const ids: string[] = [];
      const outcomes = ['failed', 'cancelled', 'completed'] as const;
      for (let index = 0; index < 52; index++)
        ids.push(
          await h.write.changeRequest({
            status: outcomes[index % outcomes.length] ?? 'completed',
            createdAt: ago(60),
            completedAt: new Date(Date.now() - index * 1000),
          }),
        );
      const first = await view.history({ repositoryIds: [h.repositoryId] });
      expect(first.items.map((item) => item.id)).toEqual(ids.slice(0, 50));
      expect(first.nextCursor).toBe(ids[49]);
      expect(first.items[0]).toMatchObject({ outcome: 'failed', state: null });
      expect(first.items[1]).toMatchObject({ outcome: 'cancelled', state: null });
      expect(first.items[2]).toMatchObject({ outcome: 'completed_unmerged', state: 'done' });
      const second = await view.history({
        repositoryIds: [h.repositoryId],
        cursor: first.nextCursor ?? '',
      });
      expect(second.items.slice(0, 2).map((item) => item.id)).toEqual(ids.slice(50));
      expect(await view.history({ repositoryIds: [randomUUID()] })).toEqual({
        items: [],
        nextCursor: null,
      });
    });
    it('counts an old completion as shipped at a later host merge inside the window', async () => {
      const prUrl = 'https://github.com/contract/repo/pull/7864';
      const id = await h.write.changeRequest({
        status: 'completed',
        createdAt: ago(90 * 24 * 60),
        completedAt: ago(45 * 24 * 60),
        prUrl,
      });
      const merge = { sha: sha(), pullRequest: 7864, branches: [], at: ago(1).toISOString() };
      expect((await h.facts.mergedOnHost(h.repositoryId, [merge])).get(merge.sha)).toBe(id);
      const rows = await view.inFlight({
        repositoryIds: [h.repositoryId],
        doneSince: ago(7 * 24 * 60),
      });
      expect(rows.find((row) => row.id === id)).toMatchObject({
        outcome: 'merged',
        done: { merged: true, mergeSha: merge.sha, mergedAt: merge.at },
      });
    });
  });
}
