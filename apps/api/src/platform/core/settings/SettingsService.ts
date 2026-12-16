// The settings registry's reader (_plans/settings-registry/settings-registry.md, 2.2, 2.4, 2.5):
// a declared setting's effective value at a scope — the code default, then its env variable if
// set, then a database override at the most specific scope of the chain that has one — and the
// one door an override is saved and reset through.
//
// Every read is one `overrides.list()` (the store's coherent read, cached per process for 30 s and
// dropped on its own write) plus one scope chain. An override stored under a former key resolves
// as the current key's (1.9); one nothing declares, one a newer key shadows and one whose scope is
// gone are reported by `unresolved()` (2.7), never silently dropped.

import type { Logger } from 'pino';

import { SETTINGS } from '../domain/settings/index.js';
import { indexSettings, type SettingsIndex } from '../domain/settings/list.js';
import {
  classifyOverrides,
  localOverrideOf,
  type ResolutionProblem,
  resolveSetting,
  snapshotValues,
} from '../domain/settings/resolve.js';
import {
  GLOBAL_SCOPE,
  type Setting,
  type SettingChange,
  type SettingKind,
  type SettingOverride,
  type SettingScope,
  type SettingValueOf,
  type TunableSetting,
} from '../domain/settings/setting.js';
import { parseSettingValue } from '../domain/settings/value.js';
import type { ISettingOverrides } from '../ports/SettingOverrides.port.js';
import type {
  ISettings,
  SettingsSnapshot,
  SettingView,
  UnresolvedOverride,
} from '../ports/Settings.port.js';
import { SettingRefusal } from './errors.js';
import type { SettingScopeChain } from './scope-chain.js';

export interface SettingsServiceDeps {
  readonly overrides: ISettingOverrides;
  // The scopes a value at `at` resolves through, most specific first, ending in global; null when
  // the customer or repository named does not exist (`settingScopeChain`).
  readonly chainOf: SettingScopeChain;
  // The env layer (decision 7): the process env in the api and the worker.
  readonly env: Readonly<Record<string, string | undefined>>;
  // The declarations; the shipped list by default. A spec hands in its own (a rename, 1.9).
  readonly settings?: readonly TunableSetting[];
  readonly logger?: Pick<Logger, 'info' | 'warn'>;
}

// The one writer of a setting its own feature writes (`ownWriter`, 6.1): it stores the override
// with whatever else that feature keeps beside it (an action row, an evaluation), and returns the
// override's change, or null when the stored value did not change. Registered by the wiring,
// which alone may reach the feature; the value it gets is already parsed and the scope checked.
export interface SettingWriter {
  set(at: SettingScope, value: unknown, by: string): Promise<SettingChange | null>;
  reset(at: SettingScope, by: string): Promise<SettingChange | null>;
}

function scopeLabel(scope: SettingScope): string {
  return scope.id === null ? scope.level : `${scope.level} ${scope.id}`;
}

function scopeSlot(scope: SettingScope): string {
  return `${scope.level}\u0000${scope.id ?? ''}`;
}

export class SettingsService implements ISettings {
  private readonly index: SettingsIndex;
  // Each resolution problem is logged once per process: a bad env value or a stored override a
  // declaration now refuses would otherwise be logged on every read.
  private readonly told = new Set<string>();
  private readonly writers = new Map<string, SettingWriter>();

  constructor(private readonly deps: SettingsServiceDeps) {
    this.index = indexSettings(deps.settings ?? SETTINGS);
  }

  // The writer of an `ownWriter` setting. A key that is not one is refused: its overrides are the
  // store's own.
  registerWriter(key: string, writer: SettingWriter): void {
    const setting = this.index.byKey(key);
    if (setting?.ownWriter !== true) {
      throw new Error(`settings: '${key}' is not a setting its own feature writes.`);
    }
    this.writers.set(key, writer);
  }

  async get<K extends SettingKind>(
    setting: Setting<K>,
    at: SettingScope = GLOBAL_SCOPE,
  ): Promise<SettingValueOf[K]> {
    const [chain, overrides] = await Promise.all([
      this.chainOrRefuse(at),
      this.deps.overrides.list(),
    ]);
    const resolved = resolveSetting(setting, { overrides, chain, env: this.deps.env });
    this.tell(setting, resolved.problems);
    return resolved.value;
  }

  // One list read and one chain: every change-request policy value from the same revision (1.3).
  async snapshot(at: SettingScope): Promise<SettingsSnapshot> {
    const [chain, overrides] = await Promise.all([
      this.chainOrRefuse(at),
      this.deps.overrides.list(),
    ]);
    return snapshotValues(this.index.list, (setting) => {
      const resolved = resolveSetting(setting, { overrides, chain, env: this.deps.env });
      this.tell(setting, resolved.problems);
      return resolved.value;
    });
  }

  async describe(at: SettingScope): Promise<readonly SettingView[]> {
    const [chain, overrides] = await Promise.all([
      this.chainOrRefuse(at),
      this.deps.overrides.list(),
    ]);
    return this.index.list.map((setting): SettingView => {
      const resolved = resolveSetting(setting, { overrides, chain, env: this.deps.env });
      return {
        setting,
        local: localOverrideOf(setting, overrides, at),
        effective: resolved.value,
        source: resolved.source,
      };
    });
  }

  async set(
    key: string,
    at: SettingScope,
    value: unknown,
    by: string,
  ): Promise<SettingChange | null> {
    const setting = await this.writable(key, at);
    const parsed = parseSettingValue(setting, value);
    if (!parsed.ok) {
      throw new SettingRefusal('invalid_value', `'${key}': ${parsed.problem}.`);
    }
    const change =
      setting.ownWriter === true
        ? await this.writerOf(setting).set(at, parsed.value, by)
        : await this.deps.overrides.set(key, at, parsed.value, by);
    if (change !== null) {
      this.deps.logger?.info(
        { key, scope: scopeLabel(at), before: change.before, after: change.after, by },
        'settings.override.set',
      );
    }
    return change;
  }

  async reset(key: string, at: SettingScope, by: string): Promise<SettingChange | null> {
    const setting = await this.writable(key, at);
    const change =
      setting.ownWriter === true
        ? await this.writerOf(setting).reset(at, by)
        : await this.deps.overrides.reset(key, at, by);
    if (change !== null) {
      this.deps.logger?.info(
        { key, scope: scopeLabel(at), before: change.before, by },
        'settings.override.reset',
      );
    }
    return change;
  }

  // A declared setting's changes include those saved under its former keys (1.9); any other key's
  // are its own, so an undeclared row's history can still be read.
  history(key: string, limit: number): Promise<readonly SettingChange[]> {
    const setting = this.index.byKey(key);
    const keys = setting === undefined ? [key] : [key, ...(setting.formerly ?? [])];
    return this.deps.overrides.history(keys, limit);
  }

  async unresolved(): Promise<readonly UnresolvedOverride[]> {
    const overrides = await this.deps.overrides.list();
    const exists = await this.scopesThatExist(overrides);
    return classifyOverrides(overrides, this.index, {
      scopeExists: (scope) => exists.get(scopeSlot(scope)) ?? true,
    });
  }

  // One chain lookup per distinct customer or repository the rows name.
  private async scopesThatExist(
    overrides: readonly SettingOverride[],
  ): Promise<ReadonlyMap<string, boolean>> {
    const distinct = new Map<string, SettingScope>();
    for (const { scope } of overrides) {
      if (scope.level !== 'global') distinct.set(scopeSlot(scope), scope);
    }
    const answers = await Promise.all(
      [...distinct].map(
        async ([slot, scope]) => [slot, (await this.deps.chainOf(scope)) !== null] as const,
      ),
    );
    return new Map(answers);
  }

  private async chainOrRefuse(at: SettingScope): Promise<readonly SettingScope[]> {
    if (at.level === 'global') return [GLOBAL_SCOPE];
    const chain = await this.deps.chainOf(at);
    if (chain === null) {
      throw new SettingRefusal('scope_not_found', `There is no ${scopeLabel(at)}.`);
    }
    return chain;
  }

  // The declaration an override of `key` at `at` may be saved or reset for, or a refusal: only a
  // current key (a former one is read, never written, 1.9), never an env-only setting, only at a
  // level the declaration allows, only at a scope that exists.
  private async writable(key: string, at: SettingScope): Promise<TunableSetting> {
    const setting = this.index.byKey(key);
    if (setting === undefined) {
      const renamedTo = this.index.declarationsFor(key).map((claiming) => `'${claiming.key}'`);
      throw new SettingRefusal(
        'unknown_key',
        renamedTo.length === 0
          ? `No setting is declared as '${key}'.`
          : `'${key}' is a former key of ${renamedTo.join(', ')}; save under the current key.`,
      );
    }
    if (setting.envOnly === true) {
      throw new SettingRefusal(
        'env_only',
        `'${key}' is read from ${setting.env ?? 'its env variable'} alone; it takes no override.`,
      );
    }
    if (!setting.scopes.includes(at.level)) {
      const allowed = setting.scopes.join(', ');
      throw new SettingRefusal(
        'scope_not_allowed',
        `'${key}' cannot be overridden at ${at.level} scope; it allows ${allowed}.`,
      );
    }
    await this.chainOrRefuse(at);
    return setting;
  }

  // Never a direct write past the feature: with no writer here, the save is refused.
  private writerOf(setting: TunableSetting): SettingWriter {
    const writer = this.writers.get(setting.key);
    if (writer === undefined) {
      throw new SettingRefusal(
        'not_writable_here',
        `'${setting.key}' is written only by its own feature's service, which this process does not run.`,
      );
    }
    return writer;
  }

  private tell(setting: TunableSetting, problems: readonly ResolutionProblem[]): void {
    for (const problem of problems) {
      const where =
        problem.layer === 'env'
          ? `env ${problem.variable}=${problem.text}`
          : `override ${problem.override.key} at ${scopeLabel(problem.override.scope)}`;
      const said = `${setting.key}\u0000${where}\u0000${problem.problem}`;
      if (this.told.has(said)) continue;
      this.told.add(said);
      this.deps.logger?.warn(
        { key: setting.key, layer: problem.layer, where, problem: problem.problem },
        'settings.resolve.ignored',
      );
    }
  }
}
