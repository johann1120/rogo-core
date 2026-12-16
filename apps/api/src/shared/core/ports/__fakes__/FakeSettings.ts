// The settings reader in memory (_plans/settings-registry/settings-registry.md, 2.2): the real
// `SettingsService` over a `FakeSettingOverrides`, a scope chain a spec seeds and an env a spec
// sets. A consumer's spec reads "the fake reader set to N" with `override(setting, N)`.
//
// The chain: global is [global]; a customer is [customer, global]; a repository is
// [repository, its customer (when `linkRepository` named one), global]. A scope `removeScope`
// named does not exist (a refusal, and `scope_gone` in `unresolved()`).

import type {
  Setting,
  SettingScope,
  TunableSetting,
} from '../../../../platform/core/domain/settings/setting.js';
import { GLOBAL_SCOPE } from '../../../../platform/core/domain/settings/setting.js';
import { SettingsService } from '../../../../platform/core/settings/SettingsService.js';
import { FakeSettingOverrides } from './FakeSettingOverrides.js';

export interface FakeSettingsOptions {
  readonly settings?: readonly TunableSetting[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  // repository id → its customer id.
  readonly repositories?: Readonly<Record<string, string>>;
  readonly store?: FakeSettingOverrides;
}

function slot(scope: SettingScope): string {
  return `${scope.level}\u0000${scope.id ?? ''}`;
}

export class FakeSettings extends SettingsService {
  readonly store: FakeSettingOverrides;
  readonly env: Record<string, string | undefined>;
  private readonly customerOf: Map<string, string>;
  private readonly removed: Set<string>;

  constructor(options: FakeSettingsOptions = {}) {
    const store = options.store ?? new FakeSettingOverrides();
    const env: Record<string, string | undefined> = { ...options.env };
    const customerOf = new Map(Object.entries(options.repositories ?? {}));
    const removed = new Set<string>();
    super({
      overrides: store,
      env,
      ...(options.settings !== undefined && { settings: options.settings }),
      chainOf: (at) => {
        if (at.level === 'global') return Promise.resolve([GLOBAL_SCOPE]);
        if (removed.has(slot(at))) return Promise.resolve(null);
        if (at.level === 'customer') return Promise.resolve([at, GLOBAL_SCOPE]);
        const customer = customerOf.get(at.id);
        const chain: SettingScope[] =
          customer === undefined || removed.has(slot({ level: 'customer', id: customer }))
            ? [at, GLOBAL_SCOPE]
            : [at, { level: 'customer', id: customer }, GLOBAL_SCOPE];
        return Promise.resolve(chain);
      },
    });
    this.store = store;
    this.env = env;
    this.customerOf = customerOf;
    this.removed = removed;
  }

  // Stores an override as it is, past the service's checks: a spec may plant what a save would
  // refuse (a value a lowered max now refuses, a former or undeclared key).
  async override(
    setting: Setting | string,
    value: unknown,
    at: SettingScope = GLOBAL_SCOPE,
  ): Promise<void> {
    const key = typeof setting === 'string' ? setting : setting.key;
    await this.store.set(key, at, value, 'spec');
  }

  setEnv(name: string, value: string | undefined): void {
    // The env is a plain map the service reads by variable name; a spec edits it in place.
    if (value === undefined) Reflect.deleteProperty(this.env, name);
    else Reflect.set(this.env, name, value);
  }

  // The repository's chain reaches this customer.
  linkRepository(repositoryId: string, customerId: string): void {
    this.customerOf.set(repositoryId, customerId);
  }

  // The customer or repository no longer exists.
  removeScope(scope: SettingScope): void {
    if (scope.level !== 'global') this.removed.add(slot(scope));
  }
}
