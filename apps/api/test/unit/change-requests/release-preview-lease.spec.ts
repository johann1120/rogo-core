import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { releasePreviewLease } from '../../../src/change-requests/core/preview-leases/release.js';
import type { DeliverCrInput } from '../../../src/change-requests/core/state/control-inputs.js';
import { TestPreviewLeases } from '../../_helpers/store-facts.js';

function setup() {
  const sent: DeliverCrInput[] = [];
  const faults = { failId: null as string | null };
  const deliverInput = (input: DeliverCrInput) => {
    if (faults.failId === input.changeRequestId)
      return Promise.reject(new Error('worker unavailable'));
    sent.push(input);
    return Promise.resolve({
      accepted: true,
      inputId: `input:${input.changeRequestId}`,
      generation: 0,
      seq: 4,
    });
  };
  let at = Date.parse('2026-10-14T00:00:00.000Z');
  const previewLeases = new TestPreviewLeases(undefined, () => {
    at += 1000;
    return new Date(at);
  });
  const acquire = (id: string, max = 1) =>
    previewLeases.tryAcquire({
      changeRequestId: id,
      repositoryId: 'repo',
      workflowId: `cr-${id}`,
      max,
    });
  return { sent, faults, deliverInput, previewLeases, acquire };
}

describe('releasePreviewLease typed checkpoint notifications', () => {
  it('releases first, then notifies every other waiting CR oldest first', async () => {
    const rig = setup();
    const [holder, first, second] = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of [holder, first, second]) await rig.acquire(id);
    expect(await releasePreviewLease(rig, holder)).toEqual({
      released: true,
      signalled: [`cr-${first}`, `cr-${second}`],
    });
    expect(await rig.previewLeases.find(holder)).toBeNull();
    expect(rig.sent.map((input) => input.changeRequestId)).toEqual([first, second]);
    expect(
      rig.sent.every(
        (input) => input.action.kind === 'preview_available' && input.source?.kind === 'event',
      ),
    ).toBe(true);
    expect((await rig.previewLeases.waiters()).map((row) => row.changeRequestId)).toEqual([
      first,
      second,
    ]);
  });
  it('never notifies the waiter whose own lease is being released', async () => {
    const rig = setup();
    const [holder, first, second] = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of [holder, first, second]) await rig.acquire(id);
    expect(await releasePreviewLease(rig, first)).toEqual({
      released: true,
      signalled: [`cr-${second}`],
    });
    expect(rig.sent.map((input) => input.changeRequestId)).toEqual([second]);
  });
  it('reports an unconfirmed notification and continues with the other waiters', async () => {
    const rig = setup();
    const [holder, first, second, third] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const id of [holder, first, second, third]) await rig.acquire(id);
    rig.faults.failId = second;
    const errors: string[] = [];
    expect(
      await releasePreviewLease({ ...rig, onSignalError: (id) => errors.push(id) }, holder),
    ).toEqual({ released: true, signalled: [`cr-${first}`, `cr-${third}`] });
    expect(errors).toEqual([`cr-${second}`]);
    expect(rig.sent.map((input) => input.changeRequestId)).toEqual([first, third]);
  });
  it('releases even when a notification cannot be acknowledged and no error callback is supplied', async () => {
    const rig = setup();
    const [holder, waiter] = [randomUUID(), randomUUID()];
    await rig.acquire(holder);
    await rig.acquire(waiter);
    rig.faults.failId = waiter;
    expect(await releasePreviewLease(rig, holder)).toEqual({ released: true, signalled: [] });
    expect(await rig.previewLeases.find(holder)).toBeNull();
  });
  it('retries with the same durable source identity on a repeated release', async () => {
    const rig = setup();
    const [holder, waiter] = [randomUUID(), randomUUID()];
    await rig.acquire(holder);
    await rig.acquire(waiter);
    expect((await releasePreviewLease(rig, holder)).released).toBe(true);
    expect((await releasePreviewLease(rig, holder)).released).toBe(false);
    expect(rig.sent).toHaveLength(2);
    expect(rig.sent[0]).toEqual(rig.sent[1]);
  });
  it('only releases when nobody is waiting', async () => {
    const rig = setup();
    const holder = randomUUID();
    await rig.acquire(holder);
    expect(await releasePreviewLease(rig, holder)).toEqual({ released: true, signalled: [] });
    expect(rig.sent).toEqual([]);
  });
});
