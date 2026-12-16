// Model uses — server component (_plans/jev/jev-pilots-implementation.md 2.12). Reads every
// model use the api's catalog has — the places that call a model directly, not through an
// agent — with each one's model, fallbacks, what it may be set to and each entry's route state
// on this box; the client view saves a use's choice, then reads the page again.

import type { ModelUse } from '@rogo/api-schemas';

import { serverFetch } from '@/shared/lib/serverFetch';

import { ModelUsesView } from './ModelUsesView';

export default async function ModelUsesPage() {
  const uses = await serverFetch<{ data: ModelUse[] }>('/api/model-uses');
  return <ModelUsesView uses={uses.data} />;
}
