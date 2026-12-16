import { z } from 'zod';

// "These may run together" (_plans/functional-areas/functional-area-hierarchy.md, Phase 5, 5.4):
// a person lets the later change request start, or keep running, beside the earlier one although
// their functional areas meet. It is kept with both change requests' declared functional areas and
// where the two met when granted, and lapses when either scope changes or new pairs come to meet.
// Never a dismissal: a dismissal hides a finding, a permission lets work start.

// A live permission (not revoked).
export const dispatchPermissionSchema = z.object({
  id: z.uuid(),
  customerId: z.uuid(),
  // The later change request's repository.
  repositoryId: z.uuid(),
  earlierChangeRequestId: z.uuid(),
  laterChangeRequestId: z.uuid(),
  // The later change request's declared functional area ids when it was granted, sorted.
  declaredAtGrant: z.array(z.string()),
  grantedBy: z.string(),
  grantedAt: z.string(),
});
export type DispatchPermission = z.infer<typeof dispatchPermissionSchema>;

// `GET /api/dispatch/permissions?customerId=`: the ones in force, oldest first — not revoked,
// not lapsed, and both change requests still work: the earlier one started and its merge not
// seen, the later one open.
export const dispatchPermissionsResponseSchema = z.object({
  data: z.array(dispatchPermissionSchema),
});

// `POST /api/dispatch/permissions`: the earlier one must have started; both must be the
// customer's, in one repository or in repositories a capability joins. A second grant for the
// pair replaces the first. `declared`: the later one's declared functional areas as the person
// saw them (the report's `allow.permission.declared`); when they are no longer the later one's
// scope now, the grant is refused 409 `SCOPE_CHANGED` — a person never grants on a scope they
// did not see.
export const grantPermissionBodySchema = z
  .object({
    customerId: z.uuid(),
    earlierChangeRequestId: z.uuid(),
    laterChangeRequestId: z.uuid(),
    declared: z.array(z.string()).optional(),
  })
  .refine((body) => body.earlierChangeRequestId !== body.laterChangeRequestId, {
    message: 'A change request needs no permission to run beside itself',
    path: ['laterChangeRequestId'],
  });
export type GrantPermissionBody = z.infer<typeof grantPermissionBodySchema>;

export const dispatchPermissionResponseSchema = z.object({ data: dispatchPermissionSchema });

// `DELETE /api/dispatch/permissions/:id?customerId=`: 204, or 404 when no live permission has
// that id in that customer.
export const revokePermissionParamsSchema = z.object({ id: z.uuid() });
export const revokePermissionQuerySchema = z.object({ customerId: z.uuid() });

// `POST /api/dispatch/released`: a person says a completed change request's pull request will
// not merge (closed unmerged), so the work that waits for it is released as if its merge were
// seen. Only for a completed change request still counted as unmerged: 404 when it is not the
// customer's, 409 `NOT_UNMERGED` otherwise. 204.
export const releaseUnmergedBodySchema = z.object({
  customerId: z.uuid(),
  changeRequestId: z.uuid(),
});
export type ReleaseUnmergedBody = z.infer<typeof releaseUnmergedBodySchema>;
