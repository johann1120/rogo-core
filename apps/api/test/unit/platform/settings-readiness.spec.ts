// The settings readiness check (_plans/settings-registry/settings-registry.md, 2.7): non-blocking,
// passed when every stored override resolves, and otherwise naming each key, scope and reason with
// a link to the Settings page.

import { describe, expect, it } from 'vitest';
import {
  GLOBAL_SCOPE,
  type SettingOverride,
} from '../../../src/platform/core/domain/settings/setting.js';
import { SettingsReadinessCheck } from '../../../src/platform/core/health/SettingsReadinessCheck.js';
import type { UnresolvedOverride } from '../../../src/platform/core/ports/Settings.port.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';

const REPOSITORY_ID = '22222222-2222-4222-8222-222222222222';

function row(key: string, scope: SettingOverride['scope']): SettingOverride {
  return { key, scope, value: 1, changedBy: 'p', changedAt: new Date(0) };
}

function check(unresolved: readonly UnresolvedOverride[]) {
  return new SettingsReadinessCheck({
    settings: { unresolved: () => Promise.resolve(unresolved) },
  });
}

describe('SettingsReadinessCheck', () => {
  it('is the non-blocking `settings` check', () => {
    const subject = check([]);
    expect(subject.id).toBe('settings');
    expect(subject.title).toBe('Settings overrides all resolve');
    expect(subject.blocking).toBe(false);
  });

  it('passes when every override resolves', async () => {
    expect(await check([]).run()).toEqual({ passed: true });
  });

  it('names each key, scope and reason, sorted, with the Settings page as the fix', async () => {
    const outcome = await check([
      {
        override: row('planning.step.maxDoesEntries', {
          level: 'repository',
          id: REPOSITORY_ID,
        }),
        reason: 'scope_gone',
      },
      { override: row('gone-area.thing', GLOBAL_SCOPE), reason: 'undeclared' },
      { override: row('old-area.limit', GLOBAL_SCOPE), reason: 'shadowed' },
      { override: row('planning.step.maxDoesEntries', GLOBAL_SCOPE), reason: 'invalid' },
    ]).run();
    expect(outcome).toEqual({
      passed: false,
      detail:
        'gone-area.thing at global: no setting declares this key; ' +
        "old-area.limit at global: shadowed by the current key's override at the same scope; " +
        'planning.step.maxDoesEntries at global: its setting refuses it; ' +
        `planning.step.maxDoesEntries at repository ${REPOSITORY_ID}: its scope no longer exists`,
      fix: { label: 'Open settings', href: '/settings' },
    });
  });

  it('reads the reader: an undeclared override fails it', async () => {
    const settings = new FakeSettings();
    const subject = new SettingsReadinessCheck({ settings });
    expect((await subject.run()).passed).toBe(true);
    await settings.override('gone-area.thing', 1);
    const outcome = await subject.run();
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toBe('gone-area.thing at global: no setting declares this key');
  });
});
