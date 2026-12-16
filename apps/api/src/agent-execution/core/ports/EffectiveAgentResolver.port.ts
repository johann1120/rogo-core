import type { ResolveAgentInput } from '../../../change-requests/core/domain/inputs.js';
import type { ResolvedAssignment } from '../../../shared/core/domain/types.js';

// Walks change_request → repository → customer → client → global. Returns
// the first match (most specific wins) or null if no assignment exists.
// Kept as its own port: different consumers (Phase 5 interpreter), different
// cache profile from the assignment CRUD service.
export interface IEffectiveAgentResolver {
  resolve(input: ResolveAgentInput): Promise<ResolvedAssignment | null>;
}

let _impl: IEffectiveAgentResolver | undefined;

export function registerEffectiveAgentResolver(impl: IEffectiveAgentResolver): void {
  _impl = impl;
}

export function getEffectiveAgentResolver(): IEffectiveAgentResolver {
  if (!_impl) {
    throw new Error('IEffectiveAgentResolver not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetEffectiveAgentResolver(): void {
  _impl = undefined;
}
