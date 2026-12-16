// G7 access control + audit for the agent-trace read surface. There is no
// per-user RBAC in this codebase, so "tenant ACL" is enforced on the existing
// client/customer/repository hierarchy: resolve the CR's tenant, honour an
// explicit allowed-tenant filter, and AUDIT every access. The endpoint already
// sits behind the healthAuth machine secret (see server.ts), so reaching here
// means the caller is trusted; the tenant filter scopes a trusted-but-narrowed
// consumer (e.g. an AI scoped to one customer) to its own tenant.

import type { Request } from 'express';

import type { ScopeContext } from '../../../change-requests/core/domain/workflow.js';
import { getScopeContextResolver } from '../../../change-requests/core/ports/ScopeContextResolver.port.js';
import { getLogger } from '../../../logger.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';

// `x-tenant-scope`: comma-separated clientIds the caller is allowed to read.
// Absent → unrestricted (still healthAuth-gated). `x-trace-caller`: free-text
// attribution recorded in the audit line (e.g. an AI agent id).
export async function authorizeTraceAccess(
  crId: string,
  action: string,
  req: Request,
): Promise<ScopeContext> {
  const scope = await getScopeContextResolver().resolve(crId);
  const filter = (req.header('x-tenant-scope') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const caller = req.header('x-trace-caller') ?? 'health-token';
  const allowed = filter.length === 0 || filter.includes(scope.clientId);

  getLogger().info(
    {
      changeRequestId: crId,
      action,
      clientId: scope.clientId,
      customerId: scope.customerId,
      repositoryId: scope.repositoryId,
      caller,
      allowed,
      ...(filter.length > 0 && { tenantFilter: filter }),
    },
    'agent_trace.access',
  );

  if (!allowed) {
    throw new HttpError(
      403,
      'TENANT_FORBIDDEN',
      `agent trace for CR ${crId} is outside the caller's tenant scope`,
      undefined,
      { retriable: false, remediation: 'request a tenant scope that includes this CR' },
    );
  }
  return scope;
}
