// Work items from the browser: the routes under `/api/work-items`, `/api/tenants`,
// the functional areas every picker reads
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunks 1–3), and a
// System's proposed work items under `/api/work-item-proposals`
// (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.8). Each
// call takes the api from `useBrowserApi()` and, where a newer call should win,
// an AbortSignal.

import type {
  AidDraft,
  ChangeRequestSearchResult,
  ChangeRequestSummary,
  ChoicesResponse,
  FunctionalAreasResponse,
  InFlightWorkItemAreas,
  SimilarWorkSuggestion,
  SuggestedFunctionalArea,
  TenantsResponse,
  WorkItem,
  WorkItemChangeRequestsView,
  WorkItemInput,
  WorkItemLinkResponse,
  WorkItemListQuery,
  WorkItemListResponse,
  WorkItemOrderView,
  WorkItemProblem,
  WorkItemProposalFiled,
  WorkItemProposalListStatus,
  WorkItemProposalWire,
  WorkItemStatusBody,
} from '@rogo/api-schemas';
import { z } from 'zod';

import { type BrowserApi, BrowserApiError, browserFetch } from '../../shared/lib/browserApi';

interface Envelope<T> {
  data: T;
}

// A `{ data }` response's data.
async function dataOf<T>(pending: Promise<Envelope<T>>): Promise<T> {
  const envelope = await pending;
  return envelope.data;
}

const q = (value: string): string => encodeURIComponent(value);

const withSignal = (signal: AbortSignal | undefined): RequestInit =>
  signal === undefined ? {} : { signal };

export function fetchTenants(api: BrowserApi): Promise<TenantsResponse> {
  return dataOf(browserFetch<Envelope<TenantsResponse>>(api, '/api/tenants'));
}

export function fetchChoices(api: BrowserApi, customerId: string): Promise<ChoicesResponse> {
  return dataOf(
    browserFetch<Envelope<ChoicesResponse>>(
      api,
      `/api/work-items/choices?customerId=${q(customerId)}`,
    ),
  );
}

export async function fetchFunctionalAreas(
  api: BrowserApi,
  repositoryIds: readonly string[],
  signal?: AbortSignal,
): Promise<FunctionalAreasResponse> {
  if (repositoryIds.length === 0) return { repositories: [], unknownRepositoryIds: [] };
  const ids = repositoryIds.map((id) => q(id)).join(',');
  return dataOf(
    browserFetch<Envelope<FunctionalAreasResponse>>(
      api,
      `/api/functional-areas?repositoryIds=${ids}`,
      withSignal(signal),
    ),
  );
}

// The list's query string: the customer, and each filter comma-separated.
export function workItemListPath(query: WorkItemListQuery): string {
  const params = new URLSearchParams({ customerId: query.customerId });
  for (const key of ['kind', 'status', 'functionalArea', 'projectId'] as const) {
    // eslint-disable-next-line security/detect-object-injection -- a fixed key from the list above
    const values = query[key];
    if (values !== undefined && values.length > 0) params.set(key, values.join(','));
  }
  if (query.q !== undefined && query.q.trim() !== '') params.set('q', query.q.trim());
  return `/api/work-items?${params.toString()}`;
}

export function fetchWorkItems(
  api: BrowserApi,
  query: WorkItemListQuery,
  signal?: AbortSignal,
): Promise<WorkItemListResponse> {
  return browserFetch<WorkItemListResponse>(api, workItemListPath(query), withSignal(signal));
}

export function fetchWorkItem(api: BrowserApi, customerId: string, id: string): Promise<WorkItem> {
  return dataOf(
    browserFetch<Envelope<WorkItem>>(api, `/api/work-items/${q(id)}?customerId=${q(customerId)}`),
  );
}

export function createWorkItem(api: BrowserApi, input: WorkItemInput): Promise<WorkItem> {
  return dataOf(
    browserFetch<Envelope<WorkItem>>(api, '/api/work-items', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  );
}

export function updateWorkItem(
  api: BrowserApi,
  id: string,
  input: WorkItemInput,
  updatedAt: string,
): Promise<WorkItem> {
  return dataOf(
    browserFetch<Envelope<WorkItem>>(api, `/api/work-items/${q(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ ...input, updatedAt }),
    }),
  );
}

export function setWorkItemStatus(
  api: BrowserApi,
  id: string,
  body: WorkItemStatusBody,
): Promise<WorkItem> {
  return dataOf(
    browserFetch<Envelope<WorkItem>>(api, `/api/work-items/${q(id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  );
}

export async function deleteWorkItem(
  api: BrowserApi,
  customerId: string,
  id: string,
): Promise<void> {
  await browserFetch<undefined>(api, `/api/work-items/${q(id)}?customerId=${q(customerId)}`, {
    method: 'DELETE',
  });
}

// ── a work item's change requests (stage 2, chunk 4d) ───────────────────────

export function fetchWorkItemChangeRequests(
  api: BrowserApi,
  customerId: string,
  id: string,
  signal?: AbortSignal,
): Promise<WorkItemChangeRequestsView> {
  return dataOf(
    browserFetch<Envelope<WorkItemChangeRequestsView>>(
      api,
      `/api/work-items/${q(id)}/change-requests?customerId=${q(customerId)}`,
      withSignal(signal),
    ),
  );
}

// Start a draft through the chain (stage 4, 7a: `startLinked`), which carries the notes of what
// it comes after; `anyway` for Start anyway on one whose predecessor ended.
export async function startLinkedChangeRequest(
  api: BrowserApi,
  customerId: string,
  changeRequestId: string,
  anyway: boolean,
): Promise<void> {
  const anywayQuery = anyway ? '&anyway=true' : '';
  await browserFetch<unknown>(
    api,
    `/api/work-items/change-requests/${q(changeRequestId)}/start?customerId=${q(customerId)}${anywayQuery}`,
    { method: 'POST', body: JSON.stringify({}) },
  );
}

// What its change requests changed, per functional area; an Initiative's,
// over its Epics (stage 3, 5c). The Dashboard's route: the pane composes it
// beside the work item, as it does its change requests.
export function fetchWorkItemChangedAreas(
  api: BrowserApi,
  customerId: string,
  id: string,
  signal?: AbortSignal,
): Promise<InFlightWorkItemAreas> {
  return dataOf(
    browserFetch<Envelope<InFlightWorkItemAreas>>(
      api,
      `/api/in-flight/areas/work-item/${q(id)}?customerId=${q(customerId)}`,
      withSignal(signal),
    ),
  );
}

// The CRs of its repositories a person may link, by number or by words; with
// `scope: 'customer'`, every repository of the customer: what a change request
// may come after (stage 4, 7a).
export function searchLinkableChangeRequests(
  api: BrowserApi,
  customerId: string,
  id: string,
  query: string,
  signal?: AbortSignal,
  scope: 'work_item' | 'customer' = 'work_item',
): Promise<ChangeRequestSearchResult[]> {
  const scoped = scope === 'customer' ? '&scope=customer' : '';
  return dataOf(
    browserFetch<Envelope<ChangeRequestSearchResult[]>>(
      api,
      `/api/work-items/${q(id)}/change-requests/search?customerId=${q(customerId)}&q=${q(query.trim())}${scoped}`,
      withSignal(signal),
    ),
  );
}

export function linkChangeRequest(
  api: BrowserApi,
  id: string,
  body: {
    customerId: string;
    changeRequestId: string;
    covers: readonly string[];
    after?: readonly string[];
    updatedAt: string;
  },
): Promise<WorkItemLinkResponse> {
  return dataOf(
    browserFetch<Envelope<WorkItemLinkResponse>>(
      api,
      `/api/work-items/${q(id)}/change-requests/link`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  );
}

export function unlinkChangeRequest(
  api: BrowserApi,
  id: string,
  body: { customerId: string; changeRequestId: string },
): Promise<WorkItemLinkResponse> {
  return dataOf(
    browserFetch<Envelope<WorkItemLinkResponse>>(
      api,
      `/api/work-items/${q(id)}/change-requests/unlink`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  );
}

// Make it an Epic: RQ-22 becomes E-22 (the intake screen calls it, chunk 4f).
export function convertToEpic(
  api: BrowserApi,
  id: string,
  body: { customerId: string; projectIds: readonly string[]; updatedAt: string },
): Promise<WorkItem> {
  return dataOf(
    browserFetch<Envelope<WorkItem>>(api, `/api/work-items/${q(id)}/convert-to-epic`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  );
}

// ── the chain (stage 4, 7a) ─────────────────────────────────────────────────

// What its change requests come after and what comes after them, in and outside
// the work item, with the notes; what the work item comes after, and what after it.
export function fetchWorkItemOrder(
  api: BrowserApi,
  customerId: string,
  id: string,
  signal?: AbortSignal,
): Promise<WorkItemOrderView> {
  return dataOf(
    browserFetch<Envelope<WorkItemOrderView>>(
      api,
      `/api/work-items/${q(id)}/order?customerId=${q(customerId)}`,
      withSignal(signal),
    ),
  );
}

// A draft comes after another change request of the customer, or its note is
// edited. Answers the later one's work item's order; null when it has none.
export function putChangeRequestOrder(
  api: BrowserApi,
  customerId: string,
  changeRequestId: string,
  afterId: string,
  note: string | null,
): Promise<WorkItemOrderView | null> {
  return dataOf(
    browserFetch<Envelope<WorkItemOrderView | null>>(
      api,
      `/api/work-items/change-requests/${q(changeRequestId)}/after/${q(afterId)}`,
      { method: 'PUT', body: JSON.stringify({ customerId, note }) },
    ),
  );
}

export async function removeChangeRequestOrder(
  api: BrowserApi,
  customerId: string,
  changeRequestId: string,
  afterId: string,
): Promise<void> {
  await browserFetch<undefined>(
    api,
    `/api/work-items/change-requests/${q(changeRequestId)}/after/${q(afterId)}?customerId=${q(customerId)}`,
    { method: 'DELETE' },
  );
}

// A work item comes after another, or its note is edited: answers its order.
export function putWorkItemOrder(
  api: BrowserApi,
  customerId: string,
  id: string,
  afterWorkItemId: string,
  note: string | null,
): Promise<WorkItemOrderView> {
  return dataOf(
    browserFetch<Envelope<WorkItemOrderView>>(
      api,
      `/api/work-items/${q(id)}/after/${q(afterWorkItemId)}`,
      { method: 'PUT', body: JSON.stringify({ customerId, note }) },
    ),
  );
}

export async function removeWorkItemOrder(
  api: BrowserApi,
  customerId: string,
  id: string,
  afterWorkItemId: string,
): Promise<void> {
  await browserFetch<undefined>(
    api,
    `/api/work-items/${q(id)}/after/${q(afterWorkItemId)}?customerId=${q(customerId)}`,
    { method: 'DELETE' },
  );
}

// One change request of the customer by its id, as the search names it, for a
// link that names only its id (the Dispatcher's "Order them"): its number from
// the CR workflow's own route, then the customer's search for that number,
// through the work item. Null when the customer has no such change request.
export async function findChangeRequestOfCustomer(
  api: BrowserApi,
  customerId: string,
  workItemId: string,
  changeRequestId: string,
): Promise<ChangeRequestSearchResult | null> {
  const { crNumber } = await dataOf(
    browserFetch<Envelope<{ crNumber: number }>>(api, `/api/change-requests/${q(changeRequestId)}`),
  );
  const found = await searchLinkableChangeRequests(
    api,
    customerId,
    workItemId,
    String(crNumber),
    undefined,
    'customer',
  );
  return found.find((result) => result.id === changeRequestId) ?? null;
}

// Why the chain refused a write (`ChainRefusedError`), by its code; null for
// any other failure. A row that is gone answers 404 NOT_FOUND.
export type ChainRefusal =
  | 'OUTSIDE_CUSTOMER'
  | 'NOT_A_DRAFT'
  | 'ORDER_CYCLE'
  | 'NOT_A_SOURCE'
  | 'NOT_LINKED'
  | 'NO_SUCH_ORDER';

const CHAIN_REFUSALS: ReadonlySet<string> = new Set([
  'OUTSIDE_CUSTOMER',
  'NOT_A_DRAFT',
  'ORDER_CYCLE',
  'NOT_A_SOURCE',
  'NOT_LINKED',
]);

export function chainRefusalOf(error: unknown): ChainRefusal | null {
  if (!(error instanceof BrowserApiError)) return null;
  if (error.status === 404 && error.code === 'NOT_FOUND') return 'NO_SUCH_ORDER';
  return CHAIN_REFUSALS.has(error.code) ? (error.code as ChainRefusal) : null;
}

// ── what a refused write says ───────────────────────────────────────────────

const problemsDetailsSchema = z.object({
  problems: z.array(z.object({ field: z.string(), message: z.string() })),
});

// The problems of a 422, field by field; null for any other failure.
export function problemsOf(error: unknown): WorkItemProblem[] | null {
  if (!(error instanceof BrowserApiError) || error.code !== 'VALIDATION_FAILED') return null;
  const parsed = problemsDetailsSchema.safeParse(error.details);
  return parsed.success ? parsed.data.problems : null;
}

// The current work item a 409 STALE carries; null for any other failure.
export function staleCurrentOf(error: unknown): WorkItem | null {
  if (!(error instanceof BrowserApiError) || error.code !== 'STALE') return null;
  const details = error.details as { current?: WorkItem } | undefined;
  return details?.current ?? null;
}

// The work items a 409 HAS_DUPLICATES names; null for any other failure.
export function duplicatesOf(
  error: unknown,
): { id: string; displayNumber: string; title: string }[] | null {
  if (!(error instanceof BrowserApiError) || error.code !== 'HAS_DUPLICATES') return null;
  const details = error.details as
    | { duplicates?: { id: string; displayNumber: string; title: string }[] }
    | undefined;
  return details?.duplicates ?? null;
}

// The change requests a 409 HAS_CHANGE_REQUESTS names; null for any other failure.
export function changeRequestsOf(error: unknown): ChangeRequestSummary[] | null {
  if (!(error instanceof BrowserApiError) || error.code !== 'HAS_CHANGE_REQUESTS') return null;
  const details = error.details as { changeRequests?: ChangeRequestSummary[] } | undefined;
  return details?.changeRequests ?? [];
}

// ── the model's aids: `POST /api/work-items/aids/*` (chunk 3b) ───────────────────────
//
// Each takes the draft as far as it has got. A newer question aborts the one
// in flight through `signal` (`useAid`); an answer the model could not give is
// an empty list, never an error.

export async function fetchSimilarWork(
  api: BrowserApi,
  draft: AidDraft,
  signal?: AbortSignal,
): Promise<SimilarWorkSuggestion[]> {
  const { suggestions } = await dataOf(
    browserFetch<Envelope<{ suggestions: SimilarWorkSuggestion[] }>>(
      api,
      '/api/work-items/aids/similar-work',
      { method: 'POST', body: JSON.stringify(draft), ...withSignal(signal) },
    ),
  );
  return suggestions;
}

export async function fetchSuggestedFunctionalAreas(
  api: BrowserApi,
  draft: AidDraft,
  signal?: AbortSignal,
): Promise<SuggestedFunctionalArea[]> {
  const { suggestions } = await dataOf(
    browserFetch<Envelope<{ suggestions: SuggestedFunctionalArea[] }>>(
      api,
      '/api/work-items/aids/suggest-functional-areas',
      { method: 'POST', body: JSON.stringify(draft), ...withSignal(signal) },
    ),
  );
  return suggestions;
}

// ── proposed work items ──

export function fetchProposals(
  api: BrowserApi,
  customerId: string,
  status: WorkItemProposalListStatus = 'open',
): Promise<WorkItemProposalWire[]> {
  return dataOf(
    browserFetch<Envelope<WorkItemProposalWire[]>>(
      api,
      `/api/work-item-proposals?customerId=${q(customerId)}&status=${q(status)}`,
    ),
  );
}

export function fetchProposal(
  api: BrowserApi,
  customerId: string,
  id: string,
): Promise<WorkItemProposalWire> {
  return dataOf(
    browserFetch<Envelope<WorkItemProposalWire>>(
      api,
      `/api/work-item-proposals/${q(id)}?customerId=${q(customerId)}`,
    ),
  );
}

function proposalPost<T>(api: BrowserApi, id: string, action: string, body: object): Promise<T> {
  return dataOf(
    browserFetch<Envelope<T>>(api, `/api/work-item-proposals/${q(id)}/${action}`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  );
}

// Files the draft as the person: in `projectId`, or the project of its change request.
export function acceptProposal(
  api: BrowserApi,
  customerId: string,
  id: string,
  projectId?: string,
): Promise<WorkItemProposalFiled> {
  return proposalPost(api, id, 'accept', {
    customerId,
    ...(projectId !== undefined && { projectId }),
  });
}

// File it: an accept whose filing did not finish.
export function fileProposal(
  api: BrowserApi,
  customerId: string,
  id: string,
): Promise<WorkItemProposalFiled> {
  return proposalPost(api, id, 'file', { customerId });
}

export function declineProposal(
  api: BrowserApi,
  customerId: string,
  id: string,
  note: string,
): Promise<WorkItemProposalWire> {
  return proposalPost(api, id, 'decline', {
    customerId,
    ...(note.trim() !== '' && { note: note.trim() }),
  });
}

export function reconsiderProposal(
  api: BrowserApi,
  customerId: string,
  id: string,
): Promise<WorkItemProposalWire> {
  return proposalPost(api, id, 'reconsider', { customerId });
}
