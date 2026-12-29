import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { AttachmentOpsWorker } from '../../../src/product/core/attachment-ops/AttachmentOpsWorker.js';
import type { AttachmentOperation, Feature } from '../../../src/product/core/domain/types.js';
import { FakeAttachmentOps } from '../../../src/product/core/ports/__fakes__/FakeAttachmentOps.js';
import { ProductMemory } from '../../../src/product/core/ports/__fakes__/ProductMemory.js';
import { ownerFiles } from '../../../src/product/core/subject-files/file-subjects.js';
import { FakeSweepLeases } from '../../../src/shared/core/ports/__fakes__/FakeSweepLeases.js';
import type { Attachments } from '../../../src/work-tracking/core/ports/Attachments.port.js';
import { getWorkItemFiles } from '../../../src/work-tracking/core/ports/WorkItemFiles.port.js';

function harness() {
  const memory = new ProductMemory();
  const leases = new FakeSweepLeases();
  const file = randomUUID();
  const destination = randomUUID();
  const customerId = randomUUID();
  memory.state.features.set(destination, { id: destination, customerId } as Feature);
  const op: AttachmentOperation = {
    id: randomUUID(),
    customerId,
    op: 'relink',
    fileIds: [file],
    fromKind: 'idea',
    fromId: randomUUID(),
    toKind: 'feature',
    toId: destination,
    opId: randomUUID(),
    doneAt: null,
    attempts: 0,
    lastError: null,
    createdAt: new Date().toISOString(),
  };
  memory.state.attachmentOps.set(op.id, op);
  const calls: string[] = [];
  const link = vi.fn(() => {
    calls.push('link');
    return Promise.resolve();
  });
  const unlink = vi.fn(() => {
    calls.push('unlink');
    return Promise.resolve();
  });
  const attachments = {
    link,
    unlink,
    ofOwner: vi.fn(() => Promise.resolve([{ id: file }])),
  } as unknown as Attachments;
  const warn = vi.fn();
  const worker = () =>
    new AttachmentOpsWorker({
      ops: new FakeAttachmentOps(memory),
      files: ownerFiles(attachments, getWorkItemFiles),
      leases,
      logger: { warn },
    });
  return { memory, op, worker, calls, link, unlink, warn };
}

describe('product attachment outbox worker', () => {
  it('links before unlinking and a completed operation never runs again', async () => {
    const h = harness();
    expect(await h.worker().pass()).toBe(1);
    expect(h.calls).toEqual(['link', 'unlink']);
    expect(await h.worker().pass()).toBe(0);
  });
  it('a restart resumes after a failed unlink without losing source files', async () => {
    const h = harness();
    h.unlink.mockRejectedValueOnce(new Error('interrupted'));
    expect(await h.worker().pass()).toBe(0);
    expect(h.op.attempts).toBe(1);
    expect(h.op.doneAt).toBeNull();
    expect(await h.worker().pass()).toBe(1);
    expect(h.link).toHaveBeenCalledTimes(2);
    expect(h.op.lastError).toBe('interrupted');
  });
  it('two consumers racing share a lease and apply once', async () => {
    const h = harness();
    expect(
      (await Promise.all([h.worker().pass(), h.worker().pass()])).reduce((a, b) => a + b, 0),
    ).toBe(1);
    expect(h.link).toHaveBeenCalledTimes(1);
  });
  it('crash then delete then retry never relinks to the deleted feature', async () => {
    const h = harness();
    h.link.mockRejectedValueOnce(new Error('offline'));
    await h.worker().pass();
    h.memory.state.features.delete(h.op.toId ?? '');
    expect(await h.worker().pass()).toBe(1);
    expect(h.link).toHaveBeenCalledTimes(1);
    expect(h.unlink).not.toHaveBeenCalled();
    expect(h.op.doneAt).not.toBeNull();
  });
  it('caps attempts and logs the cause, then releases later operations', async () => {
    const h = harness();
    h.link.mockRejectedValue(new Error('files unavailable'));
    for (let i = 0; i < 7; i++) await h.worker().pass();
    expect(h.link).toHaveBeenCalledTimes(5);
    expect(h.op.attempts).toBe(5);
    expect(h.warn).toHaveBeenLastCalledWith(
      expect.objectContaining({ err: expect.any(Error), attempts: 5 }),
      'product.attachment_op.gave_up',
    );
  });
});
