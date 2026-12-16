// K2 — the remediation execution port. The Operator NEVER calls the workflow
// engine / session service directly; it goes through this typed catalog so every
// action is reversible, mockable, and swappable. The wired impl
// (features/operator/wiredRemediation) reuses existing seams; the fake records
// applied actions for tests.

import type { RemediationAction, RemediationOutcome } from '../domain/remediation.js';

export interface IRemediation {
  apply(action: RemediationAction): Promise<RemediationOutcome>;
}

let _impl: IRemediation | undefined;

export function registerRemediation(impl: IRemediation): void {
  _impl = impl;
}

export function getRemediation(): IRemediation {
  if (!_impl) {
    throw new Error('IRemediation not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetRemediation(): void {
  _impl = undefined;
}
