// Model uses, from the browser (_plans/jev/jev-pilots-implementation.md 2.11, 2.12):
// `/api/model-uses`. The page reads the list on the server; from here it saves one use's model
// and fallbacks, and the api answers the use as it then stands. A refusal is a 422 naming the
// field (an entry gone or disabled, a wire the use does not take, a fallback repeated or over
// two), said beside the use.

import type { ModelUse, PutModelUseBody } from '@rogo/api-schemas';

import { type BrowserApi, browserFetch } from '../../shared/lib/browserApi';

export async function saveModelUse(
  api: BrowserApi,
  useId: string,
  body: PutModelUseBody,
): Promise<ModelUse> {
  const envelope = await browserFetch<{ data: ModelUse }>(
    api,
    `/api/model-uses/${encodeURIComponent(useId)}`,
    { method: 'PUT', body: JSON.stringify(body) },
  );
  return envelope.data;
}
