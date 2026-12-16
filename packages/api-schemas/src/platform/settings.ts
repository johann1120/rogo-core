import { z } from 'zod';

// The settings registry on the wire (_plans/settings-registry/settings-registry.md, 2.1, Phase 4):
// every tunable value is declared once in the api's code, with its default; an operator overrides
// it per scope. The web never imports the declarations: it reads this closed, serializable
// descriptor and renders one control per kind.

// Where an override may be stored (1.2). Global's id is null.
export const settingScopeLevelSchema = z.enum(['global', 'customer', 'repository']);
export type SettingScopeLevelWire = z.infer<typeof settingScopeLevelSchema>;

export const settingScopeSchema = z.discriminatedUnion('level', [
  z.object({ level: z.literal('global'), id: z.null() }).strict(),
  z.object({ level: z.enum(['customer', 'repository']), id: z.uuid() }).strict(),
]);
export type SettingScopeWire = z.infer<typeof settingScopeSchema>;

// A scope in a query string (`?level=customer&id=…`); no level is global.
export const settingScopeQuerySchema = z
  .object({
    level: settingScopeLevelSchema.default('global'),
    id: z.uuid().optional(),
  })
  .strict()
  .transform((query, ctx): SettingScopeWire => {
    if (query.level === 'global') {
      if (query.id !== undefined) {
        ctx.addIssue({ code: 'custom', path: ['id'], message: 'global scope takes no id' });
        return z.NEVER;
      }
      return { level: 'global', id: null };
    }
    if (query.id === undefined) {
      ctx.addIssue({ code: 'custom', path: ['id'], message: `${query.level} scope needs an id` });
      return z.NEVER;
    }
    return { level: query.level, id: query.id };
  });

export const settingKindSchema = z.enum([
  'integer',
  'number',
  'boolean',
  'string',
  'enum',
  'string_list',
]);
export type SettingKindWire = z.infer<typeof settingKindSchema>;

// When a change takes effect (1.7): live, frozen when a change request starts, or after a restart.
export const settingEffectSchema = z.enum(['live', 'change_request', 'restart']);
export type SettingEffectWire = z.infer<typeof settingEffectSchema>;

// A value of any kind: a number, a boolean, a string (null: an optional string unset), a list.
export const tunableSettingValueSchema = z.union([
  z.number(),
  z.boolean(),
  z.string(),
  z.null(),
  z.array(z.string()),
]);
export type TunableSettingValue = z.infer<typeof tunableSettingValueSchema>;

export const settingDescriptorSchema = z
  .object({
    // `<level-2 functional area id>.<name>`.
    key: z.string().min(1),
    // The level-2 functional area that owns it.
    owner: z.string().min(1),
    kind: settingKindSchema,
    description: z.string(),
    default: tunableSettingValueSchema,
    // integer / number bounds, inclusive.
    min: z.number().nullable(),
    max: z.number().nullable(),
    // string length, or each string_list entry's.
    maxLength: z.number().int().nullable(),
    maxItems: z.number().int().nullable(),
    // enum only.
    options: z.array(z.string()).nullable(),
    // The levels an override may be stored at; empty for a page-only setting.
    scopes: z.array(settingScopeLevelSchema),
    effect: settingEffectSchema,
    // The env variable under the database override, if any.
    env: z.string().nullable(),
    // Read from env alone; every override is refused (1.6).
    envOnly: z.boolean(),
    // Keys it was declared under before a rename (1.9).
    formerly: z.array(z.string()),
    // Written only through its feature's own service (6.1): a save still goes through the page,
    // which hands it on. Absent reads as false.
    ownWriter: z.boolean().optional(),
  })
  .strict();
export type SettingDescriptor = z.infer<typeof settingDescriptorSchema>;

// Where an effective value came from.
export const settingSourceSchema = z.discriminatedUnion('from', [
  z.object({ from: z.literal('default') }),
  z.object({ from: z.literal('env'), variable: z.string() }),
  z.object({ from: z.literal('override'), scope: settingScopeSchema }),
]);
export type SettingSourceWire = z.infer<typeof settingSourceSchema>;

// The override stored at exactly the scope asked for. `value` is as stored: a value the
// declaration now refuses (a lowered max) is shown, and ignored by resolution.
export const settingLocalOverrideSchema = z.object({
  value: z.unknown(),
  changedBy: z.string(),
  changedAt: z.string(),
});
export type SettingLocalOverride = z.infer<typeof settingLocalOverrideSchema>;

// One setting at one scope: its declaration, the override stored here, and what is in force here.
export const settingViewSchema = z.object({
  setting: settingDescriptorSchema,
  local: settingLocalOverrideSchema.nullable(),
  effective: tunableSettingValueSchema,
  source: settingSourceSchema,
});
export type SettingViewWire = z.infer<typeof settingViewSchema>;

// `GET /api/settings?level=&id=`.
export const settingsListResponseSchema = z.object({ data: z.array(settingViewSchema) });
export type SettingsListResponse = z.infer<typeof settingsListResponseSchema>;

// `PUT /api/settings/:key`. The value is checked against the declaration by the api, not here:
// its type depends on the key.
export const putSettingBodySchema = z
  .object({
    scope: settingScopeSchema,
    value: z.unknown().refine((value) => value !== undefined, { message: 'value is required' }),
  })
  .strict();
export type PutSettingBody = z.infer<typeof putSettingBodySchema>;

// `DELETE /api/settings/:key?level=&id=` removes the override at that scope and reveals the
// inherited value; its scope is read with `settingScopeQuerySchema`, as the list's is.

export const settingParamsSchema = z.object({ key: z.string().min(1).max(200) });

// One set or reset at a scope, as the history keeps it: before and after (null: no override), each
// as stored then — under the key it was stored under then, a former key included.
export const settingChangeSchema = z.object({
  key: z.string(),
  scope: settingScopeSchema,
  before: z.unknown(),
  after: z.unknown(),
  changedBy: z.string(),
  changedAt: z.string(),
});
export type SettingChangeWire = z.infer<typeof settingChangeSchema>;

// `GET /api/settings/:key/history`, newest first.
export const settingHistoryResponseSchema = z.object({ data: z.array(settingChangeSchema) });
export type SettingHistoryResponse = z.infer<typeof settingHistoryResponseSchema>;

// `GET /api/settings/:key/history?limit=`: 50 by default, 200 at most.
export const SETTING_HISTORY_DEFAULT_LIMIT = 50;
export const SETTING_HISTORY_MAX_LIMIT = 200;
export const settingHistoryQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(SETTING_HISTORY_MAX_LIMIT)
    .default(SETTING_HISTORY_DEFAULT_LIMIT),
});
export type SettingHistoryQuery = z.infer<typeof settingHistoryQuerySchema>;

// Why a stored override resolves for no setting (2.7, 1.9, 1.2): nothing declares its key, a newer
// key's override at the same scope shadows it, its customer or repository is gone, or every
// declaration that claims it refuses its value.
export const settingUnresolvedReasonSchema = z.enum([
  'undeclared',
  'shadowed',
  'scope_gone',
  'invalid',
]);
export type SettingUnresolvedReason = z.infer<typeof settingUnresolvedReasonSchema>;

// One override nothing resolves, as stored: the key it was saved under, where, the value, who
// saved it when, and why it is unresolved. The page flags it (2.7).
export const settingUnresolvedSchema = z.object({
  key: z.string(),
  scope: settingScopeSchema,
  value: z.unknown(),
  changedBy: z.string(),
  changedAt: z.string(),
  reason: settingUnresolvedReasonSchema,
});
export type SettingUnresolvedWire = z.infer<typeof settingUnresolvedSchema>;

// `GET /api/settings/unresolved`.
export const settingsUnresolvedResponseSchema = z.object({
  data: z.array(settingUnresolvedSchema),
});
export type SettingsUnresolvedResponse = z.infer<typeof settingsUnresolvedResponseSchema>;
