// One request to a model and its reply, over an OpenAI-compatible route
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 3b). Ask's
// seam to a model, with optional read-only evidence tools. The route is the
// provider the model id names before its first slash: its row's URL and the
// box's `ROGO_PROVIDER_<ID>_KEY`.

import type { CompletionReply, CompletionRequest } from './completion-types.js';

export type { CompletionMessage, CompletionReply, CompletionRequest } from './completion-types.js';

import type { ICompletionResolver } from './CompletionResolver.port.js';

export interface IModelCompletion extends ICompletionResolver {
  hostsTools(route: string): boolean;
  // Whether the route has a provider row with a URL on this box. Read per
  // call; rejects when the provider rows cannot be read.
  hasRoute(route: string): Promise<boolean>;
  // Whether the route checks a credential (a free route has none to bill):
  // the box sets its key now. Rejects as `hasRoute` does.
  routeIsBilled(route: string): Promise<boolean>;
  // Throws on a transport failure, a non-2xx reply or an abort.
  complete(request: CompletionRequest): Promise<CompletionReply>;
}

let _impl: IModelCompletion | undefined;

export function registerModelCompletion(impl: IModelCompletion): void {
  _impl = impl;
}

export function getModelCompletion(): IModelCompletion {
  if (!_impl) {
    throw new Error('IModelCompletion not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetModelCompletion(): void {
  _impl = undefined;
}
