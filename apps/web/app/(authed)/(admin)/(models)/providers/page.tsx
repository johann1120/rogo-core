// Providers — server component (_plans/llm-provider-design/design.md, D2, D3, D15). Reads every
// provider with its model entries, and every kind the api knows (its name, default wire and
// account fields — R13 keeps them out of the web); the client view adds, edits, disables and
// enables providers and entries and reads a provider's history, then reads the page again. Below
// them, every model's API-equivalent rates (CR-14), whether or not a provider row names it.

import type { ModelRatesResponse, Provider, ProviderKindInfo } from '@rogo/api-schemas';

import { serverFetch } from '@/shared/lib/serverFetch';

import { ProvidersView } from './ProvidersView';

export default async function ProvidersPage() {
  const [providers, kinds, modelRates] = await Promise.all([
    serverFetch<{ data: Provider[] }>('/api/providers'),
    serverFetch<{ data: ProviderKindInfo[] }>('/api/providers/kinds'),
    serverFetch<ModelRatesResponse>('/api/providers/model-rates'),
  ]);
  return <ProvidersView providers={providers.data} kinds={kinds.data} modelRates={modelRates} />;
}
