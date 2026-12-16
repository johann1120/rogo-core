// The values a process reads once at boot (_plans/settings-registry/settings-registry.md, 1.7, 6.2):
// every `restart`-effect setting resolved once, at global scope, and handed to the composition roots
// as a typed, synchronous reader. A change to one applies after a restart (decision 9).
//
// Boot never fails because of the settings table: when the overrides cannot be read (the database
// is unreachable at boot), every value resolves from its env variable and its default alone, and
// one warning says so.

import type { Logger } from 'pino';

import { resolveSetting } from '../domain/settings/resolve.js';
import {
  GLOBAL_SCOPE,
  type Setting,
  type SettingKind,
  type SettingValueOf,
  type TunableSetting,
} from '../domain/settings/setting.js';
import type { ISettings } from '../ports/Settings.port.js';

export interface BootValues {
  // The value read at boot. Throws for a setting outside the boot set: a `live` or
  // `change_request` setting is read through ISettings or the change request's frozen values.
  get<K extends SettingKind>(setting: Setting<K>): SettingValueOf[K];
}

export interface BootFallback {
  // The env layer used when the overrides cannot be read: the process env.
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly log: Pick<Logger, 'warn'>;
}

export async function readBootValues(
  settings: Pick<ISettings, 'get'>,
  list: readonly TunableSetting[],
  fallback: BootFallback,
): Promise<BootValues> {
  const atBoot = list.filter((setting) => setting.effect === 'restart');
  let values: ReadonlyMap<string, unknown>;
  try {
    const read = await Promise.all(
      atBoot.map(
        async (setting) => [setting.key, await settings.get(setting, GLOBAL_SCOPE)] as const,
      ),
    );
    values = new Map(read);
  } catch (error: unknown) {
    // One coherent source for every value: all of them from env and default, none mixed in from
    // overrides that were read before the failure.
    const resolved = atBoot.map(
      (setting) =>
        [
          setting,
          resolveSetting(setting, { overrides: [], chain: [GLOBAL_SCOPE], env: fallback.env }),
        ] as const,
    );
    values = new Map(resolved.map(([setting, { value }]) => [setting.key, value]));
    // An env value its setting refuses is named in the same warning; its default stands.
    const ignored = resolved.flatMap(([setting, { problems }]) =>
      problems.map((problem) => ({ key: setting.key, problem: problem.problem })),
    );
    fallback.log.warn({ err: error, settings: atBoot.length, ignored }, 'settings.boot.fallback');
  }
  return {
    get<K extends SettingKind>(setting: Setting<K>): SettingValueOf[K] {
      if (!values.has(setting.key)) {
        throw new Error(
          `setting '${setting.key}' (effect ${setting.effect}) is not read at boot; read it ` +
            'through ISettings, or a change request through its frozen values.',
        );
      }
      return values.get(setting.key) as SettingValueOf[K];
    },
  };
}
