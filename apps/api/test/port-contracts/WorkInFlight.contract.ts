// The WorkInFlight port CONTRACT (_plans/initiatives-and-epics/detailed-design-stage4.md,
// decision 4 and 7c): in-flight's composition of a customer's work, as the Dispatcher reads it.
// Run over the wiring under test — the in-memory one the integration harness builds in
// `pnpm check` (WorkInFlight.fake.spec.ts).
//
// It answers the open view `GET /api/in-flight` shows, minus any viewer's links; each change
// request's link (its work item, what it comes after through the chain, its turn); every open
// work item with its targets and what it comes after; what open work touches each functional
// area; each repository's code map as a tree; the system status. Another customer's work is
// never in it.

import type { InFlightView } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { WorkInFlight } from '../../src/dispatch/core/ports/WorkInFlight.port.js';
import { EVERYONE } from '../_helpers/tool-call.js';

export interface WorkInFlightContractHarness {
  port: WorkInFlight;
  customerId: string;
  // A repository of the customer with a code map: `payments` with `refunds` under it, `ledger`.
  repositoryId: string;
  // One with none.
  bareRepositoryId: string;
  // What `GET /api/in-flight?customerId=` shows its viewer.
  shown(customerId: string): Promise<InFlightView>;
  workItem(input: { kind: 'bug' | 'request' | 'epic'; targets?: string[] }): Promise<{
    id: string;
    displayNumber: string;
  }>;
  // A change request of the repository with a code map, a draft unless a status is given.
  changeRequest(input: {
    workItemId?: string;
    status?: string;
    declared?: string[];
  }): Promise<{ id: string; displayNumber: string }>;
  // One change request after another, with a note.
  after(laterId: string, earlierId: string, note?: string): Promise<void>;
  // One work item after another.
  workItemAfter(laterId: string, earlierId: string): Promise<void>;
  setStatus(changeRequestId: string, status: string): Promise<void>;
  // A committed phase of it changed these files.
  changed(changeRequestId: string, paths: string[]): void;
  // Its detailed design succeeded, landing in these functional areas (07's hoisted `areas`) and
  // naming these files (its hoisted `files`, each `existing`; none unless given).
  designed(changeRequestId: string, areas: string[], files?: string[]): void;
  // Another customer, with a change request of its own.
  otherCustomer(): Promise<{ customerId: string; changeRequestId: string }>;
  teardown(): void;
}

// What differs between two reads made a moment apart, or per viewer: when it was made, how long
// something has been where it is, and a viewer's VS Code link.
function comparable(view: InFlightView): unknown {
  const copy = structuredClone(view);
  copy.generatedAt = '';
  for (const item of copy.items) {
    if (item.type !== 'change_request') continue;
    // The time at the current station runs on to the read.
    item.history = item.history.map((h) => ({ ...h, ms: 0 }));
    if (item.attention === null) continue;
    const attention = item.attention as Record<string, unknown>;
    Object.assign(
      attention,
      Object.fromEntries(
        ['quietForMs', 'waitingForMs', 'pausedForMs']
          .filter((key) => key in attention)
          .map((key) => [key, 0]),
      ),
    );
    if ('editorHref' in attention) attention['editorHref'] = null;
  }
  return copy;
}

export function describeWorkInFlightContract(
  name: string,
  factory: () => Promise<WorkInFlightContractHarness>,
): void {
  describe(`WorkInFlight contract — ${name}`, () => {
    let h: WorkInFlightContractHarness;

    beforeEach(async () => {
      h = await factory();
    });

    afterEach(() => {
      h.teardown();
    });

    it('answers the open view GET /api/in-flight shows, without any viewer’s links', async () => {
      const bug = await h.workItem({ kind: 'bug' });
      await h.changeRequest({ workItemId: bug.id, status: 'design', declared: ['payments'] });
      await h.changeRequest({ workItemId: bug.id });
      await h.changeRequest({ status: 'blocked' });
      const finished = await h.changeRequest({ status: 'design' });
      await h.setStatus(finished.id, 'completed');

      const work = await h.port.of(h.customerId, EVERYONE);
      expect(work.customerId).toBe(h.customerId);
      expect(work.view.done).toBeNull();
      expect(comparable(work.view)).toEqual(comparable(await h.shown(h.customerId)));
      expect(work.view.items.map((item) => item.id)).not.toContain(finished.id);
      // A viewer's link is never in it.
      for (const item of work.view.items) {
        if (
          item.type === 'change_request' &&
          item.attention !== null &&
          'editorHref' in item.attention
        ) {
          expect(item.attention.editorHref).toBeNull();
        }
      }
    });

    it('carries each change request’s link: its work item, what it comes after, its turn', async () => {
      const bug = await h.workItem({ kind: 'bug' });
      const epic = await h.workItem({ kind: 'epic' });
      const fix = await h.changeRequest({ workItemId: bug.id, status: 'design' });
      const next = await h.changeRequest({ workItemId: epic.id });
      const loose = await h.changeRequest({});
      await h.after(next.id, fix.id, 'Read the fix');

      const waiting = await h.port.of(h.customerId, EVERYONE);
      expect(waiting.links.get(next.id)).toMatchObject({
        workItemId: epic.id,
        after: [fix.id],
        predecessors: [fix.id],
        readiness: { kind: 'waits', on: [{ kind: 'change_request', id: fix.id }] },
        planVersion: null,
        planMoved: [],
      });
      expect(waiting.links.get(fix.id)).toMatchObject({ workItemId: bug.id, after: [] });
      // No work item: no link.
      expect(waiting.links.has(loose.id)).toBe(false);

      await h.setStatus(fix.id, 'completed');
      const ready = await h.port.of(h.customerId, EVERYONE);
      expect(ready.links.get(next.id)?.readiness).toMatchObject({ kind: 'ready' });
    });

    it('reads a work item after another into its first change request’s predecessors', async () => {
      const bug = await h.workItem({ kind: 'bug' });
      const request = await h.workItem({ kind: 'request' });
      const fix = await h.changeRequest({ workItemId: bug.id, status: 'design' });
      const first = await h.changeRequest({ workItemId: request.id });
      await h.workItemAfter(request.id, bug.id);

      const work = await h.port.of(h.customerId, EVERYONE);
      expect(work.links.get(first.id)).toMatchObject({
        after: [],
        predecessors: [fix.id],
        readiness: { kind: 'waits' },
      });
      expect(work.targets.find((t) => t.workItemId === request.id)?.after).toEqual([bug.id]);
    });

    it('lists every open work item with its targets, and what open work touches each area', async () => {
      const targeted = await h.workItem({ kind: 'request', targets: ['payments'] });
      const declares = await h.changeRequest({ status: 'design', declared: ['refunds'] });
      const changes = await h.changeRequest({ status: 'implementation' });
      h.changed(changes.id, ['ledger/post.ts', 'ledger/close.ts']);

      const work = await h.port.of(h.customerId, EVERYONE);
      expect(work.targets).toEqual([
        expect.objectContaining({
          workItemId: targeted.id,
          displayNumber: targeted.displayNumber,
          kind: 'request',
          status: 'todo',
          targets: [{ repositoryId: h.repositoryId, functionalAreaId: 'payments' }],
          after: [],
        }),
      ]);
      expect(work.touches.get(`${h.repositoryId}:payments`)).toEqual([
        { kind: 'work_item', id: targeted.id, how: 'targets' },
      ]);
      expect(work.touches.get(`${h.repositoryId}:refunds`)).toEqual([
        { kind: 'change_request', id: declares.id, how: 'declared' },
      ]);
      expect(work.touches.get(`${h.repositoryId}:ledger`)).toEqual([
        expect.objectContaining({
          kind: 'change_request',
          id: changes.id,
          how: 'changed',
          files: 2,
        }),
      ]);
    });

    // _plans/mvp-rework/10-cr-orchestration.md, "Designed areas": where a detailed design lands is
    // a touch of its own, beside what it declared, and on its item.
    it('touches where a change request’s detailed design lands, beside what it declared', async () => {
      const designs = await h.changeRequest({ status: 'design', declared: ['refunds'] });
      h.designed(designs.id, ['refunds', 'ledger']);
      const work = await h.port.of(h.customerId, EVERYONE);
      expect(work.touches.get(`${h.repositoryId}:refunds`)).toEqual([
        { kind: 'change_request', id: designs.id, how: 'declared' },
      ]);
      expect(work.touches.get(`${h.repositoryId}:ledger`)).toEqual([
        { kind: 'change_request', id: designs.id, how: 'designed' },
      ]);
      const item = work.view.items.find((i) => i.type === 'change_request' && i.id === designs.id);
      expect(item?.type === 'change_request' ? item.areas.designed : null).toEqual([
        'refunds',
        'ledger',
      ]);
    });

    // _plans/dispatcher-keeps-work-moving.md, 6.2: the files its work touches ride on its item,
    // what the Dispatcher's overlap hold compares; unknown (absent) before a detailed design.
    it('carries the files a change request’s work touches once its detailed design names them', async () => {
      const designs = await h.changeRequest({ status: 'design', declared: ['refunds'] });
      const itemOf = async () => {
        const work = await h.port.of(h.customerId, EVERYONE);
        const item = work.view.items.find(
          (i) => i.type === 'change_request' && i.id === designs.id,
        );
        return item?.type === 'change_request' ? item : undefined;
      };
      expect((await itemOf())?.areas.files).toBeUndefined();
      h.designed(designs.id, ['refunds'], ['payments/refunds/refund.ts', 'payments/pay.ts']);
      expect((await itemOf())?.areas.files).toEqual({
        paths: ['payments/pay.ts', 'payments/refunds/refund.ts'],
        incomplete: [],
      });
    });

    it('carries each repository’s code map as a tree, and the system status', async () => {
      const work = await h.port.of(h.customerId, EVERYONE);
      const tree = work.trees.get(h.repositoryId);
      expect(tree?.hasCodeMap).toBe(true);
      expect(tree?.areas.map((area) => [area.id, area.parent])).toEqual(
        expect.arrayContaining([
          ['payments', null],
          ['refunds', 'payments'],
          ['ledger', null],
        ]),
      );
      expect(work.trees.get(h.bareRepositoryId)?.hasCodeMap ?? false).toBe(false);
      expect(work.status).toMatchObject({ status: 'operational', checks: expect.any(Array) });
    });

    it('never answers another customer’s work', async () => {
      const mine = await h.changeRequest({ status: 'design' });
      const theirs = await h.otherCustomer();
      const work = await h.port.of(h.customerId, EVERYONE);
      const other = await h.port.of(theirs.customerId, EVERYONE);
      expect(work.view.items.map((item) => item.id)).toEqual([mine.id]);
      expect(other.view.items.map((item) => item.id)).toEqual([theirs.changeRequestId]);
      expect(Object.keys(other.view.repositories)).not.toContain(h.repositoryId);
    });
  });
}
