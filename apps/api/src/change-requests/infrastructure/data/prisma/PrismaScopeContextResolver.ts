// One Prisma findUnique with a six-deep include chain: CR → repository →
// project → product → customer → client. The result hydrates ScopeContext,
// used by IWorkflowDefinitionService.resolveDefault and by the per-run cost
// line the dashboards roll up.
//
// The client row is included for its NAME alone — `clientId` was always on the
// customer. One more join on an indexed FK, against a query that already walks
// five levels, so the named dimension costs a rounding error and saves every
// reader a lookup table.

import type { PrismaClient } from '@prisma/client';

import { ChangeRequestNotFoundError } from '../../../../shared/core/domain/errors.js';
import type { ScopeContext } from '../../../core/domain/workflow.js';
import type { IScopeContextResolver } from '../../../core/ports/ScopeContextResolver.port.js';

export class PrismaScopeContextResolver implements IScopeContextResolver {
  constructor(private readonly prisma: PrismaClient) {}

  async resolve(crId: string): Promise<ScopeContext> {
    const cr = await this.prisma.changeRequest.findUnique({
      where: { id: crId },
      include: {
        repository: {
          include: {
            project: {
              include: { product: { include: { customer: { include: { client: true } } } } },
            },
          },
        },
      },
    });
    if (!cr) throw new ChangeRequestNotFoundError(crId);
    const { project } = cr.repository;
    const { product } = project;
    const { customer } = product;
    return {
      changeRequestId: cr.id,
      repositoryId: cr.repositoryId,
      repositoryName: cr.repository.name,
      projectId: project.id,
      projectName: project.name,
      productId: product.id,
      productName: product.name,
      customerId: customer.id,
      customerName: customer.name,
      clientId: customer.clientId,
      clientName: customer.client.name,
    };
  }
}
