import type { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { PrismaProducedDocumentRepository } from '../../../src/change-requests/infrastructure/data/prisma/PrismaProducedDocumentRepository.js';

describe('PrismaProducedDocumentRepository metadata selection', () => {
  it('selects only immutable revision metadata and never loads retained document bodies', async () => {
    const metadata = {
      id: 'revision',
      changeRequestId: 'cr',
      activityRecordId: 'accepted-record',
      path: 'design.md',
      contentHash: 'digest',
      writeIntentId: null,
      sequence: 1,
      createdAt: new Date('2026-11-12T00:00:00Z'),
    };
    const findMany = vi.fn().mockResolvedValue([metadata]);
    const get = vi.fn(() => {
      throw new Error('metadata reads must not hydrate blobs');
    });
    const documents = new PrismaProducedDocumentRepository(
      { producedDocumentRevision: { findMany } } as unknown as PrismaClient,
      { get, putIn: vi.fn(), refIn: vi.fn() },
    );
    expect(
      await documents.revisionMetadata('cr', {
        paths: ['design.md'],
        recordIds: ['accepted-record'],
      }),
    ).toEqual([metadata]);
    expect(findMany).toHaveBeenCalledWith({
      where: {
        changeRequestId: 'cr',
        path: { in: ['design.md'] },
        activityRecordId: { in: ['accepted-record'] },
      },
      select: {
        id: true,
        changeRequestId: true,
        activityRecordId: true,
        path: true,
        contentHash: true,
        sourceContentHash: true,
        writeIntentId: true,
        sequence: true,
        createdAt: true,
      },
      orderBy: { sequence: 'asc' },
    });
    expect(get).not.toHaveBeenCalled();
  });
});
