// What the settings reader refuses to save (_plans/settings-registry/settings-registry.md, 2.1,
// 2.2, 1.9). A refusal is a fact about the request — the key, the scope or the value — so it is a
// `DomainError`: repeating it cannot change it.

import { DomainError } from '../../../shared/core/domain/errors.js';

export type SettingRefusalCode =
  // No declaration carries this key as its current key: undeclared, or a former key (1.9) — a save
  // goes to the current key only.
  | 'unknown_key'
  // Declared for the page only (1.6): read from env alone, every override refused.
  | 'env_only'
  // The declaration does not allow an override at this scope's level.
  | 'scope_not_allowed'
  // The customer or repository named does not exist.
  | 'scope_not_found'
  // The value is the wrong type, out of range, too long or not an option.
  | 'invalid_value'
  // Written only by its feature's own service (`ownWriter`, 6.1), and that service is not wired
  // in this process: refused rather than written past it.
  | 'not_writable_here';

// Which part of the request the refusal is about, so a form can put it beside that field.
export type SettingRefusalField = 'key' | 'scope' | 'value';

const FIELD_OF: Readonly<Record<SettingRefusalCode, SettingRefusalField>> = {
  unknown_key: 'key',
  env_only: 'key',
  scope_not_allowed: 'scope',
  scope_not_found: 'scope',
  invalid_value: 'value',
  not_writable_here: 'key',
};

export class SettingRefusal extends DomainError {
  readonly field: SettingRefusalField;

  constructor(
    readonly code: SettingRefusalCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'SettingRefusal';
    // eslint-disable-next-line security/detect-object-injection -- SettingRefusalCode union key into a literal map
    this.field = FIELD_OF[code];
  }
}
