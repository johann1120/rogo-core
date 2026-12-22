// The ChangeRequestGateway port CONTRACT (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4c): what every implementation of the CR workflow's published port
// keeps, whoever consumes it. Run against the fake (FakeChangeRequestGateway,
// what a consumer's unit spec uses) and against the implementation over the
// CR side's fakes (test/integration/change-request-gateway.int.spec.ts).
// Stage 4, 9b adds what a rework of an Epic's plan asks of it: `restateDraft`
// and `cancelDraft`, a draft nobody started only.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { nullRequestIntakePayload } from '../../src/change-requests/core/activities/request-intake/null-payload.js';
import type {
  ChangeRequestGateway,
  CreateWithIntakeInput,
  RestateDraftInput,
} from '../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import { person } from '../../src/shared/core/domain/actor.js';
import { AlreadyStartedError } from '../../src/shared/core/domain/errors.js';
import { EVERYONE } from '../_helpers/tool-call.js';

const byText = (a: string, b: string): number => a.localeCompare(b);

export interface ChangeRequestGatewayContractHarness {
  gateway: ChangeRequestGateway;
  // A repository the gateway may create CRs in, and the name a summary gives it.
  repositoryId: string;
  repositoryName: string;
  // Another one, for "limited to the repositories given".
  otherRepositoryId: string;
  // A person's ticket opens on the CR, as a step that waits on one opens it.
  openTicket(changeRequestId: string): Promise<void>;
  // The CR completes, whatever it was doing — a leftover ticket stays pending.
  complete(changeRequestId: string): Promise<void>;
  teardown?(): Promise<void>;
}

// What a rework restates a draft with (stage 4, 9b).
function restatement(overrides: Partial<RestateDraftInput> = {}): RestateDraftInput {
  return {
    title: 'Refund card payments',
    requirements: 'A card payment is refunded to the card it was paid with.',
    kind: 'bug',
    areaIds: ['refunds'],
    intakeResult: nullRequestIntakePayload('full'),
    briefSha: 'b'.repeat(40),
    ...overrides,
  };
}

export function describeChangeRequestGatewayContract(
  name: string,
  setup: () => Promise<ChangeRequestGatewayContractHarness>,
): void {
  describe(`ChangeRequestGateway contract — ${name}`, () => {
    let h: ChangeRequestGatewayContractHarness;

    beforeEach(async () => {
      h = await setup();
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    function input(overrides: Partial<CreateWithIntakeInput> = {}): CreateWithIntakeInput {
      return {
        repositoryId: h.repositoryId,
        title: 'Record payments against invoices',
        requirements: 'Payments are recorded against the invoice they settle.',
        areaIds: [],
        intakeResult: nullRequestIntakePayload('minimal'),
        origin: { feature: 'cr-intake', id: randomUUID(), key: 'C1' },
        createdBy: 'tester',
        ...overrides,
      };
    }

    it('creates a CR from an intake result, numbered in its repository', async () => {
      const created = await h.gateway.createWithIntake(input());

      expect(created.created).toBe(true);
      expect(created.repositoryId).toBe(h.repositoryId);
      expect(created.number).toBeGreaterThan(0);
      const [summary] = await h.gateway.summaries([created.id], EVERYONE);
      expect(summary).toMatchObject({
        id: created.id,
        number: created.number,
        displayNumber: `CR-${String(created.number)}`,
        repositoryId: h.repositoryId,
        title: 'Record payments against invoices',
        status: 'draft',
        state: 'queued',
        waitingForYou: false,
        prUrl: null,
        completedAt: null,
      });
    });

    it('says a CR waits for you while a ticket is open on it', async () => {
      const created = await h.gateway.createWithIntake(input());
      await h.openTicket(created.id);

      const [summary] = await h.gateway.summaries([created.id], EVERYONE);

      expect(summary).toMatchObject({
        state: 'yours',
        waitingForYou: true,
        repositoryName: h.repositoryName,
      });
    });

    it('says a closed CR with a pending ticket is not waiting', async () => {
      const created = await h.gateway.createWithIntake(input());
      await h.openTicket(created.id);
      await h.complete(created.id);

      const [summary] = await h.gateway.summaries([created.id], EVERYONE);

      expect(summary).toMatchObject({ status: 'completed', state: 'done', waitingForYou: false });
      expect(summary?.completedAt).not.toBeNull();
    });

    it('returns the first CR when the same origin creates again', async () => {
      const origin = { feature: 'cr-intake', id: randomUUID(), key: 'C1' };
      const first = await h.gateway.createWithIntake(input({ origin }));
      const second = await h.gateway.createWithIntake(input({ origin }));

      expect(second).toEqual({ ...first, created: false });
    });

    it('makes one CR when the same origin creates twice at once', async () => {
      const origin = { feature: 'cr-intake', id: randomUUID(), key: 'C2' };
      const both = await Promise.all([
        h.gateway.createWithIntake(input({ origin })),
        h.gateway.createWithIntake(input({ origin })),
      ]);

      expect(new Set(both.map((c) => c.id)).size).toBe(1);
      expect(both.filter((c) => c.created)).toHaveLength(1);
    });

    it('tells the keys of one origin apart', async () => {
      const id = randomUUID();
      const c1 = await h.gateway.createWithIntake(
        input({ origin: { feature: 'cr-intake', id, key: 'C1' } }),
      );
      const c2 = await h.gateway.createWithIntake(
        input({ origin: { feature: 'cr-intake', id, key: 'C2' } }),
      );

      expect(c1.id).not.toBe(c2.id);
      expect(c2.number).toBeGreaterThan(c1.number);
    });

    it('reads summaries in one call and leaves out a CR that does not exist', async () => {
      const a = await h.gateway.createWithIntake(input());
      const b = await h.gateway.createWithIntake(input({ title: 'Refund a payment' }));

      const summaries = await h.gateway.summaries([a.id, randomUUID(), b.id], EVERYONE);

      expect(summaries.map((s) => s.id).toSorted(byText)).toEqual([a.id, b.id].toSorted(byText));
      expect(await h.gateway.summaries([], EVERYONE)).toEqual([]);
    });

    it('searches by number and by a word of the title, only in the repositories given', async () => {
      const refund = await h.gateway.createWithIntake(input({ title: 'Refund a settled payment' }));
      await h.gateway.createWithIntake(
        input({ repositoryId: h.otherRepositoryId, title: 'Refund elsewhere' }),
      );

      const byNumber = await h.gateway.search(
        {
          repositoryIds: [h.repositoryId],
          q: `CR-${String(refund.number)}`,
          limit: 10,
        },
        EVERYONE,
      );
      expect(byNumber.map((s) => s.id)).toEqual([refund.id]);

      const byWord = await h.gateway.search(
        {
          repositoryIds: [h.repositoryId],
          q: 'Refund',
          limit: 10,
        },
        EVERYONE,
      );
      expect(byWord.map((s) => s.id)).toContain(refund.id);
      expect(byWord.every((s) => s.repositoryId === h.repositoryId)).toBe(true);
    });

    it('starts a CR it made', async () => {
      const created = await h.gateway.createWithIntake(input());

      const started = await h.gateway.start(created.id, { by: person('contract') });

      // The status is the workflow's to move once it runs, not the port's.
      expect(started.workflowId).toContain(created.id);
      expect(started.correlationId).not.toBe('');
    });

    // ── a rework of an Epic's plan (stage 4, 9b) ──────────────────────────

    it('restates a draft nobody started: its title and brief rewritten, its origin kept', async () => {
      const origin = { feature: 'cr-intake', id: randomUUID(), key: 'C2' };
      const created = await h.gateway.createWithIntake(input({ origin }));

      await h.gateway.restateDraft(created.id, restatement());

      const [summary] = await h.gateway.summaries([created.id], EVERYONE);
      expect(summary).toMatchObject({
        id: created.id,
        number: created.number,
        repositoryId: h.repositoryId,
        title: 'Refund card payments',
        status: 'draft',
        startedBy: null,
      });
      const briefs = await h.gateway.briefs([created.id], EVERYONE);
      expect(briefs.get(created.id)?.requirements).toBe(
        'A card payment is refunded to the card it was paid with.',
      );
      // Still the first intake's: its origin makes it again as it is.
      expect(await h.gateway.createWithIntake(input({ origin }))).toEqual({
        ...created,
        created: false,
      });
      // A restated draft starts as any draft does.
      await h.gateway.start(created.id, { by: person('contract') });
    });

    it('refuses to restate a draft someone started, and writes nothing', async () => {
      const created = await h.gateway.createWithIntake(input());
      await h.gateway.start(created.id, { by: person('contract') });

      await expect(h.gateway.restateDraft(created.id, restatement())).rejects.toBeInstanceOf(
        AlreadyStartedError,
      );
      const [summary] = await h.gateway.summaries([created.id], EVERYONE);
      expect(summary?.title).toBe('Record payments against invoices');
    });

    it('refuses to restate a change request that is no longer a draft', async () => {
      const created = await h.gateway.createWithIntake(input());
      await h.complete(created.id);

      await expect(h.gateway.restateDraft(created.id, restatement())).rejects.toBeInstanceOf(
        AlreadyStartedError,
      );
      const [summary] = await h.gateway.summaries([created.id], EVERYONE);
      expect(summary).toMatchObject({
        title: 'Record payments against invoices',
        status: 'completed',
      });
    });

    it('cancels a draft nobody started; refuses one someone started', async () => {
      const draft = await h.gateway.createWithIntake(input());
      const started = await h.gateway.createWithIntake(input());
      await h.gateway.start(started.id, { by: person('contract') });

      await h.gateway.cancelDraft(draft.id, 'Dropped by the rework of E-3');
      await expect(
        h.gateway.cancelDraft(started.id, 'Dropped by the rework of E-3'),
      ).rejects.toBeInstanceOf(AlreadyStartedError);

      const summaries = new Map(
        (await h.gateway.summaries([draft.id, started.id], EVERYONE)).map((s) => [s.id, s]),
      );
      expect(summaries.get(draft.id)).toMatchObject({ status: 'cancelled', state: null });
      expect(summaries.get(started.id)?.status).not.toBe('cancelled');
    });
  });
}
