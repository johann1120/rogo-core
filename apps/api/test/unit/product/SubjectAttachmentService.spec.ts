import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { FakeAttachmentOps } from '../../../src/product/core/ports/__fakes__/FakeAttachmentOps.js';
import { FakeProductReceipts } from '../../../src/product/core/ports/__fakes__/FakeProductReceipts.js';
import { InMemoryDescriptionStore } from '../../../src/product/core/ports/__fakes__/InMemoryDescriptionStore.js';
import { InMemoryFeatureStore } from '../../../src/product/core/ports/__fakes__/InMemoryFeatureStore.js';
import { InMemoryIdeaStore } from '../../../src/product/core/ports/__fakes__/InMemoryIdeaStore.js';
import { ProductMemory } from '../../../src/product/core/ports/__fakes__/ProductMemory.js';
import { SubjectAttachmentService } from '../../../src/product/core/subject-files/SubjectAttachmentService.js';
import { SubjectService } from '../../../src/product/core/subjects/SubjectService.js';
import { AttachmentsService } from '../../../src/work-tracking/core/attachments/attachments.js';
import { FakeAttachmentStore } from '../../../src/work-tracking/core/attachments/ports/__fakes__/FakeAttachmentStore.js';
import { FakeArchiveReader } from '../../../src/work-tracking/core/ports/__fakes__/FakeArchiveReader.js';
import { getWorkItemFiles } from '../../../src/work-tracking/core/ports/WorkItemFiles.port.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

async function fixture() {
  const memory = new ProductMemory(),
    features = new InMemoryFeatureStore(memory),
    ops = new FakeAttachmentOps(memory);
  const customerId = randomUUID(),
    by = 'person:a';
  const input = () => ({ customerId, by, opId: randomUUID() });
  const create = () =>
    features.create({
      ...input(),
      productId: randomUUID(),
      projectId: randomUUID(),
      title: 'Feature',
    });
  const [source, destination] = await Promise.all([create(), create()]);
  const store = new FakeAttachmentStore(),
    attachments = new AttachmentsService({
      store,
      archives: new FakeArchiveReader(),
      retentionHours: 24,
    });
  const file = await attachments.upload(
    { kind: 'person', sub: by },
    { customerId, filename: 'a.txt', contentType: 'text/plain', content: Buffer.from('a') },
  );
  await attachments.link(customerId, { kind: 'feature', id: source.id }, [file.id]);
  const subjects = new SubjectService({
    feature: { resolve: () => Promise.resolve(null) },
    idea: { resolve: () => Promise.resolve(null) },
    project: { resolve: () => Promise.resolve(null) },
    product: { resolve: () => Promise.resolve(null) },
  } as unknown as ConstructorParameters<typeof SubjectService>[0]);
  vi.spyOn(subjects, 'resolve').mockImplementation((_customer, kind, id) =>
    Promise.resolve({
      kind,
      id,
      customerId,
      productId: source.productId,
      projectId: source.projectId,
      name: 'Feature',
    } as Awaited<ReturnType<typeof subjects.resolve>>),
  );
  const warn = vi.fn();
  const service = () =>
    new SubjectAttachmentService({
      subjects,
      ops,
      receipts: new FakeProductReceipts(memory),
      attachments,
      workItems: getWorkItemFiles,
      logger: { warn },
    });
  return { memory, features, ops, source, destination, attachments, file, input, service, warn };
}
describe('SubjectAttachmentService recovery', () => {
  it('restarts after a successful destination link and failed source unlink without losing bytes', async () => {
    const h = await fixture();
    const unlink = vi
      .spyOn(h.attachments, 'unlink')
      .mockRejectedValueOnce(new Error('unlink unavailable'));
    const input = {
      ...h.input(),
      subject: { kind: 'feature' as const, id: h.source.id },
      toSubject: { kind: 'feature' as const, id: h.destination.id },
      fileId: h.file.id,
    };
    await expect(h.service().move(input, EVERYONE)).rejects.toThrow('unlink unavailable');
    expect(await h.attachments.ownersOf(h.file.id)).toHaveLength(2);
    const destinationBefore = await h.attachments.ofOwner(input.toSubject);
    await h.service().move(input, EVERYONE);
    expect(await h.attachments.ownersOf(h.file.id)).toEqual([input.toSubject]);
    expect((await h.attachments.ofOwner(input.toSubject))[0]?.linkedAt).toEqual(
      destinationBefore[0]?.linkedAt,
    );
    expect(unlink).toHaveBeenCalledTimes(2);
    expect(h.memory.state.attachmentOps.size).toBe(1);
    expect((await h.attachments.read(h.file.id))?.content.toString()).toBe('a');
  });
  it('moving onto the same subject keeps its existing link', async () => {
    const h = await fixture(),
      subject = { kind: 'feature' as const, id: h.source.id };
    await h
      .service()
      .move({ ...h.input(), subject, toSubject: subject, fileId: h.file.id }, EVERYONE);
    expect(await h.attachments.ownersOf(h.file.id)).toEqual([subject]);
  });
  it('caps failed operations and logs the give-up with its cause, preserving receipt replay state', async () => {
    const h = await fixture();
    const cause = new Error('external dependency down');
    const link = vi.spyOn(h.attachments, 'link').mockRejectedValue(cause);
    const input = {
      ...h.input(),
      subject: { kind: 'feature' as const, id: h.destination.id },
      fileId: h.file.id,
    };
    for (let attempt = 0; attempt < 5; attempt++)
      await expect(h.service().add(input, EVERYONE)).rejects.toThrow('external dependency down');
    await expect(h.service().add(input, EVERYONE)).rejects.toThrow('external dependency down');
    expect(link).toHaveBeenCalledTimes(5);
    expect(h.warn).toHaveBeenLastCalledWith(
      expect.objectContaining({ err: cause, attempts: 5 }),
      'product.attachment_op.gave_up',
    );
    expect(await h.attachments.ownersOf(h.file.id)).toEqual([{ kind: 'feature', id: h.source.id }]);
  });
  it('orders conversion, description pins and delete rows when the clock does not move', async () => {
    const h = await fixture();
    const now = new Date('2099-01-01T00:00:00.000Z');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    try {
      const ideas = new InMemoryIdeaStore(h.memory);
      const idea = await ideas.create({
        ...h.input(),
        productId: randomUUID(),
        projectId: randomUUID(),
        title: 'Idea',
      });
      const feature = await ideas.convertIdea({ ...h.input(), id: idea.id, baseVersion: 1 });
      const descriptions = new InMemoryDescriptionStore(h.memory);
      await descriptions.write({
        ...h.input(),
        subject: { kind: 'feature', id: feature.id },
        body: `![a](attachment:${h.file.id})`,
        baseRevision: 0,
        source: 'person',
        sourceNoteIds: [],
      });
      await h.features.deleteFeature({ ...h.input(), id: feature.id, baseVersion: 1 });
      const rows = await h.ops.pending(20);
      expect(rows.map((row) => row.op)).toEqual(['relink', 'link', 'link', 'unlink', 'unlink']);
      expect(rows.map((row) => row.createdAt)).toEqual(
        Array.from({ length: 5 }, (_, n) => new Date(now.getTime() + n).toISOString()),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
