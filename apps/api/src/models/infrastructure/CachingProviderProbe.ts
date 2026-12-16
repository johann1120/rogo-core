import { errorMessage } from '@rogo/api-schemas/primitives';
import {
  type DiscoveryTarget,
  type IProviderDiscovery,
  ProviderUnreachableError,
} from '../core/ports/ProviderDiscovery.port.js';
import type { IProviderProbe, ProbeResult } from '../core/ports/ProviderProbe.port.js';

// A provider is up when it answers (D11): its kind's health call, else its
// model list, through the discovery adapter with a short timeout. A passing answer is kept for `ttlMs` per provider and URL; a
// failure never is, so the next ask — a Resume, the next readiness poll —
// asks the provider again.
export class CachingProviderProbe implements IProviderProbe {
  private readonly passed = new Map<string, number>();

  constructor(
    private readonly discovery: Pick<IProviderDiscovery, 'answers'>,
    private readonly ttlMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {}

  async probe(provider: DiscoveryTarget): Promise<ProbeResult> {
    const key = `${provider.id} ${provider.baseURL}`;
    const at = this.passed.get(key);
    if (at !== undefined && this.now() - at < this.ttlMs) return { ok: true };
    try {
      await this.discovery.answers(provider);
    } catch (error) {
      this.passed.delete(key);
      if (error instanceof ProviderUnreachableError) {
        return { ok: false, reason: error.message, errorClass: error.errorClass };
      }
      return {
        ok: false,
        reason: errorMessage(error),
        errorClass: 'unknown',
      };
    }
    this.passed.set(key, this.now());
    return { ok: true };
  }
}
