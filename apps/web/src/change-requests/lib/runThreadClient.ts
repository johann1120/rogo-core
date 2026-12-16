// A headless run's thread, read over the base conversation's events route
// (_plans/mvp-rework/04-join-any-session.md, "Watching a headless run"; the route is 02's,
// `GET /api/conversations/:id/events`). The conversation's key is `step:<conversationId>` — the
// step's session key, whose room the run's events are relayed to.

import type { SessionEvent } from '@rogo/api-schemas';

import type { FeatureSessionSource } from '../../agent-execution/components/agent-session/useSession';
import { type BrowserApi, browserFetch } from '../../shared/lib/browserApi';

interface Envelope<T> {
  data: T;
}

export function runThreadKey(conversationId: string): string {
  return `step:${conversationId}`;
}

export function runThreadSource(api: BrowserApi, conversationId: string): FeatureSessionSource {
  return {
    key: runThreadKey(conversationId),
    loadEvents: async (opts) => {
      const query = new URLSearchParams({ limit: String(opts.limit) });
      if (opts.since !== undefined) query.set('since', String(opts.since));
      const envelope = await browserFetch<Envelope<{ events: SessionEvent[] }>>(
        api,
        `/api/conversations/${encodeURIComponent(conversationId)}/events?${query.toString()}`,
      );
      return { events: envelope.data.events };
    },
  };
}
