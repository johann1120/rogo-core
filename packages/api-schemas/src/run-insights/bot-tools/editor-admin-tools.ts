import { z } from 'zod';
import { createAgentBodySchema, harnessIdSchema } from '../../agent-execution/agent.js';
import { capabilityBodySchema } from '../../dispatch/capabilities/capability.js';
import {
  clearModelRateOverrideQuerySchema,
  setModelRateOverrideBodySchema,
} from '../../models/model-rates.js';
import { modelUseParamsSchema, putModelUseBodySchema } from '../../models/model-uses.js';
import {
  createModelEntryBodySchema,
  createProviderBodySchema,
  providerIdSchema,
  updateModelEntryBodySchema,
  updateProviderBodySchema,
} from '../../models/provider.js';
import { planMonthQuerySchema, updateSubscriptionBodySchema } from '../../models/subscription.js';
import {
  grantCreateBodySchema,
  personCreateBodySchema,
} from '../../organization/identity/people.js';
import {
  systemCreateBodySchema,
  systemUpdateBodySchema,
} from '../../organization/identity/systems.js';
import {
  createRepositoryBodySchema,
  updateRepositoryBodySchema,
} from '../../organization/repository.js';
import {
  putSettingBodySchema,
  settingHistoryQuerySchema,
  settingParamsSchema,
  settingScopeSchema,
} from '../../platform/settings.js';
import { botHookRedeliverBodySchema, botHookUpdateBodySchema } from '../bot-hooks/bot-hooks.js';

const nothing = z.strictObject({});
const { key } = settingParamsSchema.shape;
const harness = harnessIdSchema;
const providerId = providerIdSchema;
const systemId = z.uuid();
const hook = { systemId, hookId: z.uuid() };
const capability = { customerId: z.uuid(), capabilityId: z.uuid() };

function changesSomething(ids: readonly string[]) {
  return (args: object) =>
    Object.entries(args).some(([name, value]) => !ids.includes(name) && value !== undefined);
}
const SAY = { message: 'Say what changes.' };

export const orgLevelSchema = z.enum(['client', 'customer', 'product', 'project']);
export type OrgLevel = z.infer<typeof orgLevelSchema>;
export const orgDeleteLevelSchema = z.enum([...orgLevelSchema.options, 'repository']);
export type OrgDeleteLevel = z.infer<typeof orgDeleteLevelSchema>;

const count = z.number().int().nonnegative();
export const orgGoesWithSchema = z
  .strictObject({
    customers: count,
    products: count,
    projects: count,
    repositories: count,
    changeRequests: count,
    activityAgents: count,
    sites: count,
    grants: count,
  })
  .describe('What is deleted with it, exactly as org_delete_preview answered it.');
export type OrgGoesWith = z.infer<typeof orgGoesWithSchema>;

const deleted = {
  name: z.string().min(1).max(255).describe('Its name, as org_delete_preview answered it.'),
  goesWith: orgGoesWithSchema,
};

const grantPlaceSchema = z.object({
  kind: z.enum(['everything', 'client', 'customer', 'product', 'project']),
  id: z.uuid().optional(),
});

export const EDITOR_ADMIN_TOOL_INPUTS = {
  setting_set: putSettingBodySchema.extend({ key }),
  setting_clear: z.strictObject({ key, scope: settingScopeSchema }),
  setting_history: settingHistoryQuerySchema.extend({ key }),
  settings_unresolved: nothing,
  agent_create: createAgentBodySchema,
  agent_delete: z.strictObject({ agentId: z.uuid() }),
  agent_options: nothing,
  assignments_apply_defaults: nothing,
  capabilities_list: z.strictObject({ customerId: z.uuid() }),
  capability_add: capabilityBodySchema,
  capability_change: z
    .strictObject({
      ...capability,
      name: capabilityBodySchema.shape.name.optional(),
      purpose: capabilityBodySchema.shape.purpose.unwrap().optional(),
      members: capabilityBodySchema.shape.members.optional(),
    })
    .refine(changesSomething(Object.keys(capability)), SAY),
  capability_remove: z.strictObject(capability),
  provider_kinds: nothing,
  provider_add: createProviderBodySchema.omit({ id: true }).extend({ providerId }),
  provider_change: updateProviderBodySchema
    .safeExtend({ providerId })
    .refine(changesSomething(['providerId']), SAY),
  model_entry_add: createModelEntryBodySchema.extend({ providerId }),
  model_entry_change: updateModelEntryBodySchema
    .safeExtend({ modelEntryId: z.uuid() })
    .refine(changesSomething(['modelEntryId']), SAY),
  model_uses_list: nothing,
  model_use_set: putModelUseBodySchema.extend(modelUseParamsSchema.shape),
  model_rates_list: nothing,
  model_rate_set: setModelRateOverrideBodySchema,
  model_rate_remove: clearModelRateOverrideQuerySchema,
  subscription_change: updateSubscriptionBodySchema
    .safeExtend({ harness })
    .refine(changesSomething(['harness']), SAY),
  subscription_clear_cooldown: z.strictObject({ harness }),
  subscription_release_leases: z.strictObject({ harness }),
  subscription_refresh_usage: z.strictObject({ harness }),
  subscription_figures: planMonthQuerySchema,
  person_invite: personCreateBodySchema,
  person_grant: z
    .strictObject({
      personId: z.uuid(),
      role: z.enum(['super_admin', 'viewer', 'requester', 'product_owner', 'engineer']),
      place: grantPlaceSchema.describe(
        '`{ kind: "everything" }` for super_admin; for every other role a client, customer, product or project and its id.',
      ),
    })
    .superRefine(({ role, place }, ctx) => {
      const grant = grantCreateBodySchema.safeParse({ role, place });
      if (!grant.success)
        ctx.addIssue({
          code: 'custom',
          path: ['place'],
          message: 'Only super_admin is given everywhere; every other role names a place.',
        });
    }),
  person_grant_remove: z.strictObject({ grantId: z.uuid() }),
  systems_list: nothing,
  system_add: systemCreateBodySchema,
  system_change: systemUpdateBodySchema
    .safeExtend({ systemId })
    .refine(changesSomething(['systemId']), SAY),
  hooks_list: z.strictObject({ systemId }),
  hook_change: botHookUpdateBodySchema
    .safeExtend(hook)
    .refine(changesSomething(Object.keys(hook)), SAY),
  hook_remove: z.strictObject(hook),
  hook_test: z.strictObject(hook),
  hook_redeliver: botHookRedeliverBodySchema.extend(hook),
  repositories_list: z.strictObject({
    projectId: z.uuid().optional(),
    repositoryId: z.uuid().optional(),
  }),
  repository_register: createRepositoryBodySchema.omit({ settings: true }).strict(),
  repository_edit: updateRepositoryBodySchema
    .omit({ settings: true })
    .extend({ repositoryId: z.uuid() })
    .strict()
    .refine(changesSomething(['repositoryId']), SAY),
  repository_delete: z.strictObject({ repositoryId: z.uuid(), ...deleted }),
  repository_area_map: z.strictObject({ repositoryId: z.uuid() }),
  org_edit: z
    .strictObject({
      level: orgLevelSchema,
      id: z.uuid(),
      name: z.string().trim().min(1).max(255).optional(),
      description: z.string().max(2000).nullable().optional(),
      isActive: z.boolean().optional(),
    })
    .refine(changesSomething(['level', 'id']), SAY),
  org_delete_preview: z.strictObject({ level: orgDeleteLevelSchema, id: z.uuid() }),
  org_delete: z.strictObject({ level: orgLevelSchema, id: z.uuid(), ...deleted }),
  notifications_list: z.strictObject({
    unreadOnly: z.boolean().optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }),
  notifications_mark_read: z.strictObject({
    notificationId: z.uuid().optional().describe('Left out: every one of yours.'),
  }),
} as const;
