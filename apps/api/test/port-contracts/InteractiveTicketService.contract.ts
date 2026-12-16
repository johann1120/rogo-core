// The IInteractiveTicketService port CONTRACT (architecture-review Phase 9):
// the semantic cases every adapter must satisfy, run once against the fake
// (in `pnpm check`, test/port-contracts/*.fake.spec.ts) and once against the
// Prisma adapter on the e2e database (in `check:all`,
// test/e2e/*.contract.e2e.spec.ts). A fake that passes while Prisma fails is
// a red gate here, not a rig surprise.
//
// What the contract pins: slot lookups are PENDING-only and keyed on
// stepKey; one pending ticket per slot (TicketSlotOccupiedError); resolve is
// compare-and-set; cancelPending scopes to a CR or to one slot and never
// touches resolved rows.
//
// The Prisma adapter's `create` needs a real change_requests row, so the
// factory hands back `seedCr()`: a fresh CR id plus the AgentContext fields
// `create` denormalizes from.

import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import type { TicketSlot } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import type { IInteractiveTicketService } from '../../src/agent-execution/core/ports/InteractiveTicketService.port.js';
import {
  InteractiveTicketNotFoundError,
  TicketSlotOccupiedError,
} from '../../src/shared/core/domain/errors.js';

export interface SeededCr {
  changeRequestId: string;
  context: AgentContext;
}

export interface InteractiveTicketContractHarness {
  port: IInteractiveTicketService;
  seedCr(): Promise<SeededCr>;
  // An activity record of the CR with this status, for the cases where a
  // cancel closes the ticket's record (a spent session cap); its id.
  seedRecord(cr: SeededCr, status: string): Promise<string>;
  recordOf(id: string): Promise<{ status: string; errorMessage: string | null } | null>;
  reset(): Promise<void>;
  teardown?(): Promise<void>;
}

// The AgentContext `create` reads its denormalized fields from. Only the
// identity fields matter to the port; the rest is the shape's ballast.
export function contextFor(changeRequestId: string, crNumber: number): AgentContext {
  return {
    correlationId: `corr-${changeRequestId}`,
    activityType: 'cr_reviewer',
    activityRecordId: randomUUID(),
    changeRequestId,
    changeRequestNumber: crNumber,
    changeRequestTitle: 'port-contract: IInteractiveTicketService',
    changeRequestSlug: `port-contract-${String(crNumber)}`,
    changeRequestBranch: `feature/cr-${String(crNumber)}-port-contract`,
    repositoryId: randomUUID(),
    repositoryName: 'sample-repo',
    worktreePath: `/nonexistent/worktrees/cr-${changeRequestId}`,
    crDocsDir: `/nonexistent/worktrees/cr-${changeRequestId}/_rogo/change-requests/CR-${String(crNumber)}`,
    stepKey: 'step-review/cycle-1',
    activityRole: 'reviewer',
    activityOutputShape: 'verdict',
    structuredContract: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: {
      id: 'agent-human',
      name: 'human',
      type: 'human',
      mode: null,
      harness: 'none',
      effort: null,
      model: null,
      modelEntryId: null,
      fallbackEntryIds: [],
      maxTurns: null,
      maxBudgetUsd: null,
      taskBudgetTokens: null,
      permissionMode: null,
      authMode: null,
      contextWindow: null,
      parameters: {},
    },
  };
}

function slotOf(cr: SeededCr, over: Partial<TicketSlot> = {}): TicketSlot {
  return {
    changeRequestId: cr.changeRequestId,
    phaseId: null,
    activityType: cr.context.activityType,
    stepKey: cr.context.stepKey,
    ...over,
  };
}

const byId = (x: string, y: string): number => x.localeCompare(y);

export function describePortContract(
  name: string,
  factory: () => Promise<InteractiveTicketContractHarness>,
): void {
  describe(`IInteractiveTicketService contract — ${name}`, () => {
    let h: InteractiveTicketContractHarness;

    beforeAll(async () => {
      h = await factory();
    });

    afterEach(async () => {
      await h.reset();
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    async function open(cr: SeededCr, slot: TicketSlot, activityRecordId: string = randomUUID()) {
      return h.port.create({
        slot,
        activityRecordId,
        kind: 'human',
        context: { ...cr.context, activityType: slot.activityType, stepKey: slot.stepKey },
        promptSeed: null,
        priorComments: [],
      });
    }

    it('create opens a pending ticket carrying the slot, including its stepKey', async () => {
      const cr = await h.seedCr();
      const slot = slotOf(cr);
      const created = await open(cr, slot);
      expect(created).toMatchObject({ ...slot, status: 'pending', outcome: null });
      await expect(h.port.findById(created.id)).resolves.toMatchObject({ id: created.id, ...slot });
    });

    // vscode-producer-steps Phase 4 — assignment is per ACTIVITY, never per
    // person, so a parked step belongs to whoever opens it first.
    it('claim is first-open-wins: a second claimer learns whose the step is', async () => {
      const cr = await h.seedCr();
      const created = await open(cr, slotOf(cr));
      expect(created.assigneeUserId).toBeNull();

      const first = await h.port.claim(created.id, 'alice');
      expect(first?.assigneeUserId).toBe('alice');
      // Not an error and not an overwrite — the row simply still says alice.
      const second = await h.port.claim(created.id, 'bob');
      expect(second?.assigneeUserId).toBe('alice');
      await expect(h.port.findById(created.id)).resolves.toMatchObject({
        assigneeUserId: 'alice',
      });
    });

    it('claim never touches a ticket that is no longer pending', async () => {
      const cr = await h.seedCr();
      const created = await open(cr, slotOf(cr));
      await h.port.resolve(created.id, { outcome: 'completed', resolvedByUserId: null });
      const claimed = await h.port.claim(created.id, 'alice');
      expect(claimed?.assigneeUserId).toBeNull();
    });

    it('findPendingForSlot matches the exact slot — a different stepKey is a different slot', async () => {
      const cr = await h.seedCr();
      const cycle1 = slotOf(cr, { stepKey: 'step-review/cycle-1' });
      const created = await open(cr, cycle1);
      await expect(h.port.findPendingForSlot(cycle1)).resolves.toMatchObject({ id: created.id });
      await expect(
        h.port.findPendingForSlot(slotOf(cr, { stepKey: 'step-review/cycle-2' })),
      ).resolves.toBeNull();
      await expect(
        h.port.findPendingForSlot(slotOf(cr, { activityType: 'other' })),
      ).resolves.toBeNull();
    });

    it('findPendingForSlot never returns a resolved or a cancelled ticket', async () => {
      const cr = await h.seedCr();
      const slot = slotOf(cr);
      const first = await open(cr, slot);
      await h.port.resolve(first.id, { outcome: 'approved', resolvedByUserId: 'alice' });
      await expect(h.port.findPendingForSlot(slot)).resolves.toBeNull();

      const second = await open(cr, slot);
      await h.port.cancel(second.id, 'redo');
      await expect(h.port.findPendingForSlot(slot)).resolves.toBeNull();

      const third = await open(cr, slot);
      await expect(h.port.findPendingForSlot(slot)).resolves.toMatchObject({ id: third.id });
    });

    it('create refuses a slot that already has a pending ticket (TicketSlotOccupiedError)', async () => {
      const cr = await h.seedCr();
      const slot = slotOf(cr);
      const first = await open(cr, slot);
      await expect(open(cr, slot)).rejects.toBeInstanceOf(TicketSlotOccupiedError);
      // The first is untouched and still the live one.
      await expect(h.port.findPendingForSlot(slot)).resolves.toMatchObject({
        id: first.id,
        status: 'pending',
      });
      // A sibling slot is not affected by the collision.
      const cycle2 = slotOf(cr, { stepKey: 'step-review/cycle-2' });
      await expect(open(cr, cycle2)).resolves.toMatchObject({ status: 'pending' });
    });

    it('resolve is compare-and-set: the first resolve wins, the second returns null and changes nothing', async () => {
      const cr = await h.seedCr();
      const created = await open(cr, slotOf(cr));

      const first = await h.port.resolve(created.id, {
        outcome: 'rejected',
        comments: 'add tests',
        resolvedByUserId: 'alice',
      });
      expect(first).toMatchObject({
        id: created.id,
        status: 'resolved',
        outcome: 'rejected',
        comments: 'add tests',
        resolvedByUserId: 'alice',
      });
      expect(first?.resolvedAt).toBeInstanceOf(Date);

      const second = await h.port.resolve(created.id, {
        outcome: 'approved',
        comments: 'lgtm',
        resolvedByUserId: 'bob',
      });
      expect(second).toBeNull();

      await expect(h.port.findById(created.id)).resolves.toMatchObject({
        status: 'resolved',
        outcome: 'rejected',
        comments: 'add tests',
        resolvedByUserId: 'alice',
      });
    });

    it('resolve of a cancelled ticket returns null; of an unknown id throws InteractiveTicketNotFoundError', async () => {
      const cr = await h.seedCr();
      const created = await open(cr, slotOf(cr));
      await h.port.cancel(created.id, 'gone');
      await expect(
        h.port.resolve(created.id, { outcome: 'approved', resolvedByUserId: null }),
      ).resolves.toBeNull();
      await expect(h.port.findById(created.id)).resolves.toMatchObject({
        status: 'cancelled',
        comments: 'gone',
      });
      await expect(
        h.port.resolve(randomUUID(), { outcome: 'approved', resolvedByUserId: null }),
      ).rejects.toBeInstanceOf(InteractiveTicketNotFoundError);
    });

    it('cancelPending(cr) cancels every pending ticket of that CR and returns them; other CRs and resolved rows stay', async () => {
      const cr = await h.seedCr();
      const other = await h.seedCr();
      const a = await open(cr, slotOf(cr, { stepKey: 'step-review/cycle-1' }));
      const b = await open(
        cr,
        slotOf(cr, { activityType: 'design_review', stepKey: 'step-design/cycle-1' }),
      );
      const done = await open(cr, slotOf(cr, { stepKey: 'step-review/cycle-0' }));
      await h.port.resolve(done.id, { outcome: 'approved', resolvedByUserId: null });
      const foreign = await open(other, slotOf(other));

      const cancelled = await h.port.cancelPending(cr.changeRequestId, 'redo from design');

      expect(cancelled.map((t) => t.id).toSorted(byId)).toEqual([a.id, b.id].toSorted(byId));
      for (const t of cancelled) {
        expect(t).toMatchObject({ status: 'cancelled', comments: 'redo from design' });
      }
      await expect(h.port.findById(a.id)).resolves.toMatchObject({ status: 'cancelled' });
      await expect(h.port.findById(b.id)).resolves.toMatchObject({ status: 'cancelled' });
      await expect(h.port.findById(done.id)).resolves.toMatchObject({
        status: 'resolved',
        outcome: 'approved',
      });
      await expect(h.port.findById(foreign.id)).resolves.toMatchObject({ status: 'pending' });

      // Idempotent: nothing pending is left, so nothing is returned.
      await expect(h.port.cancelPending(cr.changeRequestId, 'again')).resolves.toEqual([]);
      await expect(h.port.findById(a.id)).resolves.toMatchObject({ comments: 'redo from design' });
    });

    it('cancelPending(cr, reason, slot) cancels only that slot; other slots stay pending', async () => {
      const cr = await h.seedCr();
      const target = slotOf(cr, { stepKey: 'step-review/cycle-1' });
      const sibling = slotOf(cr, { stepKey: 'step-review/cycle-2' });
      const t = await open(cr, target);
      const s = await open(cr, sibling);

      const cancelled = await h.port.cancelPending(cr.changeRequestId, 'superseded', target);

      expect(cancelled.map((x) => x.id)).toEqual([t.id]);
      await expect(h.port.findById(t.id)).resolves.toMatchObject({ status: 'cancelled' });
      await expect(h.port.findById(s.id)).resolves.toMatchObject({ status: 'pending' });
      await expect(h.port.findPendingForSlot(sibling)).resolves.toMatchObject({ id: s.id });
      await expect(h.port.cancelPending(cr.changeRequestId, 'again', target)).resolves.toEqual([]);
    });

    // failures-always-visible 1.2 — a spent session cap parks the step with its
    // record still `waiting`; the slot cancel closes it `blocked`, with why.
    it('a capped slot cancel closes its waiting record blocked with the reason', async () => {
      const cr = await h.seedCr();
      const recordId = await h.seedRecord(cr, 'waiting');
      const slot = slotOf(cr);
      await open(cr, slot, recordId);

      const reason = 'session capped (3 sessions of 3 used)';
      await h.port.cancelPending(cr.changeRequestId, reason, slot);

      await expect(h.recordOf(recordId)).resolves.toEqual({
        status: 'blocked',
        errorMessage: reason,
      });
    });

    it('a capped cancel leaves a record that already closed alone', async () => {
      const cr = await h.seedCr();
      const recordId = await h.seedRecord(cr, 'success');
      const slot = slotOf(cr);
      await open(cr, slot, recordId);

      await h.port.cancelPending(cr.changeRequestId, 'session capped (spent)', slot);

      await expect(h.recordOf(recordId)).resolves.toEqual({
        status: 'success',
        errorMessage: null,
      });
    });

    it('a redo or terminal cancel leaves the waiting records alone', async () => {
      const cr = await h.seedCr();
      const redone = await h.seedRecord(cr, 'waiting');
      const ended = await h.seedRecord(cr, 'waiting');
      const slot = slotOf(cr);
      await open(cr, slot, redone);
      await h.port.cancelPending(cr.changeRequestId, 'redo from design', slot);
      await open(cr, slotOf(cr, { stepKey: 'step-review/cycle-2' }), ended);
      // A terminal cancel names no slot, whatever its reason says.
      await h.port.cancelPending(cr.changeRequestId, 'session capped (cr cancelled)');

      await expect(h.recordOf(redone)).resolves.toEqual({ status: 'waiting', errorMessage: null });
      await expect(h.recordOf(ended)).resolves.toEqual({ status: 'waiting', errorMessage: null });
    });

    it('listPendingForCr returns only the pending rows of that CR', async () => {
      const cr = await h.seedCr();
      const other = await h.seedCr();
      const pending = await open(cr, slotOf(cr, { stepKey: 'step-review/cycle-2' }));
      const resolved = await open(cr, slotOf(cr, { stepKey: 'step-review/cycle-1' }));
      await h.port.resolve(resolved.id, { outcome: 'approved', resolvedByUserId: null });
      const cancelled = await open(cr, slotOf(cr, { stepKey: 'step-review/cycle-0' }));
      await h.port.cancel(cancelled.id, 'x');
      await open(other, slotOf(other));

      const rows = await h.port.listPendingForCr(cr.changeRequestId);

      expect(rows.map((r) => r.id)).toEqual([pending.id]);
      expect(rows[0]?.status).toBe('pending');
    });
  });
}
