// Agents, from the browser. The api is the one place an agent's name is computed
// (_plans/llm-provider-design/design.md, D12): the create form asks it what an agent with the
// picked attributes would be called, and whether one already is.

import type { AgentNamePreview, Effort, SubscriptionLink } from '@rogo/api-schemas';

import { type BrowserApi, browserFetch } from '../../shared/lib/browserApi';

interface Envelope<T> {
  data: T;
}

export interface NamePreviewQuery {
  /** The catalog profile the agent is written from: its run shape. */
  readonly profile: string;
  /** Null sends none: the harness's own default. */
  readonly effort: Effort | null;
  readonly fast?: boolean | undefined;
  /** The model entry a routed harness runs; absent for one that is not routed. */
  readonly modelEntryId?: string | undefined;
  /** The subscription chain's fallbacks (subscription-fallback D4); absent or empty: none. */
  readonly subscriptionFallbacks?: readonly SubscriptionLink[] | undefined;
}

/** The query string the preview is asked with — also what tells two previews apart. */
export function namePreviewParams(query: NamePreviewQuery): string {
  const params = new URLSearchParams({ type: 'model', profile: query.profile });
  if (query.effort !== null) params.set('effort', query.effort);
  if (query.fast === true) params.set('fast', 'true');
  if (query.modelEntryId !== undefined) params.set('modelEntryId', query.modelEntryId);
  if (query.subscriptionFallbacks !== undefined && query.subscriptionFallbacks.length > 0) {
    params.set('subscriptionFallbacks', JSON.stringify(query.subscriptionFallbacks));
  }
  return params.toString();
}

/** `GET /api/agents/name-preview`: the name, and whether another agent has it. */
export async function previewAgentName(
  api: BrowserApi,
  params: string,
  signal?: AbortSignal,
): Promise<AgentNamePreview> {
  const envelope = await browserFetch<Envelope<AgentNamePreview>>(
    api,
    `/api/agents/name-preview?${params}`,
    signal === undefined ? {} : { signal },
  );
  return envelope.data;
}
