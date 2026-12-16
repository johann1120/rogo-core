import type { SettingScope } from '../domain/settings/setting.js';
import type { ReadinessOutcome } from '../domain/system-status.js';
import type { IReadinessCheck } from '../ports/ReadinessCheck.port.js';
import type { ISettings, UnresolvedOverride } from '../ports/Settings.port.js';

// "Does every stored setting override resolve?" (_plans/settings-registry/settings-registry.md,
// 2.5, 2.7; 1.2, 1.9).
//
// An override that resolves for nothing is reported, never silently dropped: its key is declared
// by nothing (a setting removed, or a typo written by hand), a renamed key's row at the same scope
// shadows it, its customer or repository was deleted, or its declaration now refuses it (a lowered
// max, a level it no longer allows, an env-only setting). NON-BLOCKING: every such row is ignored by
// resolution, which falls to the next layer, so nothing runs on a wrong value — the system is
// `degraded` until someone resets or re-saves the row on the Settings page, never `down`.

export interface SettingsReadinessDeps {
  readonly settings: Pick<ISettings, 'unresolved'>;
}

const REASON: Readonly<Record<UnresolvedOverride['reason'], string>> = {
  undeclared: 'no setting declares this key',
  shadowed: "shadowed by the current key's override at the same scope",
  scope_gone: 'its scope no longer exists',
  invalid: 'its setting refuses it',
};

function scopeLabel(scope: SettingScope): string {
  return scope.id === null ? scope.level : `${scope.level} ${scope.id}`;
}

export class SettingsReadinessCheck implements IReadinessCheck {
  readonly id = 'settings';
  readonly title = 'Settings overrides all resolve';
  readonly blocking = false;

  constructor(private readonly deps: SettingsReadinessDeps) {}

  async run(): Promise<ReadinessOutcome> {
    const unresolved = await this.deps.settings.unresolved();
    if (unresolved.length === 0) return { passed: true };
    const ordered = unresolved.toSorted(
      (a, b) =>
        a.override.key.localeCompare(b.override.key) ||
        a.override.scope.level.localeCompare(b.override.scope.level) ||
        (a.override.scope.id ?? '').localeCompare(b.override.scope.id ?? ''),
    );
    return {
      passed: false,
      detail: ordered
        .map(
          ({ override, reason }) =>
            // eslint-disable-next-line security/detect-object-injection -- reason union key into a literal map
            `${override.key} at ${scopeLabel(override.scope)}: ${REASON[reason]}`,
        )
        .join('; '),
      fix: { label: 'Open settings', href: '/settings' },
    };
  }
}
