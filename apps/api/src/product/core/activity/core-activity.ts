import {
  type SiteAskActivity,
  SiteAskNotFound,
} from '../../../agent-execution/core/assist/site-ask-reads.js';
import { askRefOf } from '../../../agent-execution/core/assist/starts.js';
import { askSiteOf } from '../../../shared/core/domain/ask-access.js';
import type { GrantPlace, Place } from '../../../shared/core/domain/permission.js';
import type { RequestReads } from '../../../work-tracking/core/ports/RequestReads.port.js';
import {
  type LandedRequest,
  WorkActivity,
  type WorkActivityDeps,
  WorkActivityWindowError,
} from './work-activity.js';

interface Ask {
  id: string;
  purpose: string;
  customerId: string | null;
  ref: unknown;
  askAccess?: string;
}

interface CoreActivityDeps extends Pick<WorkActivityDeps, 'org' | 'moves'> {
  requests: Pick<RequestReads, 'current'>;
  placeOf: (id: string) => Promise<Place | null>;
  grants: (sub: string) => Promise<{
    personId?: string | undefined;
    placesWith(permission: 'work.view'): readonly GrantPlace[];
  }>;
  intake: (id: string) => Promise<{ customerId: string | null; workItemId: string } | null>;
  owner: (id: string) => Promise<{ customerId: string; projectIds: readonly string[] } | null>;
}

async function subjectProduct(deps: CoreActivityDeps, conversation: Ask, customerId: string) {
  const place = await deps.placeOf(conversation.id);
  if (place?.customerId !== customerId) return null;
  if (place.productId) return place.productId;
  const ref = askRefOf(conversation.ref);
  if (!ref?.subjectId) return null;
  let workItemId = ref.subjectId;
  if (ref.kind === 'intake') {
    const intake = await deps.intake(ref.subjectId);
    if (intake?.customerId !== customerId) return null;
    workItemId = intake.workItemId;
  } else if (ref.kind !== 'work_item') return null;
  const owner = await deps.owner(workItemId);
  if (owner?.customerId !== customerId || owner.projectIds.length === 0) return null;
  const products = await deps.org.products(customerId);
  const matches = products.filter(
    (product) =>
      product.customerId === customerId &&
      owner.projectIds.every((id) => product.projects.some((project) => project.id === id)),
  );
  return matches.length === 1 ? (matches[0]?.id ?? null) : null;
}

function coreRequests(requests: CoreActivityDeps['requests']): WorkActivityDeps['requests'] {
  return async ({ customerId, projectIds }, me, ids, since) => {
    const found = new Map<string, LandedRequest>();
    if (!projectIds?.length) return found;
    const wanted = new Set(ids);
    const rows = await requests.current({ customerId, projectIds, me }, since);
    for (const row of rows) {
      if (row.projectIds.length === 0 || !row.projectIds.every((id) => projectIds.includes(id)))
        continue;
      for (const id of row.changeRequestIds)
        if (wanted.has(id))
          found.set(id, { title: row.title, number: row.number, requestedBy: row.createdBy.name });
    }
    return found;
  };
}

export function coreActivity(deps: CoreActivityDeps) {
  const activity = new WorkActivity({
    org: deps.org,
    moves: deps.moves,
    requests: coreRequests(deps.requests),
  });
  return async (conversation: Ask) => {
    const { customerId } = conversation;
    if (
      conversation.purpose !== 'assist' ||
      !customerId ||
      conversation.askAccess === 'site' ||
      askSiteOf(conversation.ref) !== null
    )
      return null;
    const productId = await subjectProduct(deps, conversation, customerId);
    if (!productId) return null;
    return async (
      sub: string,
      window: { since: string; until?: string },
    ): Promise<SiteAskActivity> => {
      if ((await subjectProduct(deps, conversation, customerId)) !== productId)
        throw new SiteAskNotFound();
      const grants = await deps.grants(sub);
      const products = await deps.org.products(customerId, grants.placesWith('work.view'));
      const product = products.find((p) => p.id === productId && p.customerId === customerId);
      if (!product?.projects.length) throw new SiteAskNotFound();
      const projectIds = product.projects.map((p) => p.id);
      try {
        const { rows, totals, cut, since, until } = await activity.of(
          { customerId, productId, projectIds },
          grants.personId ?? sub,
          window,
        );
        return { rows, totals, cut, since, until };
      } catch (error) {
        if (error instanceof WorkActivityWindowError) throw new SiteAskNotFound();
        throw error;
      }
    };
  };
}
