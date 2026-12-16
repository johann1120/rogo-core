// The Prisma provider editor's writes (_plans/llm-provider-design/design.md, D15): the row and
// one `event_log` row per change, in one transaction; nothing written for an edit that moves
// nothing; a taken key named. A stub client stands in for the database.

import type { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { ProviderTakenError } from '../../../src/models/core/ports/ProviderAdmin.port.js';
import { PrismaProviderAdmin } from '../../../src/models/infrastructure/data/prisma/PrismaProviderAdmin.js';
import { transactionalEventLog } from '../../_helpers/transactional-event-log.js';

const PROVIDER_ROW = {
  id: 'splash',
  kind: 'openai_compatible',
  baseUrl: 'https://splash.test/v1',
  wire: 'chat_completions',
  keyed: false,
  account: {},
  settings: {},
  disabledAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  modelEntries: [],
};

const ENTRY_ROW = {
  id: '00000000-0000-4000-8000-000000000060',
  providerId: 'splash',
  servedName: 'incoai/Qwen3.8-27B-Splash',
  label: 'Qwen 27B',
  family: 'qwen',
  contextWindow: 249_849,
  levels: ['low', 'high'],
  wire: null,
  settings: {},
  disabledAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  _count: { agents: 2 },
};

function stubPrisma() {
  const history = transactionalEventLog();
  const tx = {
    ...history,
    provider: {
      findUnique: vi.fn(() => Promise.resolve(PROVIDER_ROW)),
      update: vi.fn((args: { data: Record<string, unknown> }) =>
        Promise.resolve({
          ...PROVIDER_ROW,
          ...(typeof args.data['baseUrl'] === 'string' && { baseUrl: args.data['baseUrl'] }),
          disabledAt: args.data['disabledAt'] ?? null,
        }),
      ),
      create: vi.fn(() => Promise.reject(Object.assign(new Error('unique'), { code: 'P2002' }))),
    },
    modelEntry: {
      findUnique: vi.fn(() => Promise.resolve(ENTRY_ROW)),
      update: vi.fn((args: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...ENTRY_ROW, ...args.data }),
      ),
    },
  };
  const prisma = {
    ...tx,
    $transaction: vi.fn((run: (client: typeof tx) => Promise<unknown>) => run(tx)),
    eventLog: { ...tx.eventLog, findMany: vi.fn(() => Promise.resolve([])) },
  };
  return { tx, prisma, admin: new PrismaProviderAdmin(prisma as unknown as PrismaClient) };
}

function historyOf(tx: ReturnType<typeof stubPrisma>['tx']) {
  return tx.rows.map((row) => ({
    eventType: row['eventType'],
    entityType: row['entityType'],
    entityId: row['entityId'],
    userId: row['userId'],
    eventData: row['eventData'],
  }));
}

describe('PrismaProviderAdmin', () => {
  it('writes the moved fields and one provider row per change, in the transaction', async () => {
    const { tx, prisma, admin } = stubPrisma();
    const updated = await admin.updateProvider(
      'splash',
      { baseURL: 'https://splash2.test/v1', settings: {}, disabled: true },
      'auth0|op',
    );
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    const [{ data }] = tx.provider.update.mock.calls[0] ?? [{ data: {} }];
    expect(data['baseUrl']).toBe('https://splash2.test/v1');
    expect(data['disabledAt']).toBeInstanceOf(Date);
    // Settings did not move, so they are neither written nor recorded.
    expect(data).not.toHaveProperty('settings');
    expect(historyOf(tx)).toEqual([
      {
        eventType: 'provider.url_changed',
        entityType: 'provider',
        entityId: null,
        userId: 'auth0|op',
        eventData: {
          providerId: 'splash',
          before: 'https://splash.test/v1',
          after: 'https://splash2.test/v1',
        },
      },
      {
        eventType: 'provider.disabled',
        entityType: 'provider',
        entityId: null,
        userId: 'auth0|op',
        eventData: { providerId: 'splash', before: false, after: true },
      },
    ]);
    expect(updated.disabled).toBe(true);
  });

  it('replaces the account and records it as objects', async () => {
    const { tx, admin } = stubPrisma();
    await admin.updateProvider('splash', { account: { workspace: 'ws-1' } }, 'auth0|op');
    expect(tx.provider.update.mock.calls[0]?.[0].data).toEqual({ account: { workspace: 'ws-1' } });
    expect(historyOf(tx)).toEqual([
      expect.objectContaining({
        eventType: 'provider.account_changed',
        eventData: { providerId: 'splash', before: {}, after: { workspace: 'ws-1' } },
      }),
    ]);
  });

  it('writes nothing for an edit that moves nothing', async () => {
    const { tx, admin } = stubPrisma();
    await admin.updateProvider(
      'splash',
      { baseURL: PROVIDER_ROW.baseUrl, account: {} },
      'auth0|op',
    );
    expect(tx.provider.update).not.toHaveBeenCalled();
    expect(tx.eventLog.createMany).not.toHaveBeenCalled();
  });

  it('records an entry change against the entry and its provider', async () => {
    const { tx, admin } = stubPrisma();
    const updated = await admin.updateEntry(ENTRY_ROW.id, { label: 'Qwen 3.8' }, 'auth0|op');
    expect(updated).toMatchObject({ label: 'Qwen 3.8', agentCount: 2 });
    expect(historyOf(tx)).toEqual([
      {
        eventType: 'model_entry.label_changed',
        entityType: 'model_entry',
        entityId: ENTRY_ROW.id,
        userId: 'auth0|op',
        eventData: {
          providerId: 'splash',
          entryId: ENTRY_ROW.id,
          before: 'Qwen 27B',
          after: 'Qwen 3.8',
        },
      },
    ]);
  });

  it('stores levels lowest rung first, each once, and records the move as arrays', async () => {
    const { tx, admin } = stubPrisma();
    const updated = await admin.updateEntry(
      ENTRY_ROW.id,
      { levels: ['max', 'low', 'high', 'low'] },
      'auth0|op',
    );
    expect(tx.modelEntry.update.mock.calls[0]?.[0].data).toEqual({
      levels: ['low', 'high', 'max'],
    });
    expect(updated.levels).toEqual(['low', 'high', 'max']);
    expect(historyOf(tx)).toEqual([
      expect.objectContaining({
        eventType: 'model_entry.levels_changed',
        eventData: {
          providerId: 'splash',
          entryId: ENTRY_ROW.id,
          before: ['low', 'high'],
          after: ['low', 'high', 'max'],
        },
      }),
    ]);
  });

  it('reads, writes and records a preset as its JSON', async () => {
    const { tx, admin } = stubPrisma();
    const before = { slug: 'rogo-x', models: ['a/one', 'b/two'], parameters: {} };
    tx.modelEntry.findUnique.mockResolvedValueOnce({
      ...ENTRY_ROW,
      providerId: 'openrouter',
      servedName: '@preset/rogo-x',
      preset: before,
    } as typeof ENTRY_ROW);
    const preset = { slug: 'rogo-x', models: ['b/two'], parameters: { temperature: 0 } };
    const updated = await admin.updateEntry(ENTRY_ROW.id, { preset }, 'auth0|op');
    expect(tx.modelEntry.update.mock.calls[0]?.[0].data).toEqual({ preset });
    expect(updated.preset).toEqual(preset);
    expect(historyOf(tx)).toEqual([
      expect.objectContaining({
        eventType: 'model_entry.preset_changed',
        eventData: { providerId: 'openrouter', entryId: ENTRY_ROW.id, before, after: preset },
      }),
    ]);
  });

  it('takes the same levels in another order as no change', async () => {
    const { tx, admin } = stubPrisma();
    await admin.updateEntry(ENTRY_ROW.id, { levels: ['high', 'low'] }, 'auth0|op');
    expect(tx.modelEntry.update).not.toHaveBeenCalled();
    expect(tx.eventLog.createMany).not.toHaveBeenCalled();
  });

  it('names a taken provider id', async () => {
    const { admin } = stubPrisma();
    await expect(
      admin.createProvider(
        {
          id: 'splash',
          kind: 'openai_compatible',
          baseURL: 'https://s',
          wire: 'chat_completions',
          keyed: false,
          account: {},
          settings: {},
        },
        'auth0|op',
      ),
    ).rejects.toBeInstanceOf(ProviderTakenError);
  });

  it('reads a provider’s history from event_data, newest first', async () => {
    const { prisma, admin } = stubPrisma();
    await admin.history('splash', 50);
    expect(prisma.eventLog.findMany).toHaveBeenCalledWith({
      where: {
        entityType: { in: ['provider', 'model_entry'] },
        eventData: { path: ['providerId'], equals: 'splash' },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
    });
  });
});
