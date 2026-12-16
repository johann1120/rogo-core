// The IPriorOutputReader port CONTRACT — `latestOutput` over activity records — written as the
// review-panels baseline (_plans/review-panels.md, step 1.0.1): taken before any of the plan's
// changes, on records with no `panel` key, so Phase 3.6 (readers that take "the" record of a
// type skip a panel's member records, NULL-safe) can tell the diff it meant from one it did not.
// The semantic cases every adapter must satisfy, run against an in-memory twin (`pnpm check`,
// PriorOutputReader.fake.spec.ts) and against the Prisma adapter on the e2e database
// (`check:all`, test/e2e/change-requests/prior-output-reader.contract.e2e.spec.ts) — the one that says what
// Postgres actually returns.
//
// The executor's `producerFromRecord` reads records of a type the same way (status `success`,
// `completedAt` desc), but it is private to the executor and reachable through no port: it is
// pinned through the executor in test/unit/change-requests/review-panels-baseline.spec.ts (e), and its query on
// Postgres by test/e2e/change-requests/latest-producer-record.e2e.spec.ts.
//
// Phase 3.6 added the panel cases at the end: a panel member's record (`inputData.panel.role ===
// 'member'`) is never "the" output of its type — its consolidator's is — and the filter is
// NULL-safe, so a record with no `panel` key (or no input at all) is still read.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  activityStepId,
  stepKey as stepKeyOf,
} from '../../src/change-requests/core/deliverables/layout.js';
import {
  memberStepSuffix,
  type PanelInputData,
} from '../../src/change-requests/core/domain/activity-panel.js';
import type { IPriorOutputReader } from '../../src/change-requests/core/ports/PriorOutputReader.port.js';

export interface SeedActivityRecord {
  changeRequestId: string;
  // A seeded activity type: the Prisma twin's rows reference the activities table.
  activityType: string;
  status: string;
  phaseId?: string | null;
  inputData?: Record<string, unknown> | null;
  // Anything JSON: a non-object output is a case of its own.
  outputData?: unknown;
  completedAt?: Date | null;
  createdAt?: Date;
  // The run it is placed in (`run_id`); absent or null is a record outside runs (legacy, intake).
  runId?: string | null;
}

export interface PriorOutputReaderContractHarness {
  port: IPriorOutputReader;
  // A change request of its own, for the records below to hang off.
  newChangeRequest(): Promise<string>;
  // A phase of that change request.
  newPhase(changeRequestId: string, phaseNumber: number): Promise<string>;
  seedRecord(record: SeedActivityRecord): Promise<string>;
  // Run history (_plans/activity-data-model.md 5.1): a run of the change request, made its
  // current run (`change_requests.current_run_id`) — the previous one, if any, ended.
  startRun(changeRequestId: string): Promise<string>;
  reset(): Promise<void>;
  teardown?(): Promise<void>;
}

const PRODUCER = 'solution_architect';
const OTHER = 'design_triage';
// A panel-capable type, for the panel cases.
const REVIEW = 'design_review_l2';

// `minutes` after a fixed moment, so every ordering below is stated, never raced.
function at(minutes: number): Date {
  return new Date(Date.parse('2026-10-02T10:00:00.000Z') + minutes * 60_000);
}

// A record as the executor leaves it: its step key and what ran, no `panel` key.
function inputOf(stepKey: string): Record<string, unknown> {
  return {
    activityType: PRODUCER,
    stepKey,
    parameters: {},
    execution: {
      agentId: '00000000-0000-4000-8000-000000000046',
      mode: 'headless',
      harness: 'claude_code',
      model: 'claude-sonnet-5-5',
      effort: 'high',
      family: 'anthropic',
      link: 0,
    },
  };
}

// A review run's record as the executor leaves it: a single reviewer's (`panel` absent), a panel
// member's (its own step id, `~m<k>`) or the consolidator's (the step's own step id).
function reviewInput(panel: PanelInputData | null): Record<string, unknown> {
  const stepId = activityStepId('default-cr-3', REVIEW);
  const memberSuffix = panel?.role === 'member' ? memberStepSuffix(panel.key) : '';
  const input = { ...inputOf(stepKeyOf(`${stepId}${memberSuffix}`, 1)), activityType: REVIEW };
  return panel === null ? input : { ...input, panel };
}

const consolidator = (keys: string[]): PanelInputData => ({
  role: 'consolidator',
  keys,
  memberRecordIds: [],
  assignmentId: 'assignment-1',
  level: 2,
});

export function describePortContract(
  name: string,
  factory: () => Promise<PriorOutputReaderContractHarness>,
): void {
  describe(`IPriorOutputReader contract — ${name}`, () => {
    let h: PriorOutputReaderContractHarness;
    let cr: string;

    beforeAll(async () => {
      h = await factory();
    });

    afterEach(async () => {
      await h.reset();
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    async function success(
      output: unknown,
      over: Partial<SeedActivityRecord> = {},
    ): Promise<string> {
      return h.seedRecord({
        changeRequestId: cr,
        activityType: PRODUCER,
        status: 'success',
        inputData: inputOf('default-cr-2--solution_architect/cycle-1'),
        outputData: output,
        completedAt: at(10),
        createdAt: at(0),
        ...over,
      });
    }

    it('no record of the type: null', async () => {
      cr = await h.newChangeRequest();
      await expect(h.port.latestOutput(cr, PRODUCER)).resolves.toBeNull();
    });

    it('one successful record: its outputData, whole', async () => {
      cr = await h.newChangeRequest();
      await success({ shape: 'structured', payload: { summary: 'one' }, documents: [] });
      await expect(h.port.latestOutput(cr, PRODUCER)).resolves.toEqual({
        shape: 'structured',
        payload: { summary: 'one' },
        documents: [],
      });
    });

    it('the latest completedAt wins, whatever order the records were created in', async () => {
      cr = await h.newChangeRequest();
      await success(
        { v: 'completed last, created first' },
        { createdAt: at(0), completedAt: at(30) },
      );
      await success(
        { v: 'completed first, created last' },
        { createdAt: at(20), completedAt: at(25) },
      );
      await expect(h.port.latestOutput(cr, PRODUCER)).resolves.toEqual({
        v: 'completed last, created first',
      });
    });

    it('every gate cycle is a record: the latest completed wins, the step key is not read', async () => {
      cr = await h.newChangeRequest();
      await success(
        { v: 'cycle 2' },
        {
          inputData: inputOf('default-cr-3--solution_architect/cycle-2'),
          createdAt: at(20),
          completedAt: at(25),
        },
      );
      await success(
        { v: 'cycle 1, completed later' },
        {
          inputData: inputOf('default-cr-2--solution_architect/cycle-1'),
          createdAt: at(0),
          completedAt: at(40),
        },
      );
      await expect(h.port.latestOutput(cr, PRODUCER)).resolves.toEqual({
        v: 'cycle 1, completed later',
      });
    });

    it('a failed, blocked, waiting or in-progress record is never read, however late', async () => {
      cr = await h.newChangeRequest();
      await success({ v: 'the one that stood' }, { completedAt: at(10) });
      for (const [i, status] of ['failed', 'blocked', 'waiting', 'in_progress'].entries()) {
        await success({ v: status }, { status, createdAt: at(20 + i), completedAt: at(50 + i) });
      }
      await expect(h.port.latestOutput(cr, PRODUCER)).resolves.toEqual({
        v: 'the one that stood',
      });
    });

    it('only failed records: null', async () => {
      cr = await h.newChangeRequest();
      await success({ v: 'failed' }, { status: 'failed' });
      await expect(h.port.latestOutput(cr, PRODUCER)).resolves.toBeNull();
    });

    it('another activity type, or another change request, is not read', async () => {
      cr = await h.newChangeRequest();
      const other = await h.newChangeRequest();
      await success({ v: 'mine' }, { completedAt: at(10) });
      await success({ v: 'another type' }, { activityType: OTHER, completedAt: at(30) });
      await success({ v: 'another CR' }, { changeRequestId: other, completedAt: at(40) });
      await expect(h.port.latestOutput(cr, PRODUCER)).resolves.toEqual({ v: 'mine' });
      await expect(h.port.latestOutput(cr, OTHER)).resolves.toEqual({ v: 'another type' });
      await expect(h.port.latestOutput(other, PRODUCER)).resolves.toEqual({ v: 'another CR' });
    });

    it('a completedAt tie goes to the later createdAt', async () => {
      cr = await h.newChangeRequest();
      await success({ v: 'created later' }, { createdAt: at(5), completedAt: at(30) });
      await success({ v: 'created earlier' }, { createdAt: at(1), completedAt: at(30) });
      await expect(h.port.latestOutput(cr, PRODUCER)).resolves.toEqual({ v: 'created later' });
    });

    it('a success with no completedAt sorts first — it beats every completed one', async () => {
      cr = await h.newChangeRequest();
      await success({ v: 'completed' }, { createdAt: at(10), completedAt: at(30) });
      await success({ v: 'never stamped' }, { createdAt: at(0), completedAt: null });
      await expect(h.port.latestOutput(cr, PRODUCER)).resolves.toEqual({ v: 'never stamped' });
    });

    it('the latest success with no outputData: null, never the record before it', async () => {
      cr = await h.newChangeRequest();
      await success({ v: 'earlier' }, { completedAt: at(10) });
      await success(null, { completedAt: at(20) });
      await expect(h.port.latestOutput(cr, PRODUCER)).resolves.toBeNull();
    });

    it('an outputData that is no object — a list, a string: null', async () => {
      cr = await h.newChangeRequest();
      await success([{ v: 'a list' }], { completedAt: at(10) });
      await expect(h.port.latestOutput(cr, PRODUCER)).resolves.toBeNull();
      await success('a string', { completedAt: at(20) });
      await expect(h.port.latestOutput(cr, PRODUCER)).resolves.toBeNull();
    });

    it("a phase's record is read like any other: the phase is no filter", async () => {
      cr = await h.newChangeRequest();
      const phase = await h.newPhase(cr, 1);
      await success({ v: 'outside any phase' }, { completedAt: at(10) });
      await success({ v: 'in phase 1' }, { phaseId: phase, completedAt: at(20) });
      await expect(h.port.latestOutput(cr, PRODUCER)).resolves.toEqual({ v: 'in phase 1' });
    });

    // ── Per phase (design-review-convergence 7.6) ───────────────────────────────────────────

    it('per phase: each phase its latest success, in phase-number order, no CR-level record', async () => {
      cr = await h.newChangeRequest();
      const second = await h.newPhase(cr, 2);
      const first = await h.newPhase(cr, 1);
      await success({ v: 'outside any phase' }, { completedAt: at(50) });
      await success({ v: 'phase 1, cycle 1' }, { phaseId: first, completedAt: at(10) });
      // Each phase's output names the record it is of (5.5): the exact id an aggregate compares.
      const firstLatest = await success(
        { v: 'phase 1, cycle 2' },
        { phaseId: first, completedAt: at(20) },
      );
      const secondLatest = await success(
        { v: 'phase 2' },
        { phaseId: second, completedAt: at(30) },
      );
      await success(
        { v: 'phase 2, failed later' },
        {
          phaseId: second,
          status: 'failed',
          completedAt: at(40),
        },
      );
      await expect(h.port.latestOutputsPerPhase(cr, PRODUCER)).resolves.toEqual([
        {
          phaseId: first,
          phaseNumber: 1,
          recordId: firstLatest,
          output: { v: 'phase 1, cycle 2' },
        },
        { phaseId: second, phaseNumber: 2, recordId: secondLatest, output: { v: 'phase 2' } },
      ]);
    });

    it('per phase: no phase record of the type is an empty list', async () => {
      cr = await h.newChangeRequest();
      await success({ v: 'outside any phase' });
      await expect(h.port.latestOutputsPerPhase(cr, PRODUCER)).resolves.toEqual([]);
      await expect(h.port.latestOutputsPerPhase(cr, OTHER)).resolves.toEqual([]);
    });

    // ── CR level (final-review-sends-fixes-to-developer 2.4) ─────────────────────────────────

    it('CR level: the latest success outside any phase, never a later phase record', async () => {
      cr = await h.newChangeRequest();
      const phase = await h.newPhase(cr, 1);
      await success({ v: 'fix 1' }, { completedAt: at(10) });
      await success({ v: 'fix 2' }, { completedAt: at(20) });
      await success({ v: 'fix 3, failed' }, { status: 'failed', completedAt: at(25) });
      await success({ v: 'in phase 1' }, { phaseId: phase, completedAt: at(30) });
      await expect(h.port.latestCrLevelOutput(cr, PRODUCER)).resolves.toEqual({ v: 'fix 2' });
    });

    it('CR level: only phase records of the type is null', async () => {
      cr = await h.newChangeRequest();
      const phase = await h.newPhase(cr, 1);
      await success({ v: 'in phase 1' }, { phaseId: phase, completedAt: at(30) });
      await expect(h.port.latestCrLevelOutput(cr, PRODUCER)).resolves.toBeNull();
    });

    // ── Current run (activity-data-model 5.1) ──────────────────────────────────────────────

    it('two runs: the old run never answers, however late it completed', async () => {
      cr = await h.newChangeRequest();
      const first = await h.startRun(cr);
      const phaseOld = await h.newPhase(cr, 1);
      await success({ v: 'old run, late' }, { runId: first, completedAt: at(50) });
      await success(
        { v: 'old run phase 1' },
        { runId: first, phaseId: phaseOld, completedAt: at(50) },
      );
      const second = await h.startRun(cr);
      await success({ v: 'current run' }, { runId: second, completedAt: at(10) });
      await expect(h.port.latestOutput(cr, PRODUCER)).resolves.toEqual({ v: 'current run' });
      await expect(h.port.latestCrLevelOutput(cr, PRODUCER)).resolves.toEqual({
        v: 'current run',
      });
      await expect(h.port.latestOutputsPerPhase(cr, PRODUCER)).resolves.toEqual([]);
      // The current run has no output of another type yet: the old run's does not stand in.
      await success({ v: 'old triage' }, { runId: first, activityType: OTHER });
      await expect(h.port.latestOutput(cr, OTHER)).resolves.toBeNull();
    });

    it('two runs: a phase output comes from the current run only', async () => {
      cr = await h.newChangeRequest();
      const first = await h.startRun(cr);
      const phase = await h.newPhase(cr, 1);
      await success({ v: 'old run' }, { runId: first, phaseId: phase, completedAt: at(50) });
      const second = await h.startRun(cr);
      const current = await success(
        { v: 'current run' },
        { runId: second, phaseId: phase, completedAt: at(10) },
      );
      await expect(h.port.latestOutputsPerPhase(cr, PRODUCER)).resolves.toEqual([
        { phaseId: phase, phaseNumber: 1, recordId: current, output: { v: 'current run' } },
      ]);
    });

    it('same run, redone: the accepted output still answers over a newer unaccepted one', async () => {
      cr = await h.newChangeRequest();
      const run = await h.startRun(cr);
      await success({ v: 'accepted' }, { runId: run, completedAt: at(10) });
      await success({ v: 'redo, failed' }, { runId: run, status: 'failed', completedAt: at(30) });
      await success({ v: 'redo, running' }, { runId: run, status: 'in_progress' });
      await expect(h.port.latestOutput(cr, PRODUCER)).resolves.toEqual({ v: 'accepted' });
      await expect(h.port.latestCrLevelOutput(cr, PRODUCER)).resolves.toEqual({ v: 'accepted' });
    });

    it('legacy-tolerant: a record with no run still answers beside the current run', async () => {
      cr = await h.newChangeRequest();
      await success({ v: 'before run history' }, { completedAt: at(10) });
      const run = await h.startRun(cr);
      await expect(h.port.latestOutput(cr, PRODUCER)).resolves.toEqual({
        v: 'before run history',
      });
      await success({ v: 'placed' }, { runId: run, completedAt: at(20) });
      await expect(h.port.latestOutput(cr, PRODUCER)).resolves.toEqual({ v: 'placed' });
    });

    // ── Panels (review-panels 3.6) ──────────────────────────────────────────────────────────

    async function review(
      output: unknown,
      panel: Parameters<typeof reviewInput>[0],
      completedAt: number,
    ): Promise<string> {
      return success(output, {
        activityType: REVIEW,
        inputData: reviewInput(panel),
        createdAt: at(completedAt - 5),
        completedAt: at(completedAt),
      });
    }

    it("a panel member's record newer than the single reviewer's is skipped", async () => {
      cr = await h.newChangeRequest();
      await review({ v: 'single reviewer' }, null, 10);
      await review({ v: 'member m1' }, { role: 'member', key: 'm1' }, 30);
      await expect(h.port.latestOutput(cr, REVIEW)).resolves.toEqual({ v: 'single reviewer' });
    });

    it("the consolidator's record is read, never a member's — even one completed after it", async () => {
      cr = await h.newChangeRequest();
      await review({ v: 'member m1' }, { role: 'member', key: 'm1' }, 10);
      await review({ v: 'consolidated' }, consolidator(['m1', 'm2']), 20);
      await review({ v: 'member m2, late' }, { role: 'member', key: 'm2' }, 30);
      await expect(h.port.latestOutput(cr, REVIEW)).resolves.toEqual({ v: 'consolidated' });
    });

    it('only member records: null', async () => {
      cr = await h.newChangeRequest();
      await review({ v: 'member m1' }, { role: 'member', key: 'm1' }, 10);
      await review({ v: 'member m2' }, { role: 'member', key: 'm2' }, 20);
      await expect(h.port.latestOutput(cr, REVIEW)).resolves.toBeNull();
    });

    it('a record with no panel key, or no input at all, is still read beside a member', async () => {
      cr = await h.newChangeRequest();
      await review({ v: 'member m1' }, { role: 'member', key: 'm1' }, 5);
      await review({ v: 'no panel key' }, null, 10);
      await expect(h.port.latestOutput(cr, REVIEW)).resolves.toEqual({ v: 'no panel key' });
      await success(
        { v: 'no input' },
        { activityType: REVIEW, inputData: null, createdAt: at(15), completedAt: at(20) },
      );
      await expect(h.port.latestOutput(cr, REVIEW)).resolves.toEqual({ v: 'no input' });
      await success(
        { v: 'panel null' },
        {
          activityType: REVIEW,
          inputData: { panel: null },
          createdAt: at(25),
          completedAt: at(30),
        },
      );
      await expect(h.port.latestOutput(cr, REVIEW)).resolves.toEqual({ v: 'panel null' });
    });

    // A design panel (mvp-rework 09): the design a later step reads is the consolidator's, never
    // a member's, whatever the type — a member's design completed after it included.
    it("a design panel's consolidator is the design, never a member's", async () => {
      cr = await h.newChangeRequest();
      const stepId = activityStepId('default-cr-2', PRODUCER);
      const seat = (panel: PanelInputData, key: string) => ({
        ...inputOf(stepKeyOf(`${stepId}${key}`, 1)),
        panel,
      });
      await success(
        { v: 'member m1' },
        { inputData: seat({ role: 'member', key: 'm1' }, '~m1'), completedAt: at(10) },
      );
      await success(
        { v: 'consolidated design' },
        { inputData: seat(consolidator(['m1', 'm2']), ''), completedAt: at(20) },
      );
      await success(
        { v: 'member m2, late' },
        { inputData: seat({ role: 'member', key: 'm2' }, '~m2'), completedAt: at(30) },
      );
      await expect(h.port.latestOutput(cr, PRODUCER)).resolves.toEqual({
        v: 'consolidated design',
      });
    });
  });
}
