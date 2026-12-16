import { errorMessage } from '@rogo/api-schemas/primitives';
import {
  envProviderUrls,
  modelRefOf,
  type ProviderRecord,
} from '../../../models/core/domain/providers/provider.js';
import {
  type ProviderNotReady,
  providerStanding,
  unusedEnvUrlNote,
  unusedEnvUrls,
} from '../../../models/core/domain/providers/readiness.js';
import type { ProviderRows } from '../../../models/core/domain/providers/route.js';
import { untakenSettings } from '../../../models/core/domain/providers/settings.js';
import type {
  DiscoveryTarget,
  IProviderDiscovery,
} from '../../../models/core/ports/ProviderDiscovery.port.js';
import type { IProviderProbe, ProbeResult } from '../../../models/core/ports/ProviderProbe.port.js';
import type { IProviderRegistry } from '../../../models/core/ports/ProviderRegistry.port.js';
import type { ReadinessOutcome } from '../domain/system-status.js';
import type { IReadinessCheck } from '../ports/ReadinessCheck.port.js';

// "Does every model provider this box runs on answer?"
// (_plans/llm-provider-design/design.md, D11, D14).
//
// NON-BLOCKING, and it must stay so: a provider that is down fails the steps
// that run on it, at once and naming it (the probe before the spawn), while
// every other step — another provider, a Claude step, a human one — runs on.
// Refusing all new work for one host would be worse than the failure.
//
// It fails on what breaks a run here: an enabled provider with a URL that does
// not answer its probe, or one that is keyed with no key on this box. It lists,
// without failing, what runs nothing here: a provider with no URL on this box,
// and an env `ROGO_PROVIDER_<ID>_URL` no row has (D14), so it is not
// forgotten. A disabled provider is left out (plan 6.0). The list is the
// detail, passed or not.
//
// It also names, without failing, an entry holding a setting its model no
// longer takes (plan 5b.3): the provider's published list changed since the
// entry was saved. The setting is not removed; the entry is edited.
//
// The report gives a check 2 s (`report.ts`). Probes run in parallel, and one
// that has not answered within `budgetMs` is reported by this check's last
// answer for it, or as a timeout when there is none; the probe itself runs on
// to its own 5 s, so its answer is there for the next report.
const PROBE_BUDGET_MS = 1500;

export interface ProvidersReadinessDeps {
  readonly registry: Pick<IProviderRegistry, 'list'>;
  readonly probe: IProviderProbe;
  readonly discovery: Pick<IProviderDiscovery, 'keySet'>;
  // The process env: where the `ROGO_PROVIDER_<ID>_URL`s are, which no run
  // reads (the seed copied them into the rows once).
  readonly env: NodeJS.ProcessEnv;
  readonly budgetMs?: number;
}

interface Line {
  readonly failing: boolean;
  readonly text: string;
}

// Whether one provider can take a question on this box now, and why not: what this check says of
// it, for another check to read through `readiness` (the `model_uses` check, dispatcher-keeps-
// work-moving 1.1) on the same probes and the same cache.
export type ProviderReadiness =
  | { readonly ready: true }
  | {
      readonly ready: false;
      readonly why: 'no_row' | ProviderNotReady | 'probe_down';
      readonly says: string;
    };

export class ProvidersReadinessCheck implements IReadinessCheck {
  readonly id = 'providers';
  readonly title = 'Model providers reachable';
  readonly blocking = false;

  // Per provider and URL: the probe still running, and the last answer one gave.
  private readonly running = new Map<string, Promise<ProbeResult>>();
  private readonly last = new Map<string, ProbeResult>();
  private readonly budgetMs: number;

  constructor(private readonly deps: ProvidersReadinessDeps) {
    this.budgetMs = deps.budgetMs ?? PROBE_BUDGET_MS;
  }

  async run(): Promise<ReadinessOutcome> {
    const rows = await this.deps.registry.list();
    const { providers } = rows;
    // A disabled provider is out of the listing (plan 6.0): nothing runs on
    // it, and it is enabled on the Providers page, not fixed from here.
    const byId = providers
      .filter((provider) => !provider.disabled)
      .toSorted((a, b) => a.id.localeCompare(b.id));
    const lines = await Promise.all(byId.map((provider) => this.lineFor(provider)));
    const notes = [...this.envNotes(providers), ...settingsNotes(rows)];
    const failing = lines.filter((line) => line.failing);
    // What fails first: the banner shows this one line, and the rest is context.
    const detail = [
      ...failing.map((line) => line.text),
      ...lines.filter((line) => !line.failing).map((line) => line.text),
      ...notes,
    ];
    return {
      passed: failing.length === 0,
      detail: detail.length === 0 ? 'no provider rows' : detail.join('; '),
      ...(failing.length > 0 && { fix: { label: 'Providers', href: '/providers' } }),
    };
  }

  // One provider, by id: its row, its standing on this box and its probe, under this check's
  // budget and with its last answers — what the `model_uses` check asks of each provider a model
  // use names. A provider with no row is not ready.
  async readiness(providerId: string): Promise<ProviderReadiness> {
    const { providers } = await this.deps.registry.list();
    const provider = providers.find((p) => p.id === providerId);
    if (provider === undefined) {
      return { ready: false, why: 'no_row', says: `no provider row '${providerId}'` };
    }
    return this.readinessOf(provider);
  }

  private async lineFor(provider: ProviderRecord): Promise<Line> {
    const answer = await this.readinessOf(provider);
    if (answer.ready) return { failing: false, text: `${provider.id}: reachable` };
    // A provider with no URL here runs nothing here: listed, not failed. No key, or no answer,
    // breaks a run.
    const failing = answer.why === 'no_key' || answer.why === 'probe_down';
    return { failing, text: `${provider.id}: ${answer.says}` };
  }

  private async readinessOf(provider: ProviderRecord): Promise<ProviderReadiness> {
    const standing = providerStanding(provider, this.deps.discovery.keySet(provider.id));
    if (!standing.ready) return { ready: false, why: standing.why, says: standing.says };
    const answer = await this.probeWithin({
      id: provider.id,
      keyed: provider.keyed,
      kind: provider.kind,
      wire: provider.wire,
      baseURL: standing.baseURL,
    });
    return answer.ok
      ? { ready: true }
      : { ready: false, why: 'probe_down', says: `${answer.errorClass} — ${answer.reason}` };
  }

  // One probe per provider at a time: a report that comes round while the
  // last one's probe is still waiting joins it instead of starting another.
  private async probeWithin(target: DiscoveryTarget): Promise<ProbeResult> {
    const key = `${target.id} ${target.baseURL}`;
    let pending = this.running.get(key);
    if (pending === undefined) {
      pending = this.deps.probe
        .probe(target)
        .catch(
          (error: unknown): ProbeResult => ({
            ok: false,
            reason: errorMessage(error),
            errorClass: 'unknown',
          }),
        )
        .then((answer) => {
          this.last.set(key, answer);
          this.running.delete(key);
          return answer;
        });
      this.running.set(key, pending);
    }
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        resolve(null);
      }, this.budgetMs);
    });
    try {
      const answer = await Promise.race([pending, late]);
      if (answer !== null) return answer;
    } finally {
      if (timer) clearTimeout(timer);
    }
    return (
      this.last.get(key) ?? {
        ok: false,
        reason: `no answer within ${String(this.budgetMs / 1000)} s`,
        errorClass: 'timeout',
      }
    );
  }

  // A malformed env URL is named too: it is a mistake in the env file, though
  // nothing reads it after the seed.
  private envNotes(providers: readonly ProviderRecord[]): string[] {
    let urls: ReadonlyMap<string, string>;
    try {
      urls = envProviderUrls(this.deps.env);
    } catch (error) {
      return [errorMessage(error)];
    }
    return unusedEnvUrls(urls, providers).map((id) => unusedEnvUrlNote(id));
  }
}

// Enabled entries holding a setting their model no longer takes.
function settingsNotes(rows: ProviderRows): string[] {
  return rows.entries.flatMap((entry) => {
    const provider = rows.providers.find((p) => p.id === entry.providerId);
    if (provider === undefined || provider.disabled || entry.disabled) return [];
    const wire = entry.wire ?? provider.wire;
    const untaken = untakenSettings(
      provider.kind,
      wire,
      entry.supportedSettings,
      entry.settings.body ?? {},
    );
    return untaken.length === 0
      ? []
      : [
          `${modelRefOf(entry)} holds ${untaken.join(', ')}, which its model no longer takes — edit it on the Providers page`,
        ];
  });
}
