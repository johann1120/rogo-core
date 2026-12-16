import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { streamForEvent } from '../../../../shared/core/ports/EventLog.port.js';
import { appendEventIn } from '../../../../shared/infrastructure/data/prisma/PrismaEventLog.js';

import {
  changeData,
  editEntry,
  editProvider,
  entryCreated,
  inRungOrder,
  type ModelEntryPatch,
  type NewModelEntry,
  type NewProvider,
  type ProviderChange,
  type ProviderPatch,
  providerCreated,
} from '../../../core/domain/providers/changes.js';
import {
  type IProviderAdmin,
  ModelEntryTakenError,
  type ModelEntryView,
  type ProviderChangeRow,
  ProviderTakenError,
  type ProviderView,
} from '../../../core/ports/ProviderAdmin.port.js';
import {
  accountOf,
  entrySettingsOf,
  kindOf,
  levelsOf,
  presetOf,
  providerSettingsOf,
  supportedOf,
  wireOf,
} from './PrismaProviderRegistry.js';

// The provider and model-entry editor behind `IProviderAdmin`
// (_plans/llm-provider-design/design.md, D15). Each write reads the row it
// changes, works out what moved (`editProvider` / `editEntry`), and writes the
// row and one `event_log` row per change in one transaction. The `EventLog`
// port is change-request shaped, so these rows are written here: entity
// `provider` (its id is not a uuid, so it lives in `event_data` only) or
// `model_entry` (the entry's uuid as `entity_id`), no change request.

type Tx = Prisma.TransactionClient;

const AGENT_COUNT = { _count: { select: { agents: true } } } as const;
const WITH_ENTRIES = { modelEntries: { include: AGENT_COUNT } } as const;

type EntryRow = Prisma.ModelEntryGetPayload<{ include: typeof AGENT_COUNT }>;
type ProviderRow = Prisma.ProviderGetPayload<{ include: typeof WITH_ENTRIES }>;

function entryView(row: EntryRow): ModelEntryView {
  return {
    id: row.id,
    providerId: row.providerId,
    servedName: row.servedName,
    label: row.label,
    family: row.family,
    contextWindow: row.contextWindow,
    levels: levelsOf(row.levels),
    wire: row.wire === null ? null : wireOf(row.wire),
    preset: presetOf(row.preset),
    settings: entrySettingsOf(row.settings),
    supportedSettings: supportedOf(row.supportedSettings),
    disabled: row.disabledAt !== null,
    agentCount: row._count.agents,
  };
}

function providerView(row: ProviderRow): ProviderView {
  return {
    id: row.id,
    kind: kindOf(row.kind),
    baseURL: row.baseUrl,
    wire: wireOf(row.wire),
    keyed: row.keyed,
    account: accountOf(row.account),
    settings: providerSettingsOf(row.settings),
    disabled: row.disabledAt !== null,
    entries: row.modelEntries.map((entry) => entryView(entry)),
  };
}

// Disabled keeps the time it was first disabled: only a move writes it.
function disabledAt(disabled: boolean | undefined): { disabledAt?: Date | null } {
  if (disabled === undefined) return {};
  return { disabledAt: disabled ? new Date() : null };
}

function providerData(set: ProviderPatch): Prisma.ProviderUpdateInput {
  return {
    ...(set.baseURL !== undefined && { baseUrl: set.baseURL }),
    ...(set.account !== undefined && { account: set.account }),
    ...(set.settings !== undefined && { settings: set.settings }),
    ...disabledAt(set.disabled),
  };
}

function entryData(set: ModelEntryPatch): Prisma.ModelEntryUpdateInput {
  return {
    ...(set.label !== undefined && { label: set.label }),
    ...(set.family !== undefined && { family: set.family }),
    ...(set.contextWindow !== undefined && { contextWindow: set.contextWindow }),
    ...(set.levels !== undefined && { levels: [...set.levels] }),
    ...(set.preset !== undefined && { preset: set.preset as Prisma.InputJsonObject }),
    ...(set.settings !== undefined && { settings: set.settings as Prisma.InputJsonObject }),
    ...(set.supportedSettings !== undefined && {
      supportedSettings:
        set.supportedSettings === null ? Prisma.DbNull : [...set.supportedSettings],
    }),
    ...disabledAt(set.disabled),
  };
}

async function record(tx: Tx, changes: readonly ProviderChange[], by: string): Promise<void> {
  if (changes.length === 0) return;
  for (const change of changes) {
    const draft = {
      eventId: randomUUID(),
      eventType: change.eventType,
      entityType: change.entryId === null ? 'provider' : 'model_entry',
      entityId: change.entryId,
      changeRequestId: null,
      correlationId: null,
      userId: by,
      eventData: changeData(change),
      occurredAt: new Date(),
    };
    await appendEventIn(tx, streamForEvent(draft), draft);
  }
}

// The unique keys (`providers.id`, `model_entries (provider_id, served_name)`)
// reach the model API as Prisma's P2002.
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
  );
}

export class PrismaProviderAdmin implements IProviderAdmin {
  constructor(private readonly prisma: PrismaClient) {}

  async list(): Promise<ProviderView[]> {
    const rows = await this.prisma.provider.findMany({ include: WITH_ENTRIES });
    return rows.map((row) => providerView(row));
  }

  async findProvider(id: string): Promise<ProviderView | null> {
    const row = await this.prisma.provider.findUnique({ where: { id }, include: WITH_ENTRIES });
    return row === null ? null : providerView(row);
  }

  async findEntry(id: string): Promise<ModelEntryView | null> {
    const row = await this.prisma.modelEntry.findUnique({ where: { id }, include: AGENT_COUNT });
    return row === null ? null : entryView(row);
  }

  async createProvider(input: NewProvider, by: string): Promise<ProviderView> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const row = await tx.provider.create({
          data: {
            id: input.id,
            kind: input.kind,
            baseUrl: input.baseURL,
            wire: input.wire,
            keyed: input.keyed,
            account: input.account,
            settings: input.settings,
          },
          include: WITH_ENTRIES,
        });
        const created = providerView(row);
        await record(tx, [providerCreated(created)], by);
        return created;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ProviderTakenError(input.id);
      throw error;
    }
  }

  async updateProvider(id: string, patch: ProviderPatch, by: string): Promise<ProviderView> {
    return await this.prisma.$transaction(async (tx) => {
      const row = await tx.provider.findUnique({ where: { id }, include: WITH_ENTRIES });
      if (row === null) throw new Error(`provider '${id}' not found`);
      const { set, changes } = editProvider(providerView(row), patch);
      if (changes.length === 0) return providerView(row);
      const updated = await tx.provider.update({
        where: { id },
        data: providerData(set),
        include: WITH_ENTRIES,
      });
      await record(tx, changes, by);
      return providerView(updated);
    });
  }

  async createEntry(input: NewModelEntry, by: string): Promise<ModelEntryView> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const row = await tx.modelEntry.create({
          data: {
            providerId: input.providerId,
            servedName: input.servedName,
            label: input.label,
            family: input.family,
            contextWindow: input.contextWindow,
            levels: inRungOrder(input.levels),
            wire: input.wire,
            // A plain entry's column stays at its default, null.
            ...(input.preset !== null && { preset: input.preset as Prisma.InputJsonObject }),
            settings: input.settings as Prisma.InputJsonObject,
            ...(input.supportedSettings !== null && {
              supportedSettings: [...input.supportedSettings],
            }),
          },
          include: AGENT_COUNT,
        });
        const created = entryView(row);
        await record(tx, [entryCreated(created)], by);
        return created;
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw new ModelEntryTakenError(input.providerId, input.servedName);
      throw error;
    }
  }

  async updateEntry(id: string, patch: ModelEntryPatch, by: string): Promise<ModelEntryView> {
    return await this.prisma.$transaction(async (tx) => {
      const row = await tx.modelEntry.findUnique({ where: { id }, include: AGENT_COUNT });
      if (row === null) throw new Error(`model entry ${id} not found`);
      const { set, changes } = editEntry(entryView(row), patch);
      if (changes.length === 0) return entryView(row);
      const updated = await tx.modelEntry.update({
        where: { id },
        data: entryData(set),
        include: AGENT_COUNT,
      });
      await record(tx, changes, by);
      return entryView(updated);
    });
  }

  // Rides `@@index([entityType, entityId])` on its first column; the provider
  // is matched in `event_data`, where its id is kept.
  async history(providerId: string, limit: number): Promise<ProviderChangeRow[]> {
    const rows = await this.prisma.eventLog.findMany({
      where: {
        entityType: { in: ['provider', 'model_entry'] },
        eventData: { path: ['providerId'], equals: providerId },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
    });
    return rows.map((row) => ({
      id: row.id,
      eventType: row.eventType,
      at: row.createdAt,
      userId: row.userId,
      data: (row.eventData ?? {}) as Record<string, unknown>,
    }));
  }
}
