// The CR store's contract (_plans/one-cr-store.md, 3.4): what `ICrStore` guarantees, run against
// the fake in `pnpm check` (`CrStore.fake.spec.ts`) and against Postgres on the e2e stack
// (`test/e2e/cr-store.e2e.spec.ts`). It keeps what the state projection's contract holds
// (`CrStateProjection.contract.ts`, phase 1.3): a repeated save is applied once, a stale one is
// refused, an old generation cannot write, and the event is appended with the write and only then.

import { randomUUID } from 'node:crypto';
import type {
  CrEvidenceRef,
  CrProgressState,
  CrStateInput,
  CrViewEvidence,
} from '@rogo/api-schemas';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { CrStoreBaseConflicts } from '../../src/change-requests/core/cr-store-facts/base-conflicts.js';
import { CrStoreRedoRequests } from '../../src/change-requests/core/cr-store-facts/redos.js';
import { CrStoreStepComments } from '../../src/change-requests/core/cr-store-facts/step-comments.js';
import { CrStoreStepIns } from '../../src/change-requests/core/cr-store-facts/step-ins.js';
import { CrChangeRefusedError } from '../../src/change-requests/core/domain/cr-store/apply.js';
import { CrProgressStaleError } from '../../src/change-requests/core/domain/cr-store/apply-progress.js';
import {
  type AttemptStart,
  AttemptStartRefusedError,
} from '../../src/change-requests/core/domain/cr-store/attempt.js';
import type { CrChange } from '../../src/change-requests/core/domain/cr-store/changes.js';
import { crStoreEventId } from '../../src/change-requests/core/domain/cr-store/event.js';
import type { CrExportEntry } from '../../src/change-requests/core/domain/cr-store/export.js';
import { progressOps } from '../../src/change-requests/core/domain/cr-store/progress-ops.js';
import type { RoundPathLevel } from '../../src/change-requests/core/domain/run-history.js';
import { CrStorePersonAsks } from '../../src/change-requests/core/human-loop/asks/cr-store-asks.js';
import { recordBranchHead } from '../../src/change-requests/core/pipeline/branch-head.js';
import {
  CrStorePhases,
  type IRedoPhaseEffectsWriter,
} from '../../src/change-requests/core/pipeline/cr-store-phases.js';
import {
  registerCrChangeNotifier,
  resetCrChangeNotifier,
} from '../../src/change-requests/core/ports/CrChangeNotifier.port.js';
import type { ICrCheckpointWrites } from '../../src/change-requests/core/ports/CrCheckpointWrites.port.js';
import {
  CrAttemptWriteConflictError,
  CrGenerationMismatchError,
  CrReceiptConflictError,
  CrStaleVersionError,
  CrStoreMissingError,
  type CrTranscriptCopy,
  type ICrStore,
} from '../../src/change-requests/core/ports/CrStore.port.js';
import { StepInTakenError } from '../../src/change-requests/core/ports/StepIns.port.js';
import {
  CrStoreRecordPlacement,
  CrStoreRunHistory,
} from '../../src/change-requests/core/run-history/cr-store-runs.js';
import { CrStoreControlInputs } from '../../src/change-requests/core/state/cr-store-control-inputs.js';
import { CrStoreEvidence } from '../../src/change-requests/core/state/cr-store-evidence.js';
import { PhaseNotFoundError } from '../../src/shared/core/domain/errors.js';
import { EVERYONE } from '../_helpers/tool-call.js';

export interface CrStoreContractHarness {
  store: ICrStore;
  // A new change request, made through its creation path (which makes its store row).
  seed(): Promise<string>;
  // The ids of the store's durable events of the change request, in order (`cr.fact.changed`, and
  // a progress write's `cr.state.changed`, Phase 8).
  events(crId: string): Promise<string[]>;
  // Its outbox, in version order (the applied changes; an export entry has no version).
  outbox(crId: string): Promise<{ version: number; opId: string }[]>;
  // Phase 9.1: a document revision's export entry, as its revision's transaction puts it.
  enqueueExport(crId: string, entry: CrExportEntry): Promise<void>;
  // Phase 9.6: the change request's repository.
  repositoryOf(crId: string): Promise<string>;
  // A caller's own transaction, for `applyIn` (the fake has none).
  inTransaction<T>(run: (tx: unknown) => Promise<T>): Promise<T>;
  // The change request's own stop columns, the index `stopSet` / `stopReached` keep (7.5, 7.6).
  stopColumns(crId: string): Promise<{
    stopAfter: string | null;
    stoppedAt: Date | null;
    releasedBy: string | null;
  }>;
  reset(): Promise<void>;
  teardown?(): Promise<void>;
  // ── Phase 6.3, 6.4 ── An attempt of the change request (an `activity_records` row); its id.
  seedAttempt(crId: string): Promise<string>;
  // The checkpoint-fenced writes beside the store.
  checkpoints: ICrCheckpointWrites;
  // The change request's row deleted, as a repository's or customer's cascade deletes it (what
  // fires its blob cleanup, `change_requests.remove_cr_blob_content`).
  deleteCr(crId: string): Promise<void>;
}

const MISSING = '00000000-0000-4000-8000-00000000c0de';

// The attempts cases' completion times, `n` minutes into the day, and the ids of what was found.
const done = (n: number) => new Date(Date.parse(AT) + n * 60_000);
const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id);
const restart = (generation: number): CrChange => ({
  kind: 'recoveryStarted',
  generation,
  reason: 'restart',
});

// An hour of the stop case's day.
const at = (n: number) => `2026-11-09T1${String(n)}:00:00.000Z`;

// A new ask of the change request, drafted, for the asks cases.
const newAsk = (crId: string, stepKey = 'design--solution_architect/cycle-1') => ({
  changeRequestId: crId,
  phaseId: null,
  activityType: 'solution_architect',
  stepKey,
  activityRecordId: '00000000-0000-4000-8000-0000000000a1',
  state: 'drafted' as const,
  sessionKey: null,
  items: [],
  judge: { status: 'judged' as const, tries: 1, verdicts: [] },
});

// A redo of the change request, for the redo and merge-conflict cases.
const redoInput = (crId: string) => ({
  changeRequestId: crId,
  stepIndex: 2,
  phaseId: null,
  stepKey: 'default-cr-2--',
  label: 'Solution design',
  instructions: null,
  updateBase: false,
  replaces: { steps: [] },
  requestedBy: 'ann',
});

// A person's control input (Phase 6.5), of `source`.
const controlInput = (id: string, source: CrEvidenceRef): CrStateInput => ({
  id,
  kind: 'pause',
  generation: 0,
  source,
  parkId: null,
  position: { stepKey: 'cr/design', cycle: 1, seq: 1 },
});

// The workflow's receipt of an accepted input.
const acceptedReceipt = (inputId: string, applied: boolean) => ({
  accepted: true,
  applied,
  inputId,
  generation: 0,
  seq: 1,
});

// A step-in request and a note for a running step's slot (7.1).
const runRequest = (stepInId: string) => ({ stepInId, by: 'ann', at: at(1) });
const runNote = (id: string) => ({ id, text: `note ${id}`, by: 'ann', at: at(2) });

// A change applied at the document's current generation and version.
async function applyAtHead(store: ICrStore, crId: string, opId: string, change: CrChange) {
  const read = await store.read(crId);
  if (read === null) throw new Error('no row');
  return store.apply(crId, { generation: read.generation, version: read.version, opId }, change);
}

// A base-verification fact (early-lint-and-lint-limits 3.2) on `baseSha` with `outcome`.
function baseVerificationFact(baseSha: string, outcome: 'passed' | 'red' | 'unavailable') {
  return {
    baseSha,
    outcome,
    red:
      outcome === 'red'
        ? [{ name: 'lint', command: 'pnpm run lint', exitCode: 1, output: 'src/a.ts: error' }]
        : [],
    reason: outcome === 'unavailable' ? 'the install broke' : null,
    ran: ['install', 'lint', 'typecheck'],
    durationMs: 1234,
    at: AT,
  };
}

// A skipped plan step as the store keeps it (agent-cr-wait-note-and-step-handoff 3.2).
function stepSkip(stepId: string) {
  return {
    planPhaseId: 'P1',
    stepId,
    planRevision: 'rev-1',
    stepDigest: `digest-${stepId}`,
    reason: 'Not needed any more.',
    by: 'system:ops',
    at: '2026-11-17T10:00:00.000Z',
  };
}

export function crStoreContract(
  name: string,
  factory: () => Promise<CrStoreContractHarness>,
): void {
  describe(`CR store — ${name}`, () => {
    let h: CrStoreContractHarness;
    // A change request's document as its creation left it (creation may seed sections, e.g. its
    // functional area list's first revision).
    const bornView = async (crId: string) => (await h.store.read(crId))?.view ?? {};
    beforeAll(async () => {
      h = await factory();
    });
    afterEach(async () => {
      await h.reset();
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    it('a new change request has its row: its document at generation 0, version 0', async () => {
      const crId = await h.seed();
      const born = await bornView(crId);
      expect(await h.store.read(crId)).toEqual({ view: born, generation: 0, version: 0 });
      expect(await h.outbox(crId)).toEqual([]);
    });

    it('a missing row reads null and refuses a write', async () => {
      expect(await h.store.read(MISSING)).toBeNull();
      await expect(
        h.store.apply(MISSING, { generation: 0, version: 0, opId: 'op' }, restart(1)),
      ).rejects.toBeInstanceOf(CrStoreMissingError);
    });

    it('a code-branch merge receipt is owned by its phase, run and generation; repeats are free', async () => {
      registerCrChangeNotifier({ bump: () => Promise.resolve(1) });
      onTestFinished(() => {
        resetCrChangeNotifier();
      });
      const crId = await h.seed();
      const phases = new CrStorePhases(
        () => h.store,
        () => noRedo,
      );
      const one = await phases.create({ changeRequestId: crId, phaseNumber: 1, phaseName: 'One' });
      await phases.recordCommit(one.id, 'phase-one', 'One');
      await recordBranchHead(crId, { headSha: 'merged-head', baseSha: 'new-base' }, h.store);
      const written = await h.store.read(crId);
      expect(written?.view.branchHead).toMatchObject({
        headSha: 'merged-head',
        baseSha: 'new-base',
        afterPhaseCommitSha: 'phase-one',
        runId: null,
        generation: 0,
      });
      await recordBranchHead(crId, { headSha: 'merged-head', baseSha: 'new-base' }, h.store);
      expect(await h.store.read(crId)).toEqual(written);
      await expect(
        applyAtHead(h.store, crId, 'stale-branch-head', {
          kind: 'branchHeadRecorded',
          head: {
            headSha: 'stale-head',
            baseSha: 'new-base',
            afterPhaseCommitSha: 'old-phase',
            runId: null,
            generation: 0,
            at: AT,
          },
        }),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      for (const owner of [
        { runId: 'another-run', generation: 0 },
        { runId: null, generation: 2 },
      ]) {
        await expect(
          applyAtHead(h.store, crId, `wrong-owner-${String(owner.generation)}`, {
            kind: 'branchHeadRecorded',
            head: {
              headSha: 'stale-head',
              baseSha: 'new-base',
              afterPhaseCommitSha: 'phase-one',
              ...owner,
              at: AT,
            },
          }),
        ).rejects.toBeInstanceOf(CrChangeRefusedError);
      }
      await applyAtHead(h.store, crId, 'next-generation', restart(1));
      await recordBranchHead(crId, { headSha: 'merged-head', baseSha: 'new-base' }, h.store);
      expect((await h.store.read(crId))?.view.branchHead?.generation).toBe(1);
    });

    it("records the base's checks: a later run replaces the fact, a retried op applies once", async () => {
      const crId = await h.seed();
      const before = await h.store.read(crId);
      if (before === null) throw new Error('no row');
      const fence = { generation: before.generation, version: before.version, opId: 'base-1' };
      const change = {
        kind: 'baseVerificationRecorded' as const,
        result: baseVerificationFact('base-1', 'red'),
      };
      await h.store.apply(crId, fence, change);
      expect((await h.store.read(crId))?.view.baseVerification).toEqual(
        baseVerificationFact('base-1', 'red'),
      );
      // A lost reply: the same operation again returns its receipt and writes nothing.
      const again = await h.store.apply(crId, fence, change);
      expect(again).toMatchObject({ outcome: 'repeated', version: before.version + 1 });
      expect((await h.store.read(crId))?.version).toBe(before.version + 1);
      // A run on a new base replaces it.
      await applyAtHead(h.store, crId, 'base-verification:base-2', {
        kind: 'baseVerificationRecorded',
        result: baseVerificationFact('base-2', 'passed'),
      });
      expect((await h.store.read(crId))?.view.baseVerification).toEqual(
        baseVerificationFact('base-2', 'passed'),
      );
    });

    it('fences the base-verification fact to the run that writes it (early-lint 4.11)', async () => {
      const crId = await h.seed();
      const generation = (await h.store.read(crId))?.generation ?? 0;
      const ofRun = (
        runId: string,
        outcome: 'running' | 'passed' | 'red' | 'unavailable',
        atGeneration = generation,
      ) => ({
        ...baseVerificationFact('base-1', outcome === 'running' ? 'passed' : outcome),
        outcome,
        runId,
        generation: atGeneration,
      });
      // Run A takes the fact; run B takes it over.
      await applyAtHead(h.store, crId, 'bv:a:running', {
        kind: 'baseVerificationRecorded',
        result: ofRun('run-a', 'running'),
      });
      await applyAtHead(h.store, crId, 'bv:b:running', {
        kind: 'baseVerificationRecorded',
        result: ofRun('run-b', 'running'),
      });
      // A's result is refused: B holds the fact. Nothing is written.
      await expect(
        applyAtHead(h.store, crId, 'bv:a:passed', {
          kind: 'baseVerificationRecorded',
          result: ofRun('run-a', 'passed'),
        }),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      expect((await h.store.read(crId))?.view.baseVerification?.runId).toBe('run-b');
      // A fact from another generation is refused.
      await expect(
        applyAtHead(h.store, crId, 'bv:b:old-generation', {
          kind: 'baseVerificationRecorded',
          result: ofRun('run-b', 'red', generation + 1),
        }),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      // B's own result lands.
      await applyAtHead(h.store, crId, 'bv:b:red', {
        kind: 'baseVerificationRecorded',
        result: ofRun('run-b', 'red'),
      });
      expect((await h.store.read(crId))?.view.baseVerification).toMatchObject({
        outcome: 'red',
        runId: 'run-b',
      });
    });

    it('records merge priority once for its pair and refuses a later reversal', async () => {
      const left = await h.seed();
      const right = await h.seed();
      const order = {
        pairKey: `${left}:${right}`,
        leftChangeRequestId: left,
        leftRef: 'CR-16',
        rightChangeRequestId: right,
        rightRef: 'CR-21',
        degree: 3,
        reason: 'shared files',
        evidenceDigest: 'current',
        scoredAt: AT,
        recordedAt: AT,
        firstChangeRequestId: null,
        decidedAt: null,
      };
      await applyAtHead(h.store, left, 'merge-priority:pending', {
        kind: 'mergeOrderRecorded',
        order,
      });
      await applyAtHead(h.store, left, 'merge-priority:fixed', {
        kind: 'mergeOrderRecorded',
        order: { ...order, firstChangeRequestId: right, decidedAt: at(1) },
      });
      expect((await h.store.read(left))?.view.mergeOrders?.[0]).toMatchObject({
        firstChangeRequestId: right,
      });
      await expect(
        applyAtHead(h.store, left, 'merge-priority:reverse', {
          kind: 'mergeOrderRecorded',
          order: { ...order, firstChangeRequestId: left, decidedAt: at(2) },
        }),
      ).rejects.toThrow('cannot reverse');
    });

    it('refuses a merge priority naming a non-member as first', async () => {
      const left = await h.seed();
      const right = await h.seed();
      await expect(
        applyAtHead(h.store, left, 'merge-priority:foreign', {
          kind: 'mergeOrderRecorded',
          order: {
            pairKey: `${left}:${right}`,
            leftChangeRequestId: left,
            leftRef: 'CR-16',
            rightChangeRequestId: right,
            rightRef: 'CR-21',
            degree: 3,
            reason: 'shared files',
            evidenceDigest: 'current',
            scoredAt: AT,
            recordedAt: AT,
            firstChangeRequestId: MISSING,
            decidedAt: AT,
          },
        }),
      ).rejects.toThrow('name one member');
    });

    it('applies a change: the next version, its outbox row and its event, in one write', async () => {
      const crId = await h.seed();
      const born = await bornView(crId);
      const applied = await h.store.apply(
        crId,
        { generation: 0, version: 0, opId: 'recover-1' },
        restart(1),
      );
      expect(applied).toMatchObject({
        view: born,
        generation: 1,
        version: 1,
        outcome: 'applied',
        appliedAt: 1,
      });
      expect(await h.store.read(crId)).toEqual({ view: born, generation: 1, version: 1 });
      expect(await h.outbox(crId)).toEqual([{ version: 1, opId: 'recover-1' }]);
      expect(await h.events(crId)).toEqual([crStoreEventId(crId, 1)]);
    });

    it('a lost reply: the same operation again returns its receipt and writes nothing', async () => {
      const crId = await h.seed();
      const born = await bornView(crId);
      const fence = { generation: 0, version: 0, opId: 'recover-1' };
      await h.store.apply(crId, fence, restart(1));
      // The retry carries what the caller read before its first try.
      const again = await h.store.apply(crId, fence, restart(1));
      expect(again).toMatchObject({
        view: born,
        generation: 1,
        version: 1,
        outcome: 'repeated',
        appliedAt: 1,
      });
      expect(await h.outbox(crId)).toHaveLength(1);
      expect(await h.events(crId)).toEqual([crStoreEventId(crId, 1)]);
    });

    it('the same operation id with another change is refused', async () => {
      const crId = await h.seed();
      await h.store.apply(crId, { generation: 0, version: 0, opId: 'op-1' }, restart(1));
      await expect(
        h.store.apply(
          crId,
          { generation: 1, version: 1, opId: 'op-1' },
          { kind: 'recoveryStarted', generation: 5, reason: 'reset' },
        ),
      ).rejects.toBeInstanceOf(CrReceiptConflictError);
      expect(await h.store.read(crId)).toMatchObject({ generation: 1, version: 1 });
    });

    it('a stale version is refused with the current document, and nothing is written', async () => {
      const crId = await h.seed();
      const born = await bornView(crId);
      await h.store.apply(crId, { generation: 0, version: 0, opId: 'op-1' }, restart(1));
      const refused = await h.store
        .apply(crId, { generation: 1, version: 0, opId: 'op-2' }, restart(2))
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(refused).toBeInstanceOf(CrStaleVersionError);
      expect((refused as CrStaleVersionError).current).toEqual({
        view: born,
        generation: 1,
        version: 1,
      });
      expect(await h.outbox(crId)).toEqual([{ version: 1, opId: 'op-1' }]);
    });

    it('a delayed activity of an old generation cannot write, not even its own receipt', async () => {
      const crId = await h.seed();
      const old = { generation: 0, version: 0, opId: 'old-activity' };
      await h.store.apply(crId, { generation: 0, version: 0, opId: 'recover-1' }, restart(1));
      await expect(h.store.apply(crId, old, restart(1))).rejects.toBeInstanceOf(
        CrGenerationMismatchError,
      );
      await expect(
        h.store.apply(
          crId,
          { ...old, opId: 'recover-1' },
          { kind: 'recoveryStarted', generation: 1, reason: 'reset' },
        ),
      ).rejects.toBeInstanceOf(CrGenerationMismatchError);
      expect(await h.store.read(crId)).toMatchObject({ generation: 1, version: 1 });
      expect(await h.events(crId)).toHaveLength(1);
    });

    it('only recoveryStarted moves the generation, and only forward', async () => {
      const crId = await h.seed();
      await expect(
        h.store.apply(crId, { generation: 0, version: 0, opId: 'same' }, restart(0)),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      await h.store.apply(
        crId,
        { generation: 0, version: 0, opId: 'reset' },
        { kind: 'recoveryStarted', generation: 4, reason: 'reset' },
      );
      await expect(
        h.store.apply(
          crId,
          { generation: 4, version: 1, opId: 'back' },
          { kind: 'recoveryStarted', generation: 4, reason: 'reset' },
        ),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      expect(await h.store.read(crId)).toMatchObject({ generation: 4, version: 1 });
    });

    it('a refused rule rolls the write back: no version, no outbox row, no event', async () => {
      const crId = await h.seed();
      const born = await bornView(crId);
      await expect(
        h.store.apply(crId, { generation: 0, version: 0, opId: 'bad' }, restart(0)),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      expect(await h.store.read(crId)).toEqual({ view: born, generation: 0, version: 0 });
      expect(await h.outbox(crId)).toEqual([]);
      expect(await h.events(crId)).toEqual([]);
      // The operation id was never received: it applies once the change can be taken.
      await h.store.apply(crId, { generation: 0, version: 0, opId: 'bad' }, restart(1));
      expect(await h.outbox(crId)).toEqual([{ version: 1, opId: 'bad' }]);
    });

    // ── Phase 9.1: the outbox's export entries (`exportEntry`, below) ──
    it('an export entry is no change: no version, no event, and enqueued once per revision', async () => {
      const crId = await h.seed();
      const born = await bornView(crId);
      await h.enqueueExport(crId, exportEntry('rev-1', null));
      await h.enqueueExport(crId, exportEntry('rev-1', null));
      expect(await h.store.read(crId)).toEqual({ view: born, generation: 0, version: 0 });
      expect(await h.outbox(crId)).toEqual([]);
      expect(await h.events(crId)).toEqual([]);
      const listed = await h.store.outbox.exports(crId, { activityRecordId: null });
      expect(listed.map((one) => one.entry)).toEqual([exportEntry('rev-1', null)]);
      // An applied change after it still takes the next version.
      await h.store.apply(crId, { generation: 0, version: 0, opId: 'after' }, restart(1));
      expect(await h.outbox(crId)).toEqual([{ version: 1, opId: 'after' }]);
    });

    it('exports are listed per attempt, oldest first; acknowledge marks each once', async () => {
      const crId = await h.seed();
      const attempt = await h.seedAttempt(crId);
      await h.enqueueExport(crId, exportEntry('rev-a', attempt));
      await h.enqueueExport(crId, exportEntry('rev-b', attempt));
      await h.enqueueExport(crId, exportEntry('rev-c', null));
      const own = await h.store.outbox.exports(crId, { activityRecordId: attempt });
      expect(own.map((one) => one.entry.revisionId)).toEqual(['rev-a', 'rev-b']);
      expect(own.every((one) => one.exportedAt === null)).toBe(true);
      const first = own[0]?.id ?? '';
      expect(await h.store.outbox.acknowledge(crId, [first], new Date())).toBe(1);
      // Marked already: keeps its mark, counts nothing.
      expect(await h.store.outbox.acknowledge(crId, [first], new Date())).toBe(0);
      const pending = await h.store.outbox.exports(crId, {
        activityRecordId: attempt,
        pending: true,
      });
      expect(pending.map((one) => one.entry.revisionId)).toEqual(['rev-b']);
      // Another change request's entries are never this one's.
      const other = await h.seed();
      expect(await h.store.outbox.exports(other, { activityRecordId: attempt })).toEqual([]);
      expect(await h.store.outbox.acknowledge(other, [pending[0]?.id ?? ''], new Date())).toBe(0);
    });

    // ── Phase 9.6: the repository's decisions ──
    it('decisions: a change request’s write once per bytes, an import once per commit', async () => {
      const crId = await h.seed();
      const repositoryId = await h.repositoryOf(crId);
      const file = { decisionId: 'dm-1-queue', content: 'accepted bytes' };
      await h.store.decisions.written(crId, file);
      await h.store.decisions.written(crId, file);
      await h.store.decisions.written(crId, { ...file, content: 'superseded bytes' });
      expect(await h.store.decisions.imported(repositoryId, 'sha-1')).toBe(false);
      expect(
        await h.store.decisions.land(repositoryId, 'sha-1', [
          { decisionId: 'dm-0-old', content: 'old bytes' },
        ]),
      ).toBe(1);
      expect(await h.store.decisions.land(repositoryId, 'sha-1', [file])).toBe(0);
      expect(await h.store.decisions.imported(repositoryId, 'sha-1')).toBe(true);
      // A commit with nothing new is still marked imported.
      expect(await h.store.decisions.land(repositoryId, 'sha-2', [])).toBe(0);
      expect(await h.store.decisions.imported(repositoryId, 'sha-2')).toBe(true);
      const revisions = await h.store.decisions.revisions(repositoryId);
      expect(
        revisions.map((one) => [one.decisionId, one.content, one.changeRequestId, one.landedSha]),
      ).toEqual([
        ['dm-1-queue', 'accepted bytes', crId, null],
        ['dm-1-queue', 'superseded bytes', crId, null],
        ['dm-0-old', 'old bytes', null, 'sha-1'],
      ]);
      expect(revisions.map((one) => one.seq)).toEqual(
        [...revisions.map((one) => one.seq)].toSorted((a, b) => a - b),
      );
    });

    it('concurrent controls: one write wins, the other is refused and leaves nothing', async () => {
      const crId = await h.seed();
      const fence = { generation: 0, version: 0 };
      const results = await Promise.allSettled([
        h.store.apply(crId, { ...fence, opId: 'a' }, restart(1)),
        h.store.apply(crId, { ...fence, opId: 'b' }, restart(1)),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const lost = results.find((r) => r.status === 'rejected');
      expect(
        lost?.reason instanceof CrGenerationMismatchError ||
          lost?.reason instanceof CrStaleVersionError,
      ).toBe(true);
      expect(await h.store.read(crId)).toMatchObject({ generation: 1, version: 1 });
      expect(await h.outbox(crId)).toHaveLength(1);
      expect(await h.events(crId)).toHaveLength(1);
    });

    it('stores a document by digest for its change request, and reads it back', async () => {
      const crId = await h.seed();
      const digest = await h.store.documents.put(crId, 'plan', { phases: [1, 2] }, 'plan');
      expect(digest).toMatch(/^[0-9a-f]{64}$/);
      expect(await h.store.documents.put(crId, 'plan', { phases: [1, 2] }, 'plan')).toBe(digest);
      expect(await h.store.documents.get(crId, digest)).toEqual({ phases: [1, 2] });
      expect(await h.store.documents.get(crId, '0'.repeat(64))).toBeNull();
    });

    it('deleting a change request removes its document’s bytes no other change request keeps', async () => {
      const crId = await h.seed();
      const other = await h.seed();
      const own = { only: randomUUID() };
      const shared = { both: randomUUID() };
      const ownDigest = await h.store.documents.put(crId, 'plan', own, 'plan');
      const sharedDigest = await h.store.documents.put(crId, 'design', shared, 'design');
      await h.store.documents.put(other, 'design', shared, 'design');
      await h.deleteCr(crId);
      expect(await h.store.documents.get(crId, ownDigest)).toBeNull();
      expect(await h.store.documents.get(other, sharedDigest)).toEqual(shared);
    });

    // The asks of the person (Phase 4), through the port every caller uses.
    it('an ask lives in its change request’s document, found by id and by ticket', async () => {
      const crId = await h.seed();
      const asks = new CrStorePersonAsks(() => h.store);
      const ask = await asks.create(newAsk(crId));
      expect((await h.store.read(crId))?.view.asks?.map((a) => a.id)).toEqual([ask.id]);
      expect(await h.store.index.askOwner({ askId: ask.id })).toBe(crId);
      const ticketId = '00000000-0000-4000-8000-0000000000b1';
      expect((await asks.markAsked(ask.id, { ticketId, sessionId: 'ses' }))?.state).toBe('asked');
      expect(await asks.markAsked(ask.id, { ticketId, sessionId: 'ses' })).toBeNull();
      expect((await asks.findByTicket(ticketId))?.id).toBe(ask.id);
      expect(
        await h.store.index.askOwner({ ticketId: '00000000-0000-4000-8000-0000000000b9' }),
      ).toBeNull();
    });

    it('an ask’s guarded transitions: one claim, answers once, delivered once', async () => {
      const crId = await h.seed();
      const asks = new CrStorePersonAsks(() => h.store);
      const ask = await asks.create(newAsk(crId));
      await asks.markAsked(ask.id, { ticketId: null, sessionId: null });
      const at = new Date('2026-11-09T12:00:00.000Z');
      const claims = await Promise.all([asks.claim(ask.id, at), asks.claim(ask.id, at)]);
      expect(claims.filter((claim) => claim !== null)).toHaveLength(1);
      await asks.release(ask.id);
      expect((await asks.get(ask.id))?.claimedAt).toBeNull();
      const answer = [{ itemId: 'q1', answer: { optionId: 'a' } }];
      await asks.storeAnswers(ask.id, answer, 'ann', at);
      const second = await asks.storeAnswers(
        ask.id,
        [{ itemId: 'q1', answer: { optionId: 'b' } }],
        'bob',
        at,
      );
      expect(second?.answers).toEqual(answer);
      expect(second?.answeredBy).toBe('ann');
      await asks.markDelivered(ask.id, at);
      await asks.markDelivered(ask.id, new Date('2026-11-09T13:00:00.000Z'));
      expect((await asks.get(ask.id))?.deliveredAt).toEqual(at);
    });

    it('withdraws only drafted asks with no ticket, of the step key', async () => {
      const crId = await h.seed();
      const asks = new CrStorePersonAsks(() => h.store);
      const drafted = await asks.create(newAsk(crId));
      const other = await asks.create(newAsk(crId, 'detail--detailed_design/cycle-1'));
      const shown = await asks.create(newAsk(crId));
      await asks.markAsked(shown.id, { ticketId: null, sessionId: null });
      expect(await asks.withdrawDrafted(crId, 'design--solution_architect/cycle-1')).toBe(1);
      const states = new Map(
        (await asks.listForChangeRequest(crId)).map((a) => [a.id, a.state] as const),
      );
      expect([states.get(drafted.id), states.get(other.id), states.get(shown.id)]).toEqual([
        'withdrawn',
        'drafted',
        'asked',
      ]);
      expect(await asks.withdraw(shown.id)).toBe(false);
      expect(await asks.withdraw(other.id)).toBe(true);
    });

    it('a rule refuses an ask transition its ask is not in', async () => {
      const crId = await h.seed();
      const asks = new CrStorePersonAsks(() => h.store);
      const ask = await asks.create(newAsk(crId));
      const read = await h.store.read(crId);
      await expect(
        h.store.apply(
          crId,
          { generation: read?.generation ?? 0, version: read?.version ?? 0, opId: 'early' },
          {
            kind: 'askAnswered',
            askId: 'missing',
            answers: [{ itemId: 'q', answer: { optionId: 'a' } }],
            by: 'ann',
            at: '2026-11-09T12:00:00.000Z',
          },
        ),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      expect((await asks.get(ask.id))?.state).toBe('drafted');
    });

    it('the stop: set once at the start, then arrived, left and passed, with the row’s columns', async () => {
      const crId = await h.seed();
      let read = await h.inTransaction((tx) =>
        h.store.applyIn(tx, crId, 'stop-set', { kind: 'stopSet', after: 'detailed_design' }),
      );
      expect(read.view.control?.stop).toMatchObject({ after: 'detailed_design', state: 'before' });
      expect(await h.stopColumns(crId)).toMatchObject({
        stopAfter: 'detailed_design',
        stoppedAt: null,
      });
      const reach = (atIs: 'arrived' | 'left' | 'passed', epoch: number, when: string) =>
        h.store.apply(
          crId,
          {
            generation: read.generation,
            version: read.version,
            opId: `stop:${atIs}:${String(epoch)}:${when}`,
          },
          {
            kind: 'stopReached',
            at: atIs,
            stopAfter: 'detailed_design',
            stepIndex: 7,
            epoch,
            when,
          },
        );
      read = await reach('arrived', 1, at(1));
      expect(read.view.control?.stop).toMatchObject({
        state: 'arrived',
        epoch: 1,
        arrivedAt: at(1),
      });
      expect((await h.stopColumns(crId)).stoppedAt).not.toBeNull();
      read = await reach('left', 1, at(2));
      expect(read.view.control?.stop).toMatchObject({ state: 'left', leftAt: at(2) });
      expect((await h.stopColumns(crId)).stoppedAt).toBeNull();
      // A redo goes through it again: a new arrival; an older one is refused.
      read = await reach('arrived', 2, at(3));
      await expect(reach('arrived', 1, at(4))).rejects.toBeInstanceOf(CrChangeRefusedError);
      read = await reach('passed', 2, at(5));
      expect(read.view.control?.stop.state).toBe('passed');
      expect((await h.stopColumns(crId)).releasedBy).toBe('system:no-stop');
    });

    it('keeps selected stop provenance through arrivals and recovery; legacy stays unknown', async () => {
      const crId = await h.seed();
      const source = {
        kind: 'repository_policy' as const,
        repositoryId: 'repository-a',
        setting: 'dispatcher.stopAfter' as const,
        selectedAt: at(0),
      };
      let read = await h.inTransaction((tx) =>
        h.store.applyIn(tx, crId, 'source-selected', {
          kind: 'stopSet',
          after: 'detailed_design',
          source,
        }),
      );
      read = await h.store.apply(
        crId,
        { generation: read.generation, version: read.version, opId: 'source-arrived' },
        {
          kind: 'stopReached',
          at: 'arrived',
          stopAfter: 'detailed_design',
          stepIndex: 7,
          epoch: 1,
          when: at(1),
        },
      );
      expect(read.view.control?.stop).toMatchObject({ source, state: 'arrived', arrivedAt: at(1) });
      read = await h.store.apply(
        crId,
        { generation: read.generation, version: read.version, opId: 'source-recovery' },
        {
          kind: 'recoveryStarted',
          generation: read.generation + 1,
          reason: 'restart',
        },
      );
      expect(read.view.control?.stop.source).toEqual(source);
      const legacy = await h.seed();
      const unknown = await h.inTransaction((tx) =>
        h.store.applyIn(tx, legacy, 'legacy-stop', { kind: 'stopSet', after: 'detailed_design' }),
      );
      expect(unknown.view.control?.stop.source).toEqual({ kind: 'unknown' });
    });

    // ── Phase 6.3, 6.4: the CR's own records ──
    // Each lost foreign key and constraint of the folded tables, held by the store-backed port or
    // the rule (`core/domain/cr-store/apply-records.ts`).

    it('a redo is numbered after the last, supersedes the older open one, and one execution files one', async () => {
      const crId = await h.seed();
      const redos = new CrStoreRedoRequests(() => h.store);
      const first = await redos.create(redoInput(crId));
      const second = await redos.create(redoInput(crId));
      expect([first.number, second.number]).toEqual([1, 2]);
      expect((await redos.findById(first.id))?.outcome).toBe('superseded');
      const once = await redos.createOnce(redoInput(crId), `exec-${crId}`);
      const again = await redos.createOnce(redoInput(crId), `exec-${crId}`);
      expect(once.created).toBe(true);
      expect(again).toEqual({ request: once.request, created: false });
      expect((await redos.findByExecutionId(`exec-${crId}`))?.id).toBe(once.request.id);
      expect((await redos.list(crId)).map((redo) => redo.number)).toEqual([1, 2, 3]);
      const stale = await h.store.read(crId);
      if (stale === null) throw new Error('no row');
      await expect(
        h.store.apply(
          crId,
          { generation: stale.generation, version: stale.version, opId: 'redo-out-of-order' },
          {
            kind: 'redoFiled',
            redo: {
              ...(stale.view.redos?.[0] ?? first),
              id: '00000000-0000-4000-8000-0000000000f1',
              number: 7,
              requestedAt: '2026-11-09T12:00:00.000Z',
              headBefore: null,
              resetTo: null,
              baseAfter: null,
              conflict: null,
              phasesSupersededAt: null,
              appliedAt: null,
              outcome: null,
              reason: null,
              executionId: null,
            },
          },
        ),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
    });

    it('a comment on an attempt the change request does not have is refused (step_comments → activity_records)', async () => {
      const crId = await h.seed();
      const other = await h.seed();
      const foreign = await h.seedAttempt(other);
      const comments = new CrStoreStepComments(() => h.store);
      await expect(
        comments.create({
          activityRecordId: foreign,
          changeRequestId: crId,
          authorType: 'agent',
          authorId: null,
          commentText: 'rejected',
        }),
      ).rejects.toThrow('has no attempt');
      const own = await h.seedAttempt(crId);
      await comments.create({
        activityRecordId: own,
        changeRequestId: crId,
        authorType: 'agent',
        authorId: null,
        commentText: 'rejected',
      });
      expect((await h.store.read(crId))?.view.comments?.map((c) => c.activityRecordId)).toEqual([
        own,
      ]);
    });

    it('a step-in on an attempt the change request does not have is refused (step_ins → activity_records); one open steer per change request', async () => {
      const crId = await h.seed();
      const own = await h.seedAttempt(crId);
      const stepIns = new CrStoreStepIns({ store: () => h.store, checkpoints: h.checkpoints });
      const steer = {
        changeRequestId: crId,
        activityRecordId: '00000000-0000-4000-8000-0000000000b9',
        stepKey: 'design--solution_architect/cycle-1',
        phaseId: null,
        mode: 'steer' as const,
        requestedBy: 'ann',
        conversationId: null,
        outcome: 'pending' as const,
      };
      await expect(stepIns.create(steer)).rejects.toThrow('has no attempt');
      const created = await stepIns.create({ ...steer, activityRecordId: own });
      await expect(
        stepIns.create({ ...steer, activityRecordId: own, requestedBy: 'bob' }),
      ).rejects.toBeInstanceOf(StepInTakenError);
      await expect(
        stepIns.transition(created.id, ['pending'], 'stopped', {
          activityRecordId: '00000000-0000-4000-8000-0000000000b9',
        }),
      ).rejects.toThrow('has no attempt');
      expect((await stepIns.get(created.id))?.outcome).toBe('pending');
      expect((await stepIns.listOpenBy('ann', EVERYONE)).map((row) => row.id)).toContain(
        created.id,
      );
    });

    it('a merge conflict names a redo of its own change request (base_conflicts → redo_requests); one open per change request', async () => {
      const crId = await h.seed();
      const other = await h.seed();
      const conflicts = new CrStoreBaseConflicts({
        store: () => h.store,
        checkpoints: h.checkpoints,
      });
      const redos = new CrStoreRedoRequests(() => h.store);
      const foreignRedo = await redos.create(redoInput(other));
      const merge = {
        changeRequestId: crId,
        source: 'redo' as const,
        redoRequestId: foreignRedo.id,
        activityType: 'solution_architect',
        targetBranch: 'develop',
        targetSha: 't'.repeat(40),
        oursSha: 'o'.repeat(40),
        commits: [],
        commitsTotal: 0,
        files: ['a.ts'],
      };
      await expect(conflicts.open(merge, [], 'record-1')).rejects.toBeInstanceOf(
        CrChangeRefusedError,
      );
      const ownRedo = await redos.create(redoInput(crId));
      const first = await conflicts.open({ ...merge, redoRequestId: ownRedo.id }, [], 'record-1');
      const second = await conflicts.open(
        { ...merge, source: 'check', redoRequestId: null, oursSha: 'p'.repeat(40) },
        [],
        'record-2',
      );
      expect((await conflicts.get(first.id))?.status).toBe('superseded');
      expect((await conflicts.current(crId))?.id).toBe(second.id);
      expect(
        (await h.store.read(crId))?.view.baseConflicts?.filter((c) => c.status === 'open'),
      ).toHaveLength(1);
    });

    it('one action per decision and per step key, settled once (model_decisions (change_request_id, purpose, action_key))', async () => {
      const crId = await h.seed();
      const action = (decisionId: string) => ({
        decisionId,
        purpose: 'park_triage',
        kind: 'resume' as const,
        parkEventId: 'evt-1',
        level: 'cr' as const,
        phaseId: null,
        stepIndex: 3,
        by: 'system:decisions',
        actionKey: 'resume:cr:cr:3',
        recordedAt: '2026-11-09T12:00:00.000Z',
        outcome: null,
        detail: null,
        settledAt: null,
      });
      const write = async (opId: string, change: CrChange) => {
        const read = await h.store.read(crId);
        if (read === null) throw new Error('no row');
        return h.store.apply(
          crId,
          { generation: read.generation, version: read.version, opId },
          change,
        );
      };
      const a = '00000000-0000-4000-8000-0000000000d1';
      const b = '00000000-0000-4000-8000-0000000000d2';
      await write('act-a', { kind: 'decisionActionRecorded', action: action(a) });
      await expect(
        write('act-a-again', { kind: 'decisionActionRecorded', action: action(a) }),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      await expect(
        write('act-b-same-step', { kind: 'decisionActionRecorded', action: action(b) }),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      const settle = {
        kind: 'decisionActionSettled' as const,
        decisionId: a,
        outcome: 'sent' as const,
        detail: null,
        at: '2026-11-09T12:01:00.000Z',
      };
      await write('settle-a', settle);
      await expect(write('settle-a-again', settle)).rejects.toBeInstanceOf(CrChangeRefusedError);
    });

    it('a functional area revision follows the last one ((change_request_id, revision) unique)', async () => {
      const crId = await h.seed();
      const read = await h.store.read(crId);
      if (read === null) throw new Error('no row');
      const last = read.view.areaListRevisions?.at(-1)?.revision ?? 0;
      await expect(
        h.store.apply(
          crId,
          { generation: read.generation, version: read.version, opId: 'areas-skip' },
          {
            kind: 'areaListRevised',
            revision: {
              id: '00000000-0000-4000-8000-0000000000e1',
              revision: last + 2,
              revisedBy: 'person',
              actor: 'ann',
              activityRecordId: null,
              entries: [],
              dropped: [],
              changes: { added: [], dropped: [], changed: [] },
              createdAt: '2026-11-09T12:00:00.000Z',
            },
          },
        ),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
    });

    it('lists a change request’s own attempts, never another’s', async () => {
      const crId = await h.seed();
      const other = await h.seed();
      const own = await h.store.attempts.list(crId);
      expect(own.every((attempt) => attempt.changeRequestId === crId)).toBe(true);
      const others = new Set((await h.store.attempts.list(other)).map((attempt) => attempt.id));
      expect(own.some((attempt) => others.has(attempt.id))).toBe(false);
    });

    // ── Phase 10.1: attempts read and conditionally written through the store ──────────────────

    it('attempts.get reads one attempt with every column; null for none', async () => {
      const crId = await h.seed();
      const id = await h.seedAttempt(crId);
      await h.store.attempts.update(id, {
        outputData: { verdict: 'ok' },
        errorDetail: [{ name: 'Error', message: 'boom' }],
        submitAttempts: 2,
      });
      const got = await h.store.attempts.get(id);
      expect(got).toMatchObject({
        id,
        changeRequestId: crId,
        outputData: { verdict: 'ok' },
        errorDetail: [{ name: 'Error', message: 'boom' }],
        submitAttempts: 2,
      });
      expect(await h.store.attempts.get(MISSING)).toBeNull();
    });

    it('attempts.update fences an exact null or structurally equal output without changing the CR document', async () => {
      const crId = await h.seed();
      const id = await h.seedAttempt(crId);
      const cr = await h.store.read(crId);
      await h.store.attempts.update(
        id,
        { outputData: { payload: { a: 1, b: 2 } } },
        { crId, generation: 0, outputData: null },
      );
      await h.store.attempts.update(
        id,
        { outputData: { accepted: true }, status: 'blocked' },
        {
          crId,
          generation: 0,
          outputData: { payload: { b: 2, a: 1 } },
        },
      );
      expect(await h.store.attempts.get(id)).toMatchObject({
        outputData: { accepted: true },
        status: 'blocked',
      });
      expect(await h.store.read(crId)).toEqual(cr);
    });

    it('attempts.update refuses a publication crossing recovery and preserves every attempt field', async () => {
      const crId = await h.seed();
      const id = await h.seedAttempt(crId);
      const prior = await h.store.attempts.get(id);
      await applyAtHead(h.store, crId, 'recover-before-attempt-publication', restart(1));
      await expect(
        h.store.attempts.update(
          id,
          { outputData: { stale: true }, status: 'blocked' },
          {
            crId,
            generation: 0,
            outputData: prior?.outputData,
          },
        ),
      ).rejects.toBeInstanceOf(CrGenerationMismatchError);
      expect(await h.store.attempts.get(id)).toEqual(prior);
    });

    it('attempts.update refuses foreign, missing or unspecified output identities without touching the row', async () => {
      const crId = await h.seed();
      const foreign = await h.seed();
      const id = await h.seedAttempt(crId);
      const before = await h.store.attempts.get(id);
      await expect(
        h.store.attempts.update(
          id,
          { outputData: { foreign: true } },
          {
            crId: foreign,
            generation: 0,
            outputData: before?.outputData,
          },
        ),
      ).rejects.toBeInstanceOf(CrAttemptWriteConflictError);
      await expect(
        h.store.attempts.update(
          MISSING,
          { outputData: {} },
          {
            crId,
            generation: 0,
            outputData: null,
          },
        ),
      ).rejects.toBeInstanceOf(CrAttemptWriteConflictError);
      await expect(
        h.store.attempts.update(
          id,
          { outputData: {} },
          {
            crId,
            generation: 0,
            outputData: undefined,
          },
        ),
      ).rejects.toBeInstanceOf(CrAttemptWriteConflictError);
      await expect(
        h.store.attempts.update(
          id,
          { outputData: {} },
          {
            crId: MISSING,
            generation: 0,
            outputData: null,
          },
        ),
      ).rejects.toBeInstanceOf(CrStoreMissingError);
      expect(await h.store.attempts.get(id)).toEqual(before);
    });

    it('attempts.update refuses a stale output after an ordinary concurrent writer without losing that writer', async () => {
      const crId = await h.seed();
      const id = await h.seedAttempt(crId);
      const stale = await h.store.attempts.get(id);
      await h.store.attempts.update(id, {
        outputData: { concurrent: 'current bytes' },
        status: 'blocked',
      });
      const current = await h.store.attempts.get(id);
      await expect(
        h.store.attempts.update(
          id,
          { outputData: { lost: true }, status: 'success' },
          {
            crId,
            generation: 0,
            outputData: stale?.outputData,
          },
        ),
      ).rejects.toBeInstanceOf(CrAttemptWriteConflictError);
      expect(await h.store.attempts.get(id)).toEqual(current);
    });

    it('attempts.update lets only one concurrent publication replace the same exact output', async () => {
      const crId = await h.seed();
      const id = await h.seedAttempt(crId);
      const expected = (await h.store.attempts.get(id))?.outputData;
      const outcomes = await Promise.allSettled([
        h.store.attempts.update(
          id,
          { outputData: { winner: 'one' } },
          { crId, generation: 0, outputData: expected },
        ),
        h.store.attempts.update(
          id,
          { outputData: { winner: 'two' } },
          { crId, generation: 0, outputData: expected },
        ),
      ]);
      expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
      const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
      expect(rejected?.status === 'rejected' ? rejected.reason : null).toBeInstanceOf(
        CrAttemptWriteConflictError,
      );
      expect((await h.store.attempts.get(id))?.outputData).toEqual({
        winner: expect.stringMatching(/^(one|two)$/),
      });
    });

    it('attempts.find keeps what every condition names, in the order asked, up to its limit', async () => {
      const crId = await h.seed();
      const other = await h.seed();
      const first = await h.seedAttempt(crId);
      const member = await h.seedAttempt(crId);
      const failed = await h.seedAttempt(crId);
      const latest = await h.seedAttempt(crId);
      const elsewhere = await h.seedAttempt(other);
      await h.store.attempts.update(first, { completedAt: done(1), inputData: {} });
      await h.store.attempts.update(member, {
        completedAt: done(4),
        inputData: { panel: { role: 'member' } },
      });
      await h.store.attempts.update(failed, { status: 'failed', completedAt: done(5) });
      await h.store.attempts.update(latest, {
        completedAt: done(3),
        inputData: { panel: { role: 'consolidator' } },
      });
      await h.store.attempts.update(elsewhere, { completedAt: done(9) });
      const activityType = (await h.store.attempts.get(first))?.activityType ?? '';

      expect(
        ids(
          await h.store.attempts.find({
            crId,
            activityType,
            phaseId: null,
            status: 'success',
            orderBy: [{ by: 'completedAt', desc: true }],
          }),
        ),
      ).toEqual([member, latest, first]);
      // A panel member's attempt is left out; one with no `panel`, or no input, is kept.
      expect(
        ids(
          await h.store.attempts.find({
            crId,
            activityType,
            status: 'success',
            notPanelMember: true,
            orderBy: [{ by: 'completedAt', desc: true }],
            limit: 1,
          }),
        ),
      ).toEqual([latest]);
      // An attempt with no run is in every current run.
      expect(
        ids(
          await h.store.attempts.find({
            ids: [first, elsewhere],
            runScope: { currentRunId: MISSING, hasRuns: true },
            orderBy: [{ by: 'completedAt' }],
          }),
        ),
      ).toEqual([first, elsewhere]);
      expect(await h.store.attempts.find({ crId, phaseIds: [MISSING] })).toEqual([]);
    });

    it('attempts.updateWhile changes only the attempts still in one of the statuses', async () => {
      const crId = await h.seed();
      const running = await h.seedAttempt(crId);
      const closed = await h.seedAttempt(crId);
      await h.store.attempts.update(running, { status: 'in_progress' });
      const at = new Date(AT);
      expect(
        await h.store.attempts.updateWhile([running, closed, MISSING], ['in_progress'], {
          lastProgressAt: at,
        }),
      ).toBe(1);
      expect((await h.store.attempts.get(running))?.lastProgressAt).toEqual(at);
      expect((await h.store.attempts.get(closed))?.lastProgressAt ?? null).toBeNull();
      expect(await h.store.attempts.updateWhile([], ['in_progress'], { status: 'x' })).toBe(0);
    });

    // ── Control inputs, evidence, leases (Phase 6.5–6.7) ────────────────────────────────────────

    it('a control input’s id and its source are each one input of the document', async () => {
      const crId = await h.seed();
      const inputs = new CrStoreControlInputs(() => h.store);
      const first = controlInput('pause-1', { kind: 'control', id: 'control-1' });
      const saved = await inputs.create({
        changeRequestId: crId,
        input: first,
        data: { by: 'ann' },
      });
      expect(
        await inputs.create({ changeRequestId: crId, input: first, data: { by: 'ann' } }),
      ).toEqual(saved);
      // Another envelope for the same source, the same id for another source: refused.
      await expect(
        inputs.create({
          changeRequestId: crId,
          input: { ...first, id: 'pause-2' },
          data: { by: 'ann' },
        }),
      ).rejects.toThrow(/identity/);
      await expect(
        inputs.create({
          changeRequestId: crId,
          input: { ...first, source: { kind: 'control', id: 'control-2' } },
          data: { by: 'ann' },
        }),
      ).rejects.toThrow(/identity/);
      // The rule itself refuses a second input of the source, past the port.
      const read = await h.store.read(crId);
      const at = '2026-11-10T12:00:00.000Z';
      await expect(
        h.store.apply(
          crId,
          { generation: read?.generation ?? 0, version: read?.version ?? 0, opId: 'dup-source' },
          {
            kind: 'inputCreated',
            input: {
              id: 'pause-3',
              source: { kind: 'control', id: 'control-1' },
              input: { ...first, id: 'pause-3' },
              data: {},
              disposition: 'pending',
              receipt: null,
              createdAt: at,
              updatedAt: at,
            },
          },
        ),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      expect((await h.store.read(crId))?.view.inputs?.map((input) => input.id)).toEqual([
        'pause-1',
      ]);
    });

    it('the open control inputs are the index’s, oldest first, until a receipt closes them', async () => {
      const crId = await h.seed();
      let clock = Date.parse('2026-11-10T12:00:00.000Z');
      const inputs = new CrStoreControlInputs(
        () => h.store,
        () => {
          clock += 1000;
          return new Date(clock);
        },
      );
      const ids = ['in-a', 'in-b', 'in-c'];
      for (const [n, id] of ids.entries()) {
        await inputs.create({
          changeRequestId: crId,
          input: controlInput(id, { kind: 'control', id: `source-${String(n)}` }),
          data: {},
        });
      }
      const ours = async () =>
        (await h.store.index.pendingInputs(10_000))
          .filter((pending) => pending.crId === crId)
          .map((pending) => pending.inputId);
      expect(await ours()).toEqual(ids);
      await inputs.record(crId, 'in-a', acceptedReceipt('in-a', false));
      await inputs.record(crId, 'in-b', acceptedReceipt('in-b', true));
      expect(await ours()).toEqual(['in-a', 'in-c']);
      // A delayed answer never reopens an applied input.
      await inputs.record(crId, 'in-b', acceptedReceipt('in-b', false));
      expect((await inputs.read(crId, 'in-b'))?.disposition).toBe('applied');
      expect(await ours()).toEqual(['in-a', 'in-c']);
    });

    it('a restart supersedes the open control inputs, never a final one', async () => {
      const crId = await h.seed();
      const inputs = new CrStoreControlInputs(() => h.store);
      for (const id of ['open-1', 'done-1']) {
        await inputs.create({
          changeRequestId: crId,
          input: controlInput(id, { kind: 'control', id: `source-${id}` }),
          data: {},
        });
      }
      await inputs.record(crId, 'done-1', acceptedReceipt('done-1', true));
      const at = '2026-11-10T12:00:00.000Z';
      const fenceOf = async (opId: string) => {
        const read = await h.store.read(crId);
        return { generation: read?.generation ?? 0, version: read?.version ?? 0, opId };
      };
      await expect(
        h.store.apply(crId, await fenceOf('supersede-final'), {
          kind: 'inputsSuperseded',
          inputIds: ['open-1', 'done-1'],
          at,
        }),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      await h.store.apply(crId, await fenceOf('supersede-open'), {
        kind: 'inputsSuperseded',
        inputIds: ['open-1'],
        at,
      });
      expect((await inputs.read(crId, 'open-1'))?.disposition).toBe('superseded_by_restart');
      expect(
        (await h.store.index.pendingInputs(10_000)).filter((pending) => pending.crId === crId),
      ).toEqual([]);
      // Final: a late receipt writes nothing.
      await inputs.record(crId, 'open-1', acceptedReceipt('open-1', true));
      expect((await inputs.read(crId, 'open-1'))?.disposition).toBe('superseded_by_restart');
    });

    it('evidence is one entry per id and per generation and key, its content by digest', async () => {
      const crId = await h.seed();
      const evidence = new CrStoreEvidence(() => h.store);
      const payload = { findings: ['b', 'a'], nested: { z: 1, a: 2 } };
      const saved = await evidence.save({
        changeRequestId: crId,
        generation: 0,
        key: 'design',
        kind: 'record_bundle',
        payload,
      });
      expect(
        await evidence.save({
          changeRequestId: crId,
          generation: 0,
          key: 'design',
          kind: 'record_bundle',
          payload: { nested: { a: 2, z: 1 }, findings: ['b', 'a'] },
        }),
      ).toEqual(saved);
      await expect(
        evidence.save({
          changeRequestId: crId,
          generation: 0,
          key: 'design',
          kind: 'record_bundle',
          payload: { findings: [] },
        }),
      ).rejects.toThrow(/different content/);
      expect(await evidence.load(crId, saved.id)).toEqual(payload);
      expect(await evidence.findByKey(crId, 0, 'design')).toEqual({
        id: saved.id,
        kind: 'record_bundle',
        payload,
      });
      const entries = (await h.store.read(crId))?.view.evidence ?? [];
      expect(entries).toHaveLength(1);
      const digest = entries[0]?.digest ?? '';
      expect((await h.store.evidence.contents(crId, [digest])).get(digest)).toEqual(payload);
      // The rule refuses a second entry of the (generation, key), past the port.
      const read = await h.store.read(crId);
      await expect(
        h.store.evidence.save(
          crId,
          { generation: 0, version: read?.version ?? 0, opId: 'dup-key' },
          { ...(entries[0] as CrViewEvidence), id: 'another-id' },
          payload,
        ),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      await expect(evidence.load(crId, 'another-id')).rejects.toThrow(/not found/);
    });

    it('the changes of two fixes in one phase are two entries, each read by its own key', async () => {
      const crId = await h.seed();
      const evidence = new CrStoreEvidence(() => h.store);
      const changes = (reviewedId: string, publishedId: string) => ({
        changeRequestId: crId,
        generation: 0,
        key: `review-fix-changes:${reviewedId}:${publishedId}`,
        kind: 'review_fix_changes',
        payload: { reviewedId, publishedId, files: [], diff: `+${publishedId}`, truncated: false },
      });
      const first = await evidence.save(changes('dev-1', 'dev-2'));
      const second = await evidence.save(changes('dev-2', 'dev-3'));
      expect(await evidence.save(changes('dev-1', 'dev-2'))).toEqual(first);
      expect((await h.store.read(crId))?.view.evidence).toHaveLength(2);
      expect((await evidence.load(crId, first.id))['diff']).toBe('+dev-2');
      expect((await evidence.load(crId, second.id))['diff']).toBe('+dev-3');
    });

    it('evidence of another generation is refused', async () => {
      const crId = await h.seed();
      const evidence = new CrStoreEvidence(() => h.store);
      await h.store.apply(crId, { generation: 0, version: 0, opId: 'recover-1' }, restart(1));
      await expect(
        evidence.save({
          changeRequestId: crId,
          generation: 0,
          key: 'late',
          kind: 'record_bundle',
          payload: { late: true },
        }),
      ).rejects.toThrow(/generation/);
      const at = (await h.store.read(crId)) ?? { version: 0 };
      await expect(
        h.store.evidence.save(
          crId,
          { generation: 1, version: at.version, opId: 'stale-generation' },
          {
            id: 'e-0',
            generation: 0,
            key: 'late',
            kind: 'record_bundle',
            digest: '0'.repeat(64),
            checked: true,
            createdAt: '2026-11-10T12:00:00.000Z',
          },
          { late: true },
        ),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      expect((await h.store.read(crId))?.view.evidence ?? []).toEqual([]);
      await evidence.save({
        changeRequestId: crId,
        generation: 1,
        key: 'late',
        kind: 'record_bundle',
        payload: { late: true },
      });
      expect((await h.store.read(crId))?.view.evidence?.map((e) => e.generation)).toEqual([1]);
    });

    it('a lease is held below the cap, waits at it, and is named by its change request', async () => {
      const holder = await h.seed();
      const waiter = await h.seed();
      // The database may hold leases of others: the cap is set past them.
      const base = (await h.store.index.leases('held')).length;
      const at = new Date('2026-11-10T12:00:00.000Z');
      const claim = (crId: string, when: Date) =>
        h.store.leases.claim({
          crId,
          repositoryId: '00000000-0000-4000-8000-0000000000e1',
          workflowId: `cr-${crId}`,
          max: base + 1,
          at: when,
        });
      try {
        expect(await claim(holder, at)).toEqual({ taken: true, previous: null });
        const waited = await claim(waiter, at);
        expect(waited.taken).toBe(false);
        if (!waited.taken) expect(waited.holders.map((lease) => lease.crId)).toContain(holder);
        // Held again: still held, a new attempt.
        const later = new Date(at.getTime() + 60_000);
        expect(await claim(holder, later)).toEqual({ taken: true, previous: 'held' });
        const held = await h.store.leases.get(holder);
        expect(held).toMatchObject({ state: 'held', attemptStartedAt: later });
        expect(held?.repositoryName).toEqual(expect.any(String));
        expect(held?.number).toEqual(expect.any(Number));
        expect((await h.store.index.leases('waiting')).map((lease) => lease.crId)).toContain(
          waiter,
        );
        // The slot freed: the waiter is held, keeping when it first asked.
        expect(await h.store.leases.release(holder)).toBe(true);
        expect(await h.store.leases.release(holder)).toBe(false);
        expect(await claim(waiter, later)).toEqual({ taken: true, previous: 'waiting' });
        expect(await h.store.leases.get(waiter)).toMatchObject({
          state: 'held',
          requestedAt: at,
          acquiredAt: later,
        });
      } finally {
        await h.store.leases.release(holder);
        await h.store.leases.release(waiter);
      }
    });

    it('a verification lease names its owning attempt, apart from the preview lease and its cap (7.2)', async () => {
      const crId = await h.seed();
      const attemptId = await h.seedAttempt(crId);
      const runId = randomUUID();
      const at = new Date('2026-11-10T12:00:00.000Z');
      const repositoryId = '00000000-0000-4000-8000-0000000000e1';
      const verification = h.store.leases.verification;
      const open = {
        crId,
        repositoryId,
        attemptId,
        runId,
        project: `rogo-v-${runId.replaceAll('-', '')}`,
        at,
      };
      try {
        await verification.open(open);
        // Again for the same owner: nothing changes. Another attempt cannot take the run.
        await verification.open(open);
        await expect(verification.open({ ...open, attemptId: randomUUID() })).rejects.toThrow();
        expect(await verification.get(runId)).toMatchObject({
          crId,
          attemptId,
          state: 'waiting',
          portBase: null,
          claimId: null,
        });
        await verification.hold(runId, { portBase: 28_032, claimId: 'claim-1', at });
        expect(await verification.get(runId)).toMatchObject({
          state: 'held',
          portBase: 28_032,
          claimId: 'claim-1',
          acquiredAt: at,
        });
        expect((await verification.list()).map((lease) => lease.runId)).toContain(runId);
        // A preview lease of the same change request is its own, and the held verification lease
        // counts toward no preview cap.
        const base = (await h.store.index.leases('held')).length;
        expect(
          await h.store.leases.claim({
            crId,
            repositoryId,
            workflowId: `cr-${crId}`,
            max: base + 1,
            at,
          }),
        ).toEqual({ taken: true, previous: null });
        expect((await h.store.index.leases('held')).map((lease) => lease.crId)).toContain(crId);
        expect(await h.store.leases.release(crId)).toBe(true);
        expect(await verification.get(runId)).not.toBeNull();
        expect(await verification.release(runId)).toBe(true);
        expect(await verification.release(runId)).toBe(false);
        await expect(
          verification.hold(runId, { portBase: 28_000, claimId: 'claim-2', at }),
        ).rejects.toThrow();
      } finally {
        await verification.release(runId);
        await h.store.leases.release(crId);
      }
    });

    it('transcripts: a session’s files in one write, read back by attempt and session, bytes by digest, kept once (7.3)', async () => {
      const crId = await h.seed();
      const other = await h.seed();
      const attemptId = await h.seedAttempt(crId);
      const sessionId = randomUUID();
      const text = (value: string) => new Uint8Array(Buffer.from(value));
      const main = text('{"turn":1}\n');
      const copy = (over: Partial<CrTranscriptCopy>): CrTranscriptCopy => ({
        activityRecordId: attemptId,
        agentSessionId: sessionId,
        harness: 'claude_code',
        kind: 'transcript',
        state: 'copied',
        sourcePath: '/data/harness/claude_code/projects/p/s.jsonl',
        relativePath: 's.jsonl',
        pathIndex: 0,
        content: main,
        bytes: main.byteLength,
        ...over,
      });
      await h.store.transcripts.save(crId, [
        copy({}),
        copy({
          sourcePath: '/data/harness/claude_code/projects/p/s',
          relativePath: '',
          pathIndex: 1,
          state: 'missing',
          content: null,
          bytes: 0,
        }),
      ]);
      // The same session copied again, with a file more: the copied file is kept as it was.
      await h.store.transcripts.save(crId, [
        copy({ content: text('{"rewritten":true}') }),
        copy({
          sourcePath: '/data/harness/claude_code/projects/p/big',
          relativePath: 'big',
          pathIndex: 2,
          state: 'too_large',
          content: null,
          bytes: 99,
        }),
      ]);
      const rows = await h.store.transcripts.list(crId, { activityRecordId: attemptId });
      expect(rows.map((row) => [row.pathIndex, row.state, row.bytes])).toEqual([
        [0, 'copied', main.byteLength],
        [1, 'missing', 0],
        [2, 'too_large', 99],
      ]);
      expect(rows[0]?.digest).toMatch(/^[0-9a-f]{64}$/);
      expect(rows[1]?.digest).toBeNull();
      expect(await h.store.transcripts.list(crId, { agentSessionId: randomUUID() })).toEqual([]);
      const digest = rows[0]?.digest ?? '';
      expect(Buffer.from((await h.store.transcripts.content(crId, digest)) ?? []).toString()).toBe(
        '{"turn":1}\n',
      );
      // Another change request holds no copy of it.
      expect(await h.store.transcripts.content(other, digest)).toBeNull();
      expect(await h.store.transcripts.list(other)).toEqual([]);
      await expect(h.store.transcripts.save(MISSING, [copy({})])).rejects.toThrow();
    });

    // ---- A running step's interventions (one-cr-store 7.1) --------------------------------------
    // What Redis held with its compare-and-set scripts, held by the rules (`apply-interventions.ts`).

    it('interventions: a request and notes per slot; a retirement only of the named step-in; notes taken once', async () => {
      const crId = await h.seed();
      const slot = 'design--solution_architect/cycle-1';
      const write = (opId: string, change: CrChange) => applyAtHead(h.store, crId, opId, change);
      const slotOf = async () =>
        (await h.store.read(crId))?.view.interventions?.find((one) => one.stepKey === slot);
      await write('i1', {
        kind: 'interventionRequested',
        stepKey: slot,
        request: runRequest('old'),
      });
      await write('i2', {
        kind: 'interventionRequested',
        stepKey: slot,
        request: runRequest('new'),
      });
      await write('i3', { kind: 'runNoteLeft', stepKey: slot, note: runNote('n1') });
      await expect(
        write('i4', { kind: 'runNoteLeft', stepKey: slot, note: runNote('n1') }),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      // A delayed retirement of the older step-in leaves the newer request and its notes.
      await expect(
        write('i5', { kind: 'interventionRetired', stepKey: slot, stepInId: 'old' }),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      expect(await slotOf()).toEqual({
        stepKey: slot,
        request: runRequest('new'),
        notes: [runNote('n1')],
      });
      await write('i6', { kind: 'runNotesTaken', stepKey: slot, noteIds: ['n1'] });
      await expect(
        write('i7', { kind: 'runNotesTaken', stepKey: slot, noteIds: ['n1'] }),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      // A clear removes only what is as it was read: a note left since is kept.
      await write('i8', { kind: 'runNoteLeft', stepKey: slot, note: runNote('n2') });
      await write('i9', {
        kind: 'interventionsCleared',
        slots: [{ stepKey: slot, request: runRequest('new'), noteIds: [] }],
      });
      expect(await slotOf()).toEqual({ stepKey: slot, request: null, notes: [runNote('n2')] });
      await write('i10', {
        kind: 'interventionRequested',
        stepKey: slot,
        request: runRequest('last'),
      });
      await write('i11', { kind: 'interventionRetired', stepKey: slot, stepInId: 'last' });
      expect(await slotOf()).toBeUndefined();
    });

    // ---- Skipped plan steps (agent-cr-wait-note-and-step-handoff 3.2) -----------------------------
    // One entry per (plan phase, step), by the rules (`apply-skips.ts`).

    it('skips: one per plan phase and step; a second is refused; a withdrawal only of one there', async () => {
      const crId = await h.seed();
      const write = (opId: string, change: CrChange) => applyAtHead(h.store, crId, opId, change);
      await write('s1', { kind: 'stepSkipped', skip: stepSkip('S5') });
      await expect(
        write('s2', { kind: 'stepSkipped', skip: { ...stepSkip('S5'), reason: 'again' } }),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      await write('s3', { kind: 'stepSkipped', skip: { ...stepSkip('S2'), byName: 'Ops' } });
      expect((await h.store.read(crId))?.view.skips).toEqual([
        stepSkip('S5'),
        { ...stepSkip('S2'), byName: 'Ops' },
      ]);
      await write('s4', { kind: 'stepSkipWithdrawn', planPhaseId: 'P1', stepId: 'S5' });
      await expect(
        write('s5', { kind: 'stepSkipWithdrawn', planPhaseId: 'P1', stepId: 'S5' }),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      expect((await h.store.read(crId))?.view.skips).toEqual([
        { ...stepSkip('S2'), byName: 'Ops' },
      ]);
    });

    // ---- Run history and phases (one-cr-store 6.1, 6.2) ---------------------------------------
    // Each case is a constraint the folded tables held (`runs-phases.ts`, `attempt.ts`).

    it('run history: a run opens once per cause, numbered next, and is the current run', async () => {
      const crId = await h.seed();
      const placement = new CrStoreRecordPlacement(() => h.store);
      const history = new CrStoreRunHistory(() => h.store);
      const first = await placement.openRun({
        changeRequestId: crId,
        cause: { kind: 'start' },
        startedBy: 'ann',
      });
      expect(
        await placement.openRun({
          changeRequestId: crId,
          cause: { kind: 'start' },
          startedBy: 'ann',
        }),
      ).toEqual(first);
      const second = await placement.openRun({
        changeRequestId: crId,
        cause: { kind: 'restart', redoRequestId: REDO },
        startedBy: 'ann',
      });
      expect(second.number).toBe(2);
      expect((await history.currentRun(crId))?.id).toBe(second.id);
      expect((await history.runs(crId)).map((run) => [run.number, run.endReason])).toEqual([
        [1, 'restarted'],
        [2, null],
      ]);
      // `cr_runs` (change_request_id, number) unique and one `start` run per change request
      // (`cr_runs_one_start_per_cr`): `runOpened` refuses a number not next and a second start.
      const read = await h.store.read(crId);
      const fence = { generation: read?.generation ?? 0, version: read?.version ?? 0 };
      const opened = (number: number, reason: 'start' | 'restart'): CrChange => ({
        kind: 'runOpened',
        run: {
          id: `00000000-0000-4000-8000-00000000r${String(number).padStart(3, '0')}`,
          number,
          reason,
          redoRequestId: null,
          startedAt: AT,
          startedBy: null,
          endedAt: null,
          endReason: null,
          source: 'workflow',
          steps: [],
        },
        ends: { runId: second.id, at: AT },
      });
      await expect(
        h.store.apply(crId, { ...fence, opId: 'skip' }, opened(5, 'restart')),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      await expect(
        h.store.apply(crId, { ...fence, opId: 'start-again' }, opened(3, 'start')),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      // `change_requests (current_run_id, id) → cr_runs`: a stranded reset ends the run and clears
      // the current one; it never names a run the document does not hold.
      await placement.endRun({ changeRequestId: crId, reason: 'stranded_reset' });
      expect(await history.currentRun(crId)).toBeNull();
      expect(await h.store.index.runOwner({ runId: first.id })).toBe(crId);
    });

    it('runPlaced: one round per step and number, found by id; a round of a phase the document lacks is refused', async () => {
      const crId = await h.seed();
      const placement = new CrStoreRecordPlacement(() => h.store);
      const history = new CrStoreRunHistory(() => h.store);
      const run = await placement.openRun({
        changeRequestId: crId,
        cause: { kind: 'start' },
        startedBy: null,
      });
      const path = [designLevel()];
      const once = await placement.place({
        changeRequestId: crId,
        runNumber: 1,
        path,
        seat: { kind: 'single', key: 'main' },
        source: 'workflow',
      });
      const twice = await placement.place({
        changeRequestId: crId,
        runNumber: 1,
        path,
        seat: { kind: 'panel_member', key: 'm1' },
        source: 'workflow',
      });
      expect(twice.roundId).toBe(once.roundId);
      const [step] = await history.stepsOf(run.id);
      expect((await history.roundsOf(step?.id ?? '')).map((round) => round.id)).toEqual([
        once.roundId,
      ]);
      expect(await h.store.index.runOwner({ roundId: once.roundId })).toBe(crId);
      expect(await h.store.index.runOwner({ runStepId: step?.id ?? '' })).toBe(crId);
      // `step_rounds.phase_id → implementation_phases`.
      await expect(
        placement.place({
          changeRequestId: crId,
          runNumber: 1,
          path: [designLevel({ round: 2, phaseId: MISSING })],
          seat: { kind: 'single', key: 'main' },
          source: 'workflow',
        }),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      // A run the change request does not have.
      await expect(
        placement.place({
          changeRequestId: crId,
          runNumber: 9,
          path,
          seat: { kind: 'single', key: 'main' },
          source: 'workflow',
        }),
      ).rejects.toThrow(/has no run 9/);
    });

    it('redo removes the affected steps and gives the replacement a fresh round one', async () => {
      const crId = await h.seed();
      const placement = new CrStoreRecordPlacement(() => h.store);
      const redos = new CrStoreRedoRequests(() => h.store);
      await placement.openRun({ changeRequestId: crId, cause: { kind: 'start' }, startedBy: null });
      const place = (stepKey: string, round = 1) =>
        placement.place({
          changeRequestId: crId,
          runNumber: 1,
          path: [designLevel({ stepKey, round })],
          seat: { kind: 'single', key: 'main' },
          source: 'workflow',
        });
      const before = await place('requirements');
      const design = await place('design');
      await place('review', 1);
      await place('review', 2);
      const redo = await redos.create(redoInput(crId));
      await redos.stamp(redo.id, {
        appliedAt: new Date(AT),
        outcome: 'applied',
        clear: { prefixes: ['design', 'review'], recordIds: [] },
      });
      expect((await h.store.read(crId))?.view.runs?.[0]?.steps.map((step) => step.stepKey)).toEqual(
        ['requirements'],
      );
      expect((await place('requirements')).roundId).toBe(before.roundId);
      const replacement = await place('design');
      expect(replacement.roundId).not.toBe(design.roundId);
      await redos.stamp(redo.id, {
        appliedAt: new Date(AT),
        outcome: 'applied',
        clear: { prefixes: ['design', 'review'], recordIds: [] },
      });
      expect((await place('design')).roundId).toBe(replacement.roundId);
    });

    it('a clearing redo deletes the attempts of the rounds it removes, listed or not, refuses their retry and keeps the replacement', async () => {
      const crId = await h.seed();
      const placement = new CrStoreRecordPlacement(() => h.store);
      const redos = new CrStoreRedoRequests(() => h.store);
      const run = await placement.openRun({
        changeRequestId: crId,
        cause: { kind: 'start' },
        startedBy: null,
      });
      const place = (stepKey: string) =>
        placement.place({
          changeRequestId: crId,
          runNumber: 1,
          path: [designLevel({ stepKey, round: 1 })],
          seat: { kind: 'single', key: 'main' },
          source: 'workflow',
        });
      const attempt = (
        id: string,
        stepKey: string,
        roundId: string,
        retry = false,
      ): AttemptStart => ({
        id,
        changeRequestId: crId,
        phaseId: null,
        activityType: 'solution_architect',
        agentId: '00000000-0000-4000-8000-000000000010',
        attemptNumber: 1,
        inputData: {},
        correlationId: null,
        headAtStart: null,
        deploySha: null,
        taskQueue: null,
        startedAt: new Date(AT),
        placement: {
          runId: run.id,
          roundId,
          seatKind: 'single',
          seatKey: 'main',
          stepKey,
          run: 1,
          round: 1,
        },
        retry,
        placeOnRetry: false,
      });
      const KEPT = '00000000-0000-4000-8000-0000000b0001';
      const LATE = '00000000-0000-4000-8000-0000000b0002';
      const FRESH = '00000000-0000-4000-8000-0000000b0003';
      const requirements = await place('requirements');
      const design = await place('design');
      await h.store.attempts.start(attempt(KEPT, 'requirements', requirements.roundId));
      await h.store.attempts.start(attempt(LATE, 'design', design.roundId));
      const redo = await redos.create(redoInput(crId));
      const clear = { prefixes: ['design'], recordIds: [] };
      await redos.stamp(redo.id, { appliedAt: new Date(AT), outcome: 'applied', clear });

      expect(await h.store.attempts.get(LATE)).toBeNull();
      expect((await h.store.attempts.get(KEPT))?.id).toBe(KEPT);
      await expect(
        h.store.attempts.start(attempt(LATE, 'design', design.roundId, true)),
      ).rejects.toBeInstanceOf(AttemptStartRefusedError);
      expect(await h.store.attempts.get(LATE)).toBeNull();

      const replacement = await place('design');
      await h.store.attempts.start(attempt(FRESH, 'design', replacement.roundId));
      await redos.stamp(redo.id, { appliedAt: new Date(AT), outcome: 'applied', clear });
      expect((await h.store.attempts.get(FRESH))?.id).toBe(FRESH);
    });

    it('a clearing stamp of a redo that is no longer the latest marks it applied and clears nothing', async () => {
      const crId = await h.seed();
      const placement = new CrStoreRecordPlacement(() => h.store);
      const redos = new CrStoreRedoRequests(() => h.store);
      await placement.openRun({ changeRequestId: crId, cause: { kind: 'start' }, startedBy: null });
      await placement.place({
        changeRequestId: crId,
        runNumber: 1,
        path: [designLevel({ stepKey: 'design', round: 1 })],
        seat: { kind: 'single', key: 'main' },
        source: 'workflow',
      });
      const older = await redos.create(redoInput(crId));
      await redos.create(redoInput(crId));
      const stamped = await redos.stamp(older.id, {
        appliedAt: new Date(AT),
        outcome: 'applied',
        clear: { prefixes: ['design'], recordIds: [] },
      });
      expect(stamped).toMatchObject({ outcome: 'applied' });
      expect(stamped.appliedAt).not.toBeNull();
      expect((await h.store.read(crId))?.view.runs?.[0]?.steps.map((step) => step.stepKey)).toEqual(
        ['design'],
      );
    });

    it('runPlaced: a round a redo opened names a redo of the document (step_rounds → redo_requests)', async () => {
      const crId = await h.seed();
      const placement = new CrStoreRecordPlacement(() => h.store);
      const run = await placement.openRun({
        changeRequestId: crId,
        cause: { kind: 'start' },
        startedBy: null,
      });
      const redo = await new CrStoreRedoRequests(() => h.store).create(redoInput(crId));
      const fenceOf = async (opId: string) => {
        const read = await h.store.read(crId);
        return { generation: read?.generation ?? 0, version: read?.version ?? 0, opId };
      };
      const placed = (redoRequestId: string): CrChange => ({
        kind: 'runPlaced',
        runId: run.id,
        levels: [
          {
            stepId: '00000000-0000-4000-8000-0000000e0001',
            roundId: '00000000-0000-4000-8000-0000000e0002',
            stepKey: 'design',
            phaseNumber: null,
            stepIndex: 2,
            kind: 'gate_cycle',
            round: 1,
            openedBy: 'redo',
            redoRequestId,
            gateCycle: 1,
            phaseId: null,
          },
        ],
        source: 'workflow',
        at: AT,
      });
      await expect(
        h.store.apply(crId, await fenceOf('redo-missing'), placed(MISSING)),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      expect((await h.store.read(crId))?.view.runs?.[0]?.steps).toEqual([]);
      const applied = await h.store.apply(crId, await fenceOf('redo-known'), placed(redo.id));
      expect(applied.view.runs?.[0]?.steps[0]?.rounds[0]).toMatchObject({
        openedBy: 'redo',
        redoRequestId: redo.id,
      });
    });

    it('phases: the next generation of a number, in a run the document holds, archived and redone', async () => {
      // The snapshot's change notice a phase's status write bumps.
      registerCrChangeNotifier({ bump: () => Promise.resolve(1) });
      onTestFinished(() => {
        resetCrChangeNotifier();
      });
      const crId = await h.seed();
      const phases = new CrStorePhases(
        () => h.store,
        () => noRedo,
      );
      const one = await phases.create({ changeRequestId: crId, phaseNumber: 1, phaseName: 'a' });
      await phases.updateStatus(one.id, 'completed');
      await phases.recordCommit(one.id, 'sha-1', 'done');
      await phases.supersedeAll(crId);
      const again = await phases.create({ changeRequestId: crId, phaseNumber: 1, phaseName: 'b' });
      expect((await phases.findByCrId(crId)).map((phase) => phase.id)).toEqual([again.id]);
      expect(await phases.findById(one.id)).toMatchObject({
        status: 'completed',
        commitSha: 'sha-1',
      });
      expect(await h.store.index.phaseOwner(again.id)).toBe(crId);
      const read = await h.store.read(crId);
      expect(read?.view.phases?.map((phase) => phase.generation)).toEqual([1, 2]);
      const fence = { generation: read?.generation ?? 0, version: read?.version ?? 0 };
      const created = (generation: number, runId: string | null): CrChange => ({
        kind: 'phaseCreated',
        phase: {
          id: '00000000-0000-4000-8000-0000000p0003',
          phaseNumber: 1,
          phaseName: 'c',
          description: null,
          status: 'pending',
          commitSha: null,
          commitMessage: null,
          startedAt: null,
          completedAt: null,
          generation,
          supersededAt: null,
          runId,
          createdAt: AT,
          updatedAt: AT,
          changes: null,
        },
      });
      // (change_request_id, phase_number, generation) unique.
      await expect(
        h.store.apply(crId, { ...fence, opId: 'gen' }, created(2, null)),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      // `implementation_phases (run_id, change_request_id) → cr_runs`.
      await expect(
        h.store.apply(crId, { ...fence, opId: 'run' }, created(3, MISSING)),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      // A redo's reset of an archived phase is refused; archiving wins over a reset.
      await expect(
        h.store.apply(
          crId,
          { ...fence, opId: 'redo' },
          { kind: 'phasesRedone', superseded: [], reset: [one.id], at: AT },
        ),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      await expect(phases.updateStatus(MISSING, 'completed')).rejects.toBeInstanceOf(
        PhaseNotFoundError,
      );
    });

    it('attempts.start places only in the document’s runs, rounds and phases', async () => {
      const crId = await h.seed();
      const placement = new CrStoreRecordPlacement(() => h.store);
      const run = await placement.openRun({
        changeRequestId: crId,
        cause: { kind: 'start' },
        startedBy: null,
      });
      const placed = await placement.place({
        changeRequestId: crId,
        runNumber: 1,
        path: [designLevel()],
        seat: { kind: 'single', key: 'main' },
        source: 'workflow',
      });
      const start = (over: Partial<AttemptStart>): AttemptStart => ({
        id: '00000000-0000-4000-8000-0000000a0001',
        changeRequestId: crId,
        phaseId: null,
        activityType: 'solution_architect',
        agentId: '00000000-0000-4000-8000-000000000010',
        attemptNumber: 1,
        inputData: {},
        correlationId: null,
        headAtStart: null,
        deploySha: null,
        taskQueue: null,
        startedAt: new Date(AT),
        placement: null,
        retry: false,
        placeOnRetry: false,
        ...over,
      });
      const link = {
        runId: run.id,
        roundId: placed.roundId,
        seatKind: 'single' as const,
        seatKey: 'main',
        stepKey: 'design',
        run: 1,
        round: 1,
      };
      // `activity_records.phase_id → implementation_phases`.
      await expect(h.store.attempts.start(start({ phaseId: MISSING }))).rejects.toBeInstanceOf(
        AttemptStartRefusedError,
      );
      // `(run_id, change_request_id) → cr_runs`: another change request's run.
      await expect(
        h.store.attempts.start(start({ placement: { ...link, runId: MISSING } })),
      ).rejects.toBeInstanceOf(AttemptStartRefusedError);
      // `(round_id, run_id) → step_rounds`: a round that is not in the run.
      await expect(
        h.store.attempts.start(start({ placement: { ...link, roundId: MISSING } })),
      ).rejects.toBeInstanceOf(AttemptStartRefusedError);
      // The link must be the round's own.
      await expect(
        h.store.attempts.start(start({ placement: { ...link, round: 2 } })),
      ).rejects.toBeInstanceOf(AttemptStartRefusedError);
    });

    it('a seed’s run history is restored only into a change request with no run', async () => {
      const crId = await h.seed();
      const placement = new CrStoreRecordPlacement(() => h.store);
      await placement.openRun({ changeRequestId: crId, cause: { kind: 'start' }, startedBy: null });
      const read = await h.store.read(crId);
      await expect(
        h.store.apply(
          crId,
          { generation: read?.generation ?? 0, version: read?.version ?? 0, opId: 'restore' },
          {
            kind: 'runsRestored',
            runs: read?.view.runs ?? [],
            currentRunId: read?.view.currentRunId ?? null,
          },
        ),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
    });

    // ── Phase 8: the workflow's progress (`doc.progress`) ──────────────────────────────────────
    // A change request is born with its draft's progress; every later revision is a progress
    // change under the document's fence, appending `cr.state.changed` as the projection did.
    const draftOf = async (crId: string): Promise<CrProgressState> => {
      const state = (await h.store.read(crId))?.view.progress?.state;
      if (state === undefined) throw new Error('no draft progress');
      return state;
    };
    it('progress: born with the draft; the workflow’s ops move it on, with its state event', async () => {
      const crId = await h.seed();
      const draft = await draftOf(crId);
      expect(draft).toMatchObject({ crId, generation: 0, seq: 0, lifecycle: { kind: 'draft' } });
      const read = await h.store.read(crId);
      const next = activeOf(draft);
      const applied = await h.store.applyChanges(
        crId,
        { generation: 0, version: read?.version ?? 0, opId: 'progress:1' },
        [advanced(draft, next)],
      );
      expect(applied.view.progress).toEqual({ state: next, updatedAt: AT });
      expect(applied.events?.map((event) => event.type)).toEqual(['cr.state.changed']);
      const eventId = `cr:${crId}:generation:0:seq:1`;
      expect(await h.events(crId)).toContain(eventId);
      expect((await h.store.progressOf([crId, MISSING])).get(crId)).toMatchObject({
        progress: { state: next },
        generation: 0,
        version: applied.version,
      });
      expect((await h.store.progressOf([MISSING])).size).toBe(0);
    });

    it('progress: a repeat is its receipt whatever it is stamped with, its event found again', async () => {
      const crId = await h.seed();
      const draft = await draftOf(crId);
      const read = await h.store.read(crId);
      const fence = { generation: 0, version: read?.version ?? 0, opId: 'progress:1' };
      const first = await h.store.applyChanges(crId, fence, [advanced(draft, activeOf(draft))]);
      const again = await h.store.applyChanges(crId, fence, [
        advanced(draft, activeOf(draft), '2026-11-10T10:00:00.000Z'),
      ]);
      expect(again).toMatchObject({ outcome: 'repeated', version: first.version });
      expect(again.events?.map((event) => event.eventId)).toEqual([
        `cr:${crId}:generation:0:seq:1`,
      ]);
      expect(await h.outbox(crId)).toHaveLength((await h.outbox(crId)).length);
    });

    it('progress: ops taken from a progress the document has left are stale, nothing written', async () => {
      const crId = await h.seed();
      const draft = await draftOf(crId);
      await applyAtHead(h.store, crId, 'progress:1', advanced(draft, activeOf(draft)));
      const before = await h.store.read(crId);
      await expect(
        applyAtHead(h.store, crId, 'progress:late', advanced(draft, activeOf(draft))),
      ).rejects.toBeInstanceOf(CrProgressStaleError);
      expect(await h.store.read(crId)).toEqual(before);
    });

    it('progress: an older or same-identity revision written whole is refused', async () => {
      const crId = await h.seed();
      const draft = await draftOf(crId);
      await applyAtHead(h.store, crId, 'progress:2', written({ ...activeOf(draft), seq: 2 }));
      await expect(
        applyAtHead(h.store, crId, 'progress:1', written(activeOf(draft))),
      ).rejects.toBeInstanceOf(CrProgressStaleError);
      await expect(
        applyAtHead(
          h.store,
          crId,
          'progress:2-again',
          written({ ...activeOf(draft), seq: 2, control: { ...draft.control, paused: false } }),
        ),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
    });

    it('progress: a delayed write of the generation recovery left is refused for good', async () => {
      const crId = await h.seed();
      const draft = await draftOf(crId);
      const read = await h.store.read(crId);
      await h.store.apply(
        crId,
        { generation: 0, version: read?.version ?? 0, opId: 'recover-1' },
        restart(1),
      );
      await expect(
        h.store.applyChanges(
          crId,
          { generation: 0, version: (read?.version ?? 0) + 1, opId: 'progress:1' },
          [advanced(draft, activeOf(draft))],
        ),
      ).rejects.toBeInstanceOf(CrGenerationMismatchError);
    });

    it('a decision’s changes in one write: each its own version and receipt; a refused one writes none', async () => {
      const crId = await h.seed();
      const draft = await draftOf(crId);
      const active = activeOf(draft);
      await applyAtHead(h.store, crId, 'progress:1', advanced(draft, active));
      const read = await h.store.read(crId);
      const version = read?.version ?? 0;
      const reserved = { ...structuredClone(active), generation: 1, seq: 0 };
      const restartChanges: CrChange[] = [
        restart(1),
        { kind: 'progressWritten', mode: 'restart', state: reserved, at: AT, correlationId: 'c' },
      ];
      // A refused second change (a restart reserving a sequence past zero) leaves nothing.
      await expect(
        h.store.applyChanges(crId, { generation: 0, version, opId: 'recovery:bad' }, [
          restart(1),
          {
            kind: 'progressWritten',
            mode: 'restart',
            state: { ...reserved, seq: 3 },
            at: AT,
            correlationId: 'c',
          },
        ]),
      ).rejects.toBeInstanceOf(CrChangeRefusedError);
      expect(await h.store.read(crId)).toEqual(read);
      const applied = await h.store.applyChanges(
        crId,
        { generation: 0, version, opId: 'recovery:1' },
        restartChanges,
      );
      expect(applied).toMatchObject({
        generation: 1,
        version: version + 2,
        appliedAt: version + 1,
      });
      expect(applied.view.progress?.state).toEqual(reserved);
      expect((await h.outbox(crId)).slice(-2)).toEqual([
        { version: version + 1, opId: 'recovery:1' },
        { version: version + 2, opId: 'recovery:1#2' },
      ]);
      // The lost reply: the whole write is its receipt.
      expect(
        await h.store.applyChanges(
          crId,
          { generation: 0, version, opId: 'recovery:1' },
          restartChanges,
        ),
      ).toMatchObject({ outcome: 'repeated', generation: 1, version: version + 2 });
    });
  });
}

// A document revision's export entry (9.1), for the outbox cases.
const exportEntry = (revisionId: string, activityRecordId: string | null): CrExportEntry => ({
  kind: 'documentWritten',
  path: `_rogo/change-requests/CR-1-x/steps/s/cycle-1/${revisionId}.md`,
  revisionId,
  digest: `digest-${revisionId}`,
  activityRecordId,
});

const REDO = '00000000-0000-4000-8000-0000000000aa';
const AT = '2026-11-10T09:00:00.000Z';

// Phase 8: the workflow's ops between two progresses, a progress moved on, a whole revision.
const advanced = (prior: CrProgressState, next: CrProgressState, stamp = AT): CrChange => ({
  kind: 'progressAdvanced',
  from: { generation: prior.generation, seq: prior.seq },
  ops: progressOps(prior, next) as { path: string[]; value?: unknown }[],
  at: stamp,
  correlationId: 'corr',
});
const activeOf = (prior: CrProgressState): CrProgressState => ({
  ...structuredClone(prior),
  seq: prior.seq + 1,
  lifecycle: { kind: 'active' },
});

const written = (state: CrProgressState): CrChange => ({
  kind: 'progressWritten',
  mode: 'project',
  state,
  at: AT,
  correlationId: 'corr',
});

function designLevel(over: Partial<RoundPathLevel> = {}): RoundPathLevel {
  return {
    stepKey: 'design',
    phaseNumber: null,
    stepIndex: 2,
    kind: 'gate_cycle',
    round: 1,
    gateCycle: 1,
    phaseId: null,
    ...over,
  };
}

// The phases cases make no redo: a redo's effects are the redo contract's.
const noRedo: IRedoPhaseEffectsWriter = {
  apply: () => Promise.reject(new Error('no redo in the CR store contract')),
};
