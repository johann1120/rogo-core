// "These may run together" (_plans/functional-areas/functional-area-hierarchy.md, Phase 5, 5.4):
// what a grant checks before the Dispatcher's store keeps it (`DispatchService.grant`, which the
// route and the agent interface's `allow_together` both call). Both change requests are the
// customer's, in one repository or in repositories a capability joins; the earlier one is started
// work (started or claimed, and its merge not seen) and neither has ended; the later one's scope
// is the one the person saw (`declared`, else 409 `SCOPE_CHANGED`). The permission is kept with
// what it was granted on — both change requests' declared functional areas as they are now, and
// where the two meet — so it lapses when either scope changes or new pairs come to meet (the
// hold module's `permitted` compares them).
//
// Read through the ports the Dispatcher already reads: the change requests' summaries (status,
// claim, repository) from the CR workflow, the declared and changed functional areas and the
// customer's repositories from its work in flight (completed ones whose merge is not seen
// included), the joins from the capability map.

import type { CrStatus, GrantPermissionBody, InFlightChangeRequestItem } from '@rogo/api-schemas';
import type {
  ChangeRequestGateway,
  ChangeRequestSummary,
} from '../../change-requests/core/ports/ChangeRequestGateway.port.js';
import type { Viewer } from '../../shared/core/domain/access-scope.js';
import { areasMetOf, declaredKeyOf, type PermissionParty } from './overlap/hold.js';
import type { CapabilityMap } from './ports/CapabilityMap.port.js';
import type {
  IDispatchStore,
  PermissionWrite,
  StoredPermission,
} from './ports/DispatchStore.port.js';
import type { WorkInFlight } from './ports/WorkInFlight.port.js';

export type PermissionRefusal =
  // No such change request among the customer's.
  | 'NOT_FOUND'
  // The earlier one is a draft nobody claimed: there is nothing to run beside yet.
  | 'NOT_STARTED'
  // One of them failed or was cancelled, or the later one completed: nothing waits.
  | 'ENDED'
  // Different repositories that no capability joins: their work never meets.
  | 'NOT_JOINED'
  // The later one's declared functional areas are no longer those the person saw.
  | 'SCOPE_CHANGED';

export class PermissionRefusedError extends Error {
  constructor(
    readonly refusal: PermissionRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'PermissionRefusedError';
  }
}

export interface PermissionDeps {
  store: Pick<IDispatchStore, 'mergesSeen'>;
  work: WorkInFlight;
  gateway: Pick<ChangeRequestGateway, 'summaries'>;
  capabilities: CapabilityMap;
}

const ENDED: ReadonlySet<CrStatus> = new Set<CrStatus>(['failed', 'cancelled']);

function started(summary: ChangeRequestSummary): boolean {
  return summary.status !== 'draft' || summary.startedBy !== null;
}

// One side of the pair as the hold reads it, from the in-flight view.
function partyOf(item: InFlightChangeRequestItem): PermissionParty {
  return {
    id: item.id,
    repositoryId: item.repositoryId,
    declared: [...item.areas.declared],
    designed: [...(item.areas.designed ?? [])],
    files: item.areas.files ?? null,
    changed: item.areas.changed.map((c) => ({
      functionalAreaId: c.areaId,
      viaHubsOnly: c.viaHubsOnly === true,
    })),
  };
}

const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
  a.join('\n') === b.join('\n');

// A live permission that says what this grant would: the same pair, kept with the same declared
// functional areas on both sides and where they meet. A repeat of it changes nothing.
export function sameGrant(permission: StoredPermission, write: PermissionWrite): boolean {
  return (
    permission.earlierChangeRequestId === write.earlierChangeRequestId &&
    permission.laterChangeRequestId === write.laterChangeRequestId &&
    sameIds(permission.declaredAtGrant, write.declaredAtGrant) &&
    sameIds(permission.earlierDeclaredAtGrant, write.earlierDeclaredAtGrant) &&
    sameIds(permission.metAtGrant, write.metAtGrant)
  );
}

// What a grant keeps, once every check passed; the store keeps it (`DispatchService.grant`).
export async function permissionWriteOf(
  deps: PermissionDeps,
  body: GrantPermissionBody,
  grantedBy: string,
  viewer: Viewer,
): Promise<PermissionWrite> {
  const { customerId, earlierChangeRequestId, laterChangeRequestId } = body;
  const seen = await deps.store.mergesSeen(customerId);
  const [work, summaries] = await Promise.all([
    // With the completed ones whose merge is not seen: an earlier one may be one of those.
    deps.work.of(customerId, viewer, { unmerged: { seen: seen.map((m) => m.changeRequestId) } }),
    deps.gateway.summaries([earlierChangeRequestId, laterChangeRequestId], viewer),
  ]);
  const byId = new Map(summaries.map((s) => [s.id, s]));
  const theirs = (id: string): ChangeRequestSummary => {
    const summary = byId.get(id);
    if (summary === undefined || work.view.repositories[summary.repositoryId] === undefined) {
      throw new PermissionRefusedError(
        'NOT_FOUND',
        `Change request ${id} is not one of customer ${customerId}'s`,
      );
    }
    return summary;
  };
  const earlier = theirs(earlierChangeRequestId);
  const later = theirs(laterChangeRequestId);

  if (!started(earlier)) {
    throw new PermissionRefusedError(
      'NOT_STARTED',
      `${earlier.displayNumber} has not started: there is nothing to run beside`,
    );
  }
  for (const summary of [earlier, later]) {
    if (ENDED.has(summary.status)) {
      throw new PermissionRefusedError('ENDED', `${summary.displayNumber} has ${summary.status}`);
    }
  }
  const itemOf = (id: string): InFlightChangeRequestItem | undefined => {
    const item = work.view.items.find((i) => i.type === 'change_request' && i.id === id);
    return item?.type === 'change_request' ? item : undefined;
  };
  const laterItem = itemOf(later.id);
  if (later.status === 'completed' || laterItem === undefined || laterItem.state === 'done') {
    throw new PermissionRefusedError(
      'ENDED',
      `${later.displayNumber} is not open work: nothing waits`,
    );
  }
  // A completed earlier one whose merge was seen is no longer started work: nothing to run beside.
  const earlierItem = itemOf(earlier.id);
  if (earlierItem === undefined) {
    throw new PermissionRefusedError(
      'ENDED',
      `${earlier.displayNumber} is no longer started work: its merge was seen`,
    );
  }
  const capabilities = await deps.capabilities.of(customerId);
  if (earlier.repositoryId !== later.repositoryId) {
    const joined = capabilities.some((capability) => {
      const repositories = new Set(capability.members.map((m) => m.repositoryId));
      return repositories.has(earlier.repositoryId) && repositories.has(later.repositoryId);
    });
    if (!joined) {
      throw new PermissionRefusedError(
        'NOT_JOINED',
        `${earlier.displayNumber} and ${later.displayNumber} are in repositories no capability joins`,
      );
    }
  }

  // The keys the hold compares with: resolved through each repository's tree, deduped, sorted.
  const declaredAtGrant = declaredKeyOf(
    work.trees.get(later.repositoryId),
    laterItem.areas.declared,
  );
  if (
    body.declared !== undefined &&
    !sameIds(declaredKeyOf(work.trees.get(later.repositoryId), body.declared), declaredAtGrant)
  ) {
    throw new PermissionRefusedError(
      'SCOPE_CHANGED',
      `${later.displayNumber}'s functional areas changed since they were shown: ${declaredAtGrant.join(', ') || 'none'} now`,
    );
  }
  const earlierParty = partyOf(earlierItem);
  const laterParty = partyOf(laterItem);
  return {
    customerId,
    repositoryId: later.repositoryId,
    earlierChangeRequestId: earlier.id,
    laterChangeRequestId: later.id,
    declaredAtGrant,
    earlierDeclaredAtGrant: declaredKeyOf(
      work.trees.get(earlier.repositoryId),
      earlierItem.areas.declared,
    ),
    // Where they meet now: the permission lapses once they meet anywhere else.
    metAtGrant: areasMetOf({ trees: work.trees, capabilities }, earlierParty, laterParty),
    grantedBy,
  };
}
