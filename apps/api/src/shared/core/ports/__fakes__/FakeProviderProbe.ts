import type { DiscoveryTarget } from '../../../../models/core/ports/ProviderDiscovery.port.js';
import type {
  IProviderProbe,
  ProbeResult,
} from '../../../../models/core/ports/ProviderProbe.port.js';

// Every provider is up unless a test says otherwise, by provider id.
export class FakeProviderProbe implements IProviderProbe {
  readonly answers = new Map<string, ProbeResult>();
  readonly asked: string[] = [];

  probe(provider: DiscoveryTarget): Promise<ProbeResult> {
    this.asked.push(provider.id);
    return Promise.resolve(this.answers.get(provider.id) ?? { ok: true });
  }
}
