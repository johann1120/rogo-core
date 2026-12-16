import { z } from 'zod';

import { effortSchema } from '../agent-execution/agent.js';
import { wireSchema } from '../shared/wire.js';

// Providers and model entries (_plans/llm-provider-design/design.md, D1–D3, D15).
//
// A provider is one endpoint of a kind: an id, a kind, a URL on this box, whether it takes a
// credential. The credential itself is never here — it is `ROGO_PROVIDER_<ID>_KEY` in the box's
// env, named from the id. A model entry is one model on one provider; its provider and served
// name are its key (`<provider id>/<served name>`) and never change.

// One family of endpoints. The id set is written once, here. `typesafe` is a
// decision model's provider (TypeSafe's Jev, _plans/jev/jev-pilots-implementation.md 2.1).
export const providerKindSchema = z.enum([
  'openai_compatible',
  'openrouter',
  'alibaba',
  'ollama',
  'typesafe',
]);
export type ProviderKind = z.infer<typeof providerKindSchema>;

// The id is the middle of the credential variable's name, so it is what an env file can spell.
export const providerIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9_]+$/, 'Lowercase letters, digits and underscores only.');

const httpUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((value) => {
    try {
      const { protocol } = new URL(value);
      return protocol === 'http:' || protocol === 'https:';
    } catch {
      return false;
    }
  }, 'An http(s) URL.');

// What a run cannot work without owning: the model, the conversation, the
// tools, the stream and what it reports, the answer's shape, and the
// credential, which is always the env's. The kinds' declarations never name
// these; the schema refuses them too, so no stored row can hold one.
const OWNED_BODY_FIELDS = new Set([
  'model',
  'messages',
  'input',
  'tools',
  'tool_choice',
  'stream',
  'stream_options',
  'n',
  'response_format',
  'usage',
]);
const OWNED_HEADERS = new Set(['authorization']);

// Account settings a kind adds to its requests (D2, R8): Alibaba Cloud Model
// Studio's workspace. Never the host — the URL is the provider's own. Which
// fields a kind takes is its declaration's (`core/domain/providers/kinds.ts`);
// the api refuses the others.
export const providerAccountSchema = z
  .object({
    workspace: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type ProviderAccount = z.infer<typeof providerAccountSchema>;

// Headers sent as-is on every request (D3): transport, so free-form, and every
// harness carries them. Never the credential.
const headersSchema = z.record(z.string(), z.string()).superRefine((headers, ctx) => {
  for (const key of Object.keys(headers)) {
    if (OWNED_HEADERS.has(key.toLowerCase())) {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: `'${key}' carries the provider's key from the env; it cannot be a setting.`,
      });
    }
  }
});

// A provider holds transport only (_docs/model-settings.md): its headers. The
// request settings are the model's, on its entry (plan 5b.4).
export const providerSettingsSchema = z
  .object({
    headers: headersSchema.optional(),
  })
  .strict();
export type ProviderSettings = z.infer<typeof providerSettingsSchema>;

// One request setting's value, as the kinds declare them (plan 5b.2): a
// number, a boolean, a list of strings, or an object (OpenRouter's routing).
// Which keys an entry takes, and each one's type and range, is its kind's
// declaration narrowed by its model, checked by the api on save.
export const settingValueSchema = z.union([
  z.number(),
  z.boolean(),
  z.array(z.string()),
  z.record(z.string(), z.unknown()),
]);
export type SettingValue = z.infer<typeof settingValueSchema>;

// An entry's settings (plan 5b): the request fields sent on every request to
// the model, over what Rogo derives, and its headers over the provider's.
export const entrySettingsSchema = z
  .object({
    body: z.record(z.string(), settingValueSchema).optional(),
    headers: headersSchema.optional(),
  })
  .strict()
  .superRefine((settings, ctx) => {
    for (const key of Object.keys(settings.body ?? {})) {
      if (OWNED_BODY_FIELDS.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['body', key],
          message: `'${key}' is Rogo's to set on every request; it cannot be a setting.`,
        });
      }
    }
  });
export type EntrySettings = z.infer<typeof entrySettingsSchema>;

// How a declared setting is typed (plan 5b.2).
export const settingTypeSchema = z.enum(['number', 'integer', 'boolean', 'string_list', 'object']);
export type SettingType = z.infer<typeof settingTypeSchema>;

// One setting a kind takes on one request format. A gateway field
// (OpenRouter's `provider` routing) is the provider's, not the model's: no
// model catalogue lists it, so none narrows it.
export const settingDeclarationSchema = z.object({
  key: z.string(),
  type: settingTypeSchema,
  min: z.number().nullable(),
  max: z.number().nullable(),
  gateway: z.boolean(),
});
export type SettingDeclaration = z.infer<typeof settingDeclarationSchema>;

// What one provider kind is, as `GET /api/providers/kinds` serves it — the
// declaration the api keeps (`core/domain/providers/kinds.ts`), so no screen
// restates a kind's name or the account fields it takes (R13).
export const providerKindInfoSchema = z.object({
  kind: providerKindSchema,
  displayName: z.string(),
  defaultWire: wireSchema,
  // Whether its entries can be presets (D8, R22).
  presets: z.boolean(),
  accountFields: z.array(providerAccountSchema.keyof()),
  // The settings it takes, per request format it declares (plan 5b.2). A
  // format not listed takes none yet.
  formats: z.array(z.object({ wire: wireSchema, settings: z.array(settingDeclarationSchema) })),
  // The decision-model wires its entries can speak (_plans/jev/jev-openrouter-and-fallback.md
  // 1.1): called by Decide alone, never a format — no reasoning, no settings, no levels.
  decisionWires: z.array(wireSchema),
});
export type ProviderKindInfo = z.infer<typeof providerKindInfoSchema>;

// A preset — an OpenRouter capability (D8, R22): a model entry whose served
// name is `@preset/<slug>`, with its fallback chain and parameters on the
// entry. Rogo writes it through OpenRouter's preset API when the entry is saved
// (R42); nothing is typed on OpenRouter by hand.
export const presetSlugSchema = z
  .string()
  .min(1)
  .max(100)
  // Words of lowercase letters and digits joined by single dashes. Said as a
  // character class plus where a dash may stand, so no regex nests a repeat.
  .regex(/^[a-z0-9-]+$/, 'Lowercase letters, digits and single dashes.')
  .refine(
    (slug) => !slug.startsWith('-') && !slug.endsWith('-') && !slug.includes('--'),
    'Lowercase letters, digits and single dashes.',
  );

export const entryPresetSchema = z.object({
  slug: presetSlugSchema,
  // The chain, in order: the first is the model asked for, the rest what
  // OpenRouter falls back to (D7).
  models: z.array(z.string().trim().min(1).max(200)).min(1).max(10),
  // Other preset parameters, sent as-is with the chain (temperature, provider
  // routing…). Never `model` or `models`: those are the chain's.
  parameters: z
    .record(z.string(), z.unknown())
    .refine((p) => !('model' in p) && !('models' in p), 'model and models are the chain.')
    .default({}),
});
export type EntryPreset = z.infer<typeof entryPresetSchema>;

export const modelEntrySchema = z.object({
  id: z.uuid(),
  providerId: z.string(),
  servedName: z.string(),
  label: z.string(),
  family: z.string().nullable(),
  contextWindow: z.number().int().nullable(),
  // The efforts the model takes, lowest first (D5, R16). Empty: not stated,
  // and every rung passes through.
  levels: z.array(effortSchema),
  // The entry's wire when it is not its provider's (D6); null = the provider's.
  wire: wireSchema.nullable(),
  // The preset this entry is, on a kind that has presets (D8); null otherwise.
  preset: entryPresetSchema.nullable(),
  settings: entrySettingsSchema,
  // The settings its provider publishes the model takes (plan 5b.3), read at
  // save; null when the provider publishes none, and the kind's set holds.
  supportedSettings: z.array(z.string()).nullable(),
  disabled: z.boolean(),
  // How many agents run it: family is fixed from the first.
  agentCount: z.number().int(),
});
export type ModelEntry = z.infer<typeof modelEntrySchema>;

export const providerSchema = z.object({
  id: z.string(),
  kind: providerKindSchema,
  baseUrl: z.string().nullable(),
  wire: wireSchema,
  keyed: z.boolean(),
  account: providerAccountSchema,
  // Whether this box's api holds `ROGO_PROVIDER_<ID>_KEY`. Meaningless for a provider that is
  // not keyed. The value is never sent.
  keySet: z.boolean(),
  keyEnv: z.string(),
  settings: providerSettingsSchema,
  disabled: z.boolean(),
  entries: z.array(modelEntrySchema),
});
export type Provider = z.infer<typeof providerSchema>;

export const createProviderBodySchema = z.object({
  id: providerIdSchema,
  kind: providerKindSchema,
  baseUrl: httpUrlSchema,
  wire: wireSchema.default('chat_completions'),
  keyed: z.boolean().default(false),
  account: providerAccountSchema.optional(),
  settings: providerSettingsSchema.optional(),
});
export type CreateProviderBody = z.infer<typeof createProviderBodySchema>;

// Id, kind and keyed never change (D15); a URL is set, never cleared.
export const updateProviderBodySchema = z
  .object({
    baseUrl: httpUrlSchema.optional(),
    account: providerAccountSchema.optional(),
    settings: providerSettingsSchema.optional(),
    disabled: z.boolean().optional(),
  })
  .strict();
export type UpdateProviderBody = z.infer<typeof updateProviderBodySchema>;

const labelSchema = z.string().trim().min(1).max(255);
const familySchema = z.string().trim().min(1).max(64);

export const createModelEntryBodySchema = z.object({
  servedName: z.string().trim().min(1).max(255),
  label: labelSchema,
  family: familySchema.nullable().optional(),
  contextWindow: z.number().int().positive().nullable().optional(),
  levels: z.array(effortSchema).optional(),
  wire: wireSchema.nullable().optional(),
  // On a kind with presets: the served name is then `@preset/<slug>`, and the
  // preset is written to the provider when the entry is saved.
  preset: entryPresetSchema.optional(),
  settings: entrySettingsSchema.optional(),
});
export type CreateModelEntryBody = z.infer<typeof createModelEntryBodySchema>;

// Provider and served name never change: a different model is a new entry (D15).
export const updateModelEntryBodySchema = z
  .object({
    label: labelSchema.optional(),
    family: familySchema.nullable().optional(),
    contextWindow: z.number().int().positive().nullable().optional(),
    // A level an agent's effort uses is never removed (D15).
    levels: z.array(effortSchema).optional(),
    // The chain and parameters may change; the slug never does (it is the
    // served name, D15). Saving writes a new version on the provider.
    preset: entryPresetSchema.optional(),
    settings: entrySettingsSchema.optional(),
    disabled: z.boolean().optional(),
  })
  .strict();
export type UpdateModelEntryBody = z.infer<typeof updateModelEntryBodySchema>;

// What saving an entry did on its provider (D8): the preset version written, or
// null when none was — the body carried no preset, or the provider's designated
// version already was this chain and these parameters.
export const presetWrittenSchema = z.object({ versionId: z.string() }).nullable();
export type PresetWritten = z.infer<typeof presetWrittenSchema>;

// The answer to creating or editing a model entry.
export const modelEntrySavedSchema = z.object({
  data: modelEntrySchema,
  presetWritten: presetWrittenSchema,
  // Why the provider's catalogue could not be read for the model's settings
  // (plan 5b.3): the stored set was kept. Null when it was read, or the
  // provider publishes none.
  catalogueUnread: z.string().nullable(),
});
export type ModelEntrySaved = z.infer<typeof modelEntrySavedSchema>;

// One model a provider says it serves ("fetch models", D3).
export const discoveredModelSchema = z.object({
  servedName: z.string(),
  name: z.string().nullable(),
  contextWindow: z.number().int().nullable(),
  // The request parameters the provider says the model takes (OpenRouter's
  // `supported_parameters`); null when it publishes none.
  supportedParameters: z.array(z.string()).nullable(),
});
export type DiscoveredModel = z.infer<typeof discoveredModelSchema>;

// One recorded change to a provider or one of its entries (D15).
export const providerChangeSchema = z.object({
  id: z.uuid(),
  eventType: z.string(),
  at: z.string(),
  userId: z.string().nullable(),
  data: z.record(z.string(), z.unknown()),
});
export type ProviderChange = z.infer<typeof providerChangeSchema>;
