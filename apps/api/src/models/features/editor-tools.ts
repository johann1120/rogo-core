import type { Provider } from '@rogo/api-schemas';
import type { EditorTools } from '../../platform/core/agent-toolsets/EditorTools.port.js';
import { actorId } from '../../shared/core/domain/actor.js';
import { monthOf } from '../core/domain/subscriptions/plan-figures.js';
import { listModelUses, setModelUse } from './model-uses/model-uses.routes.js';
import {
  addModelEntry,
  addProvider,
  changeModelEntry,
  changeProvider,
  clearModelRate,
  listModelRates,
  providerKinds,
  type SavedModelEntry,
  setModelRate,
} from './providers/providers.routes.js';
import {
  changeSubscription,
  clearSubscriptionCooldown,
  readPlanFigures,
  refreshSubscriptionUsage,
  releaseSubscriptionLeases,
} from './subscriptions/subscriptions.routes.js';

const savedProvider = ({ id, kind, keyed, keySet, keyEnv, disabled }: Provider) => ({
  id,
  kind,
  keyed,
  keySet,
  keyEnv,
  disabled,
});
const savedEntry = ({ data, presetWritten, catalogueUnread }: SavedModelEntry) => ({
  entry: {
    id: data.id,
    providerId: data.providerId,
    servedName: data.servedName,
    label: data.label,
    family: data.family,
    contextWindow: data.contextWindow,
    levels: data.levels,
    disabled: data.disabled,
  },
  presetWritten,
  catalogueUnread,
});

export const MODEL_TOOLS = {
  provider_kinds: {
    effect: 'read',
    description:
      'The kinds of provider Rogo can call: the formats each speaks, the account fields it takes and the settings it knows.',
    run: () => Promise.resolve({ kinds: providerKinds() }),
  },
  provider_add: {
    effect: 'act',
    description:
      'Add a model provider: `providerId`, its `kind` (from provider_kinds) and `baseUrl`. Never send its key: `keyEnv` in the answer names the variable the box reads it from, and `keySet` whether it is there.',
    run: async (by, { providerId, ...body }) =>
      savedProvider(await addProvider({ ...body, id: providerId }, actorId(by))),
  },
  provider_change: {
    effect: 'act',
    description:
      'Change a provider’s URL, account or settings, or disable it. What you leave out stays; `account` and `settings` are each replaced whole.',
    run: async (by, { providerId, ...body }) =>
      savedProvider(await changeProvider(providerId, body, actorId(by))),
  },
  model_entry_add: {
    effect: 'act',
    description:
      'Add a model to a provider: `servedName` is the provider’s own name for it (provider_models lists them), `label` is ours.',
    run: async (by, { providerId, ...body }) =>
      savedEntry(await addModelEntry(providerId, body, actorId(by))),
  },
  model_entry_change: {
    effect: 'act',
    description:
      'Change a model entry (`modelEntryId` from providers_list), or disable it. What you leave out stays. Its provider and served name never change.',
    run: async (by, { modelEntryId, ...body }) =>
      savedEntry(await changeModelEntry(modelEntryId, body, actorId(by))),
  },
  model_uses_list: {
    effect: 'read',
    description:
      'What Rogo itself calls a model for, outside the steps: the model and fallbacks of each use, and the ones it can take.',
    run: async () => ({ uses: await listModelUses() }),
  },
  model_use_set: {
    effect: 'act',
    description:
      'Choose the model of one use (`useId` from model_uses_list) and its fallbacks, in order. Both are replaced; a null `entryId` leaves the use without a model.',
    run: (by, { useId, ...body }) => setModelUse(useId, body, actorId(by)),
  },
  model_rates_list: {
    effect: 'read',
    description:
      'The price of each model, in USD per million tokens as `unit` says: the one in force, the one Rogo ships, and yours over it.',
    run: () => listModelRates(),
  },
  model_rate_set: {
    effect: 'act',
    description:
      'Set your own price for a model, over the one Rogo ships: `prompt`, `completion` and `cacheRead`, in the unit of model_rates_list.',
    run: (by, body) => setModelRate(body, actorId(by)),
  },
  model_rate_remove: {
    effect: 'act',
    description: 'Remove your own price for a model: the one Rogo ships is in force again.',
    run: (_by, { model }) => clearModelRate(model),
  },
  subscription_change: {
    effect: 'act',
    description:
      'Change a subscription: on or off, how many runs at once, the percent of the plan to keep free, the slots for analysis and questions, and the monthly price. What you leave out stays.',
    run: (_by, { harness, ...body }) => changeSubscription(harness, body),
  },
  subscription_clear_cooldown: {
    effect: 'act',
    description:
      'Let a subscription run again before its cooldown ends. Refused while its login is missing.',
    run: (_by, { harness }) => clearSubscriptionCooldown(harness),
  },
  subscription_release_leases: {
    effect: 'act',
    description:
      'Free every slot of a subscription, also those a run still holds: only after a crash left them taken.',
    run: (_by, { harness }) => releaseSubscriptionLeases(harness),
  },
  subscription_refresh_usage: {
    effect: 'act',
    description: 'Ask the plan now how much of it is used, where the harness can be asked.',
    run: (by, { harness }) => refreshSubscriptionUsage(harness, actorId(by)),
  },
  subscription_figures: {
    effect: 'read',
    description:
      'What each plan gave in one `month` (YYYY-MM, this one if left out) against its price, and each model’s cost and cache use.',
    run: (_by, { month }) => readPlanFigures(month ?? monthOf(new Date())),
  },
} as const satisfies Partial<EditorTools>;
