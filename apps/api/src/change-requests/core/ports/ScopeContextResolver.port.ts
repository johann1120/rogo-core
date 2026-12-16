import type { ScopeContext } from '../domain/workflow.js';

export interface IScopeContextResolver {
  resolve(crId: string): Promise<ScopeContext>;
}

let _impl: IScopeContextResolver | undefined;

export function registerScopeContextResolver(impl: IScopeContextResolver): void {
  _impl = impl;
}

export function getScopeContextResolver(): IScopeContextResolver {
  if (!_impl) {
    throw new Error('IScopeContextResolver not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetScopeContextResolver(): void {
  _impl = undefined;
}
