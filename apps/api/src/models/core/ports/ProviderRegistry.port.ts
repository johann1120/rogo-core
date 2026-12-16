import type { ModelEntryRecord, ProviderRecord } from '../domain/providers/provider.js';
import type { ModelRoute, ProviderRows } from '../domain/providers/route.js';

// The provider and model-entry rows, read when a run needs them
// (_plans/llm-provider-design/design.md, D1–D2). The one place a model key
// (`<provider id>/<served name>`) becomes a provider, a URL and a credential
// variable: a harness, the pricer and Ask all ask here, and none of them reads
// `ROGO_PROVIDER_*` itself.
//
// Read per run, not at boot: a provider, a URL or an entry made in the UI is
// used by the next run, in the api and the worker alike. An implementation may
// cache for at most 30 s.
export interface IProviderRegistry {
  // The route a run on this model takes. Throws `ProviderRouteError` naming
  // what is missing: no `<provider>/` prefix, no provider row, or a provider
  // with no URL on this box.
  route(model: string): Promise<ModelRoute>;
  // A provider row by id, URL or not; null when there is no such row.
  provider(id: string): Promise<ProviderRecord | null>;
  // The entry a model key names; null when none does.
  entry(model: string): Promise<ModelEntryRecord | null>;
  // An entry by its id, with its provider; null when there is no such entry.
  entryById(id: string): Promise<{ entry: ModelEntryRecord; provider: ProviderRecord } | null>;
  // Every provider and every entry, disabled ones included: what the
  // `providers` readiness check and `pnpm provider:check` go through.
  list(): Promise<ProviderRows>;
  // Forget what is cached, so the next read sees the rows as they are now.
  // Called by this process after it edits a row (`IProviderAdmin`); another
  // process sees the edit when its own cache expires.
  invalidate?(): void;
}

let _impl: IProviderRegistry | undefined;

export function registerProviderRegistry(impl: IProviderRegistry): void {
  _impl = impl;
}

export function getProviderRegistry(): IProviderRegistry {
  if (!_impl) {
    throw new Error('IProviderRegistry not wired. Call wireSharedPorts() first.');
  }
  return _impl;
}

export function resetProviderRegistry(): void {
  _impl = undefined;
}
