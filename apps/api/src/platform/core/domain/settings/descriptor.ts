// A declaration as the web sees it (_plans/settings-registry/settings-registry.md, 2.1): a closed,
// serializable object matching `settingDescriptorSchema`. The web never imports the declarations.
//
// Pure: no ports, no env, no I/O.

import type { SettingDescriptor } from '@rogo/api-schemas';

import type { SettingValue, TunableSetting } from './setting.js';

// A list default is copied: the declaration's is frozen and readonly.
function wireValue(value: SettingValue): SettingDescriptor['default'] {
  return typeof value === 'object' && value !== null ? [...value] : value;
}

export function describeSetting(setting: TunableSetting): SettingDescriptor {
  return {
    key: setting.key,
    owner: setting.owner,
    kind: setting.kind,
    description: setting.description,
    default: wireValue(setting.default),
    min: setting.min ?? null,
    max: setting.max ?? null,
    maxLength: setting.maxLength ?? null,
    maxItems: setting.maxItems ?? null,
    options: setting.options === undefined ? null : [...setting.options],
    scopes: [...setting.scopes],
    effect: setting.effect,
    env: setting.env ?? null,
    envOnly: setting.envOnly === true,
    formerly: [...(setting.formerly ?? [])],
    ownWriter: setting.ownWriter === true,
  };
}
