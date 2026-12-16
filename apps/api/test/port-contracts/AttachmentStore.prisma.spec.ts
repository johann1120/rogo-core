import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { IBlobStore } from '../../src/shared/core/ports/BlobStore.port.js';
import type { ISweepLeases } from '../../src/shared/core/ports/SweepLeases.port.js';
import {
  PrismaAttachmentStore,
  type Tx,
} from '../../src/work-tracking/infrastructure/data/prisma/attachments/PrismaAttachmentStore.js';

describe('PrismaAttachmentStore read extensions', () => {
  it('maps owner identities and link time without replacing upload time', async () => {
    const id = randomUUID(),
      customerId = randomUUID(),
      ownerId = randomUUID();
    const createdAt = new Date('2026-11-01T00:00:00Z'),
      linkedAt = new Date('2026-11-11T00:00:00Z');
    const findMany = vi.fn((args: { where: unknown; select?: unknown }) =>
      Promise.resolve(
        args.select === undefined
          ? [
              {
                linkedAt,
                file: {
                  id,
                  customerId,
                  filename: 'a.txt',
                  contentType: 'text/plain',
                  bytes: 1,
                  sha256: 'x',
                  createdBy: null,
                  createdAt,
                  unreferencedSince: null,
                },
              },
            ]
          : [{ ownerKind: 'feature', ownerId }],
      ),
    );
    const port = new PrismaAttachmentStore(
      { attachmentLink: { findMany } } as unknown as PrismaClient,
      '/unused',
      {} as IBlobStore<Tx>,
      {} as ISweepLeases,
    );
    expect(await port.ownersOf(id)).toEqual([{ kind: 'feature', id: ownerId }]);
    const [file] = await port.ofOwner({ kind: 'feature', id: ownerId });
    expect(file).toMatchObject({ id, createdAt, linkedAt });
    expect(findMany.mock.calls[0]?.[0]).toEqual({
      where: { attachmentId: id },
      select: { ownerKind: true, ownerId: true },
    });
    expect(findMany.mock.calls[1]?.[0]).toEqual({
      where: { ownerKind: 'feature', ownerId },
      include: { file: true },
      orderBy: [{ linkedAt: 'asc' }, { attachmentId: 'asc' }],
    });
  });
});
