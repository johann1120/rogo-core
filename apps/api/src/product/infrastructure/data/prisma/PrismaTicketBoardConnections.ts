import type { Prisma } from '@prisma/client';
import {
  ticketBoardColumnsSchema,
  ticketBoardStatusLabelsSchema,
  ticketBoardTriageLabelsSchema,
} from '@rogo/api-schemas';
import { z } from 'zod';

import type {
  TicketBoardConnection,
  TicketBoardConnections,
  TicketBoardConnectionWrite,
  TicketBoardMap,
} from '../../../core/ports/TicketBoardConnections.port.js';
import type { ProductDatabase } from './product-write.js';

const nullableId = z.string().nullable();
const labelsSchema = z.array(z.string());

const modulesSchema = z.array(
  z.object({
    itemId: z.string(),
    name: z.string(),
    description: z.string(),
    used: z.boolean(),
    builtByRogo: z.boolean(),
    productItemId: nullableId.default(null),
    parentItemId: nullableId,
    ownerId: nullableId,
    projectId: nullableId,
    repositoryId: nullableId,
  }),
);

interface Row {
  severityLabels: string[];
  newWorkGroupId: string | null;
  triageLabels: Prisma.JsonValue;
  statusLabels: Prisma.JsonValue;
  closedLabels: Prisma.JsonValue;
  ticketTypeLabels: Prisma.JsonValue;
  devTypeLabels: Prisma.JsonValue;
  modules: Prisma.JsonValue;
  catchAllItemId: string | null;
  catchAllOwnerId: string | null;
  mirrorWorkFrom: Date | null;
  id: string;
  customerId: string;
  provider: string;
  ticketsBoardId: string;
  developmentBoardId: string;
  columns: Prisma.JsonValue;
  tokenSealed: string | null;
  systemId: string;
  triageFrom: Date;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

function connectionOf(row: Row): TicketBoardConnection {
  if (row.provider !== 'monday')
    throw new Error(`Unsupported ticket board provider ${row.provider}`);
  const columns = ticketBoardColumnsSchema.safeParse(row.columns);
  const labels = ticketBoardTriageLabelsSchema.safeParse(row.triageLabels);
  const modules = modulesSchema.parse(row.modules);
  const statusLabels = ticketBoardStatusLabelsSchema.parse(row.statusLabels);
  const reconnectNeeded =
    !columns.success ||
    !labels.success ||
    !row.newWorkGroupId ||
    !statusLabels.Queued ||
    !statusLabels.Done ||
    modules.some((m) => m.used && !m.productItemId);
  return {
    reconnectNeeded,
    severityLabels: row.severityLabels,
    newWorkGroupId: row.newWorkGroupId ?? '',
    id: row.id,
    customerId: row.customerId,
    provider: 'monday',
    ticketsBoardId: row.ticketsBoardId,
    developmentBoardId: row.developmentBoardId,
    triageLabels: labels.data ?? { untriaged: [], triaged: '', duplicate: '', done: '' },
    statusLabels,
    closedLabels: labelsSchema.parse(row.closedLabels),
    ticketTypeLabels: labelsSchema.parse(row.ticketTypeLabels),
    devTypeLabels: labelsSchema.parse(row.devTypeLabels),
    modules,
    catchAllItemId: row.catchAllItemId,
    catchAllOwnerId: row.catchAllOwnerId,
    mirrorWorkFrom: row.mirrorWorkFrom,
    columns: columns.data ?? {
      ticketParent: '',
      ticketDetail: '',
      ticketProduct: '',
      ticketSeverity: '',
      devParent: '',
      devDescription: '',
      devProduct: '',
      ...ticketBoardColumnsSchema
        .omit({
          ticketParent: true,
          ticketDetail: true,
          ticketProduct: true,
          ticketSeverity: true,
          devParent: true,
          devDescription: true,
          devProduct: true,
        })
        .strip()
        .parse(row.columns),
    },
    tokenSealed: row.tokenSealed,
    systemId: row.systemId,
    triageFrom: row.triageFrom,
    enabled: row.enabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const json = (value: unknown): Prisma.InputJsonValue =>
  structuredClone(value) as Prisma.InputJsonValue;

export class PrismaTicketBoardConnections implements TicketBoardConnections {
  constructor(private readonly db: ProductDatabase) {}

  get(id: string): Promise<TicketBoardConnection | null> {
    return this.db.$transaction(async (tx) => {
      const row = await tx.productTicketBoardConnection.findUnique({ where: { id } });
      return row === null ? null : connectionOf(row);
    });
  }

  ofCustomer(customerId: string): Promise<TicketBoardConnection[]> {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productTicketBoardConnection.findMany({
        where: { customerId },
        orderBy: { createdAt: 'asc' },
      });
      return rows.map((row) => connectionOf(row));
    });
  }

  enabled(): Promise<TicketBoardConnection[]> {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productTicketBoardConnection.findMany({
        where: { enabled: true, catchAllItemId: { not: null } },
        orderBy: { createdAt: 'asc' },
      });
      return rows.map((row) => connectionOf(row)).filter((row) => !row.reconnectNeeded);
    });
  }

  connect(write: TicketBoardConnectionWrite): Promise<TicketBoardConnection> {
    const changed = {
      developmentBoardId: write.developmentBoardId,
      columns: json(write.columns),
      severityLabels: [...write.severityLabels],
      newWorkGroupId: write.newWorkGroupId,
      triageLabels: json(write.triageLabels),
      statusLabels: json(write.statusLabels),
      closedLabels: json(write.closedLabels),
      ticketTypeLabels: json(write.ticketTypeLabels),
      devTypeLabels: json(write.devTypeLabels),
      modules: json(write.modules),
      catchAllItemId: write.catchAllItemId,
      catchAllOwnerId: write.catchAllOwnerId,
      mirrorWorkFrom: write.mirrorWorkFrom,
      systemId: write.systemId,
      enabled: write.enabled,
      ...(write.tokenSealed !== undefined && { tokenSealed: write.tokenSealed }),
    };
    return this.db.$transaction(async (tx) => {
      const row = await tx.productTicketBoardConnection.upsert({
        where: {
          customerId_provider_ticketsBoardId: {
            customerId: write.customerId,
            provider: 'monday',
            ticketsBoardId: write.ticketsBoardId,
          },
        },
        create: {
          customerId: write.customerId,
          provider: 'monday',
          ticketsBoardId: write.ticketsBoardId,
          triageFrom: write.triageFrom,
          tokenSealed: write.tokenSealed ?? null,
          ...changed,
        },
        update: changed,
      });
      return connectionOf(row);
    });
  }

  setMap(id: string, map: TicketBoardMap): Promise<TicketBoardConnection | null> {
    return this.db.$transaction(async (tx) => {
      const { count } = await tx.productTicketBoardConnection.updateMany({
        where: { id },
        data: {
          modules: json(map.modules),
          catchAllItemId: map.catchAllItemId,
          catchAllOwnerId: map.catchAllOwnerId,
        },
      });
      if (count === 0) return null;
      const row = await tx.productTicketBoardConnection.findUnique({ where: { id } });
      return row === null ? null : connectionOf(row);
    });
  }
}
