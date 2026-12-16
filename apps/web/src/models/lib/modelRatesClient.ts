// Model rates, from the browser (CR-14): `/api/providers/model-rates`. The page reads the list on
// the server; from here it saves a model's complete override, clears it, and reads the list again
// after a save or a clear that failed, since the write may still have landed. Every answer is
// parsed by the shared schema, so a reply of the wrong shape is an error here, not a blank row.
// The model id travels in the body or an encoded query, never the path: it may hold slashes.

import {
  type ModelRateRow,
  type ModelRatesResponse,
  modelRateResponseSchema,
  modelRatesResponseSchema,
  type SetModelRateOverrideBody,
} from '@rogo/api-schemas';

import { type BrowserApi, browserFetch } from '../../shared/lib/browserApi';

const PATH = '/api/providers/model-rates';

export async function readModelRates(api: BrowserApi): Promise<ModelRatesResponse> {
  return modelRatesResponseSchema.parse(await browserFetch<unknown>(api, PATH));
}

/** A complete override: every rate is sent. Who saved it and when are the api's. */
export async function saveModelRate(
  api: BrowserApi,
  body: SetModelRateOverrideBody,
): Promise<ModelRateRow> {
  const reply = await browserFetch<unknown>(api, PATH, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
  return modelRateResponseSchema.parse(reply).data;
}

/** Clears the override; the model falls back to the snapshot, or has no rate. Repeatable. */
export async function clearModelRate(api: BrowserApi, model: string): Promise<ModelRateRow> {
  const reply = await browserFetch<unknown>(api, `${PATH}?model=${encodeURIComponent(model)}`, {
    method: 'DELETE',
  });
  return modelRateResponseSchema.parse(reply).data;
}
