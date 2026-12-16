import type { ErrorClass } from '../domain/providers/errors.js';
import type { DiscoveryTarget } from './ProviderDiscovery.port.js';

// Whether a provider answers right now (_plans/llm-provider-design/design.md,
// D11): asked before a step runs, so a host that is down fails the step at
// once naming it, and by the `providers` readiness check.
//
// Only a passing answer may be cached (30 s): a failure always asks again, so
// a Resume after the host is back runs instead of reading the old failure.
export type ProbeResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string; readonly errorClass: ErrorClass };

export interface IProviderProbe {
  probe(provider: DiscoveryTarget): Promise<ProbeResult>;
}

let _impl: IProviderProbe | undefined;

export function registerProviderProbe(impl: IProviderProbe): void {
  _impl = impl;
}

export function getProviderProbe(): IProviderProbe {
  if (!_impl) {
    throw new Error('IProviderProbe not wired. Call wireSharedPorts() first.');
  }
  return _impl;
}

export function resetProviderProbe(): void {
  _impl = undefined;
}
