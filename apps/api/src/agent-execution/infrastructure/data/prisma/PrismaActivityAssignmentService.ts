import type { Prisma, PrismaClient } from '@prisma/client';
import type { UpsertActivityAssignmentInput } from '../../../../change-requests/core/domain/inputs.js';
import { invalidateSystemStatus } from '../../../../platform/core/health/report.js';
import type { ActivityAgent } from '../../../../shared/core/domain/types.js';
import {
  mapActivityAgent,
  WITH_PANEL_MEMBERS,
} from '../../../../shared/infrastructure/data/prisma/mappers.js';
import type {
  IActivityAssignmentService,
  ScopeRef,
} from '../../../core/ports/ActivityAssignmentService.port.js';

export class PrismaActivityAssignmentService implements IActivityAssignmentService {
  constructor(private readonly prisma: PrismaClient) {}

  async listForRepository(repositoryId: string): Promise<ActivityAgent[]> {
    const repo = await this.prisma.repository.findUnique({
      where: { id: repositoryId },
      select: {
        id: true,
        project: {
          select: {
            id: true,
            product: {
              select: { id: true, customer: { select: { id: true, clientId: true } } },
            },
          },
        },
      },
    });
    if (!repo) throw new Error(`Repository ${repositoryId} not found`);
    const customerId = repo.project.product.customer.id;
    const clientId = repo.project.product.customer.clientId;

    const rows = await this.prisma.activityAgent.findMany({
      where: {
        OR: [
          { scopeLevel: 'global' },
          { scopeLevel: 'client', scopeId: clientId },
          { scopeLevel: 'customer', scopeId: customerId },
          { scopeLevel: 'repository', scopeId: repositoryId },
        ],
      },
      include: WITH_PANEL_MEMBERS,
    });
    return rows.map((row) => mapActivityAgent(row));
  }

  async listByScopeRefs(refs: readonly ScopeRef[]): Promise<ActivityAgent[]> {
    if (refs.length === 0) return [];
    const rows = await this.prisma.activityAgent.findMany({
      where: { OR: refs.map((ref) => ({ scopeLevel: ref.scopeLevel, scopeId: ref.scopeId })) },
      include: WITH_PANEL_MEMBERS,
    });
    return rows.map((row) => mapActivityAgent(row));
  }

  async upsert(input: UpsertActivityAssignmentInput): Promise<ActivityAgent> {
    if (input.scopeLevel === 'global' && input.scopeId !== null) {
      throw new Error('global assignments must have scopeId null');
    }
    if (input.scopeLevel !== 'global' && input.scopeId === null) {
      throw new Error(`${input.scopeLevel} assignments require scopeId`);
    }

    // A PUT replaces the row, members included (_plans/review-panels.md, 2.4):
    // the row and its members are written in one transaction, so a reader never
    // sees the new consolidator with the old members, or a row half-seated.
    const memberIds = input.panelMemberIds ?? [];
    const row = await this.prisma.$transaction(async (tx) => {
      const id = await this.writeRow(tx, input);
      // Deleted, then re-created in order: `position` is 0-based and unique per
      // row, as is the agent, so seating over the old members would collide.
      await tx.activityAgentPanelMember.deleteMany({ where: { activityAgentId: id } });
      if (memberIds.length > 0) {
        await tx.activityAgentPanelMember.createMany({
          data: memberIds.map((agentId, position) => ({ activityAgentId: id, position, agentId })),
        });
      }
      return tx.activityAgent.findUniqueOrThrow({ where: { id }, include: WITH_PANEL_MEMBERS });
    });
    // The readiness checks (`assignments.global`, `assignments.independence`)
    // read these rows, and their report is cached behind a short TTL.
    // Invalidating HERE — the one write seam for an assignment — is what makes
    // the banner disappear the moment the operator fixes what it named, rather
    // than seconds later.
    invalidateSystemStatus();
    return mapActivityAgent(row);
  }

  // The row itself, without its members; returns its id.
  private async writeRow(
    tx: Prisma.TransactionClient,
    input: UpsertActivityAssignmentInput,
  ): Promise<string> {
    // Composite-unique includes nullable scopeId — Postgres treats NULLs as
    // distinct, so a Prisma `upsert` keyed on it can't find the global row.
    // Use findFirst + update/create instead (same pattern as the seed script).
    // The level is part of the row's identity (Phase 3): the level-3 row and
    // the every-level row for one activity at one scope are two rows.
    const assuranceLevel = input.assuranceLevel ?? null;
    const existing = await tx.activityAgent.findFirst({
      where: {
        activityType: input.activityType,
        scopeLevel: input.scopeLevel,
        scopeId: input.scopeId,
        assuranceLevel,
      },
      select: { id: true },
    });

    const denorm = denormaliseScope(input.scopeLevel, input.scopeId);

    if (existing) {
      await tx.activityAgent.update({
        where: { id: existing.id },
        data: {
          agentId: input.agentId,
          ...(input.source !== undefined && { source: input.source }),
          ...denorm,
        },
        select: { id: true },
      });
      return existing.id;
    }

    const data: Prisma.ActivityAgentCreateInput = {
      activity: { connect: { activityType: input.activityType } },
      ...(input.agentId !== null && { agent: { connect: { id: input.agentId } } }),
      scopeLevel: input.scopeLevel,
      ...(input.scopeId !== null && { scopeId: input.scopeId }),
      ...(assuranceLevel !== null && { assuranceLevel }),
      source: input.source ?? 'operator',
      ...(denorm.clientId !== null && { client: { connect: { id: denorm.clientId } } }),
      ...(denorm.customerId !== null && {
        customer: { connect: { id: denorm.customerId } },
      }),
      ...(denorm.repositoryId !== null && {
        repository: { connect: { id: denorm.repositoryId } },
      }),
      ...(denorm.changeRequestId !== null && {
        changeRequest: { connect: { id: denorm.changeRequestId } },
      }),
    };
    const created = await tx.activityAgent.create({ data, select: { id: true } });
    return created.id;
  }

  async delete(id: string): Promise<void> {
    await this.prisma.activityAgent.delete({ where: { id } });
    invalidateSystemStatus();
  }
}

function denormaliseScope(
  scopeLevel: UpsertActivityAssignmentInput['scopeLevel'],
  scopeId: string | null,
): {
  clientId: string | null;
  customerId: string | null;
  repositoryId: string | null;
  changeRequestId: string | null;
} {
  return {
    clientId: scopeLevel === 'client' ? scopeId : null,
    customerId: scopeLevel === 'customer' ? scopeId : null,
    repositoryId: scopeLevel === 'repository' ? scopeId : null,
    changeRequestId: scopeLevel === 'change_request' ? scopeId : null,
  };
}
