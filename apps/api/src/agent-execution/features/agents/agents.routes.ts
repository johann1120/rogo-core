import {
  agentNamePreviewQuerySchema,
  type CreateAgentBody,
  createAgentBodySchema,
  idParamSchema,
  listQuerySchema,
  MAX_SUBSCRIPTION_FALLBACKS,
  type SubscriptionLink,
  subscriptionFallbacksSchema,
  type UpdateAgentBody,
  updateAgentBodySchema,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { type Router as ExpressRouter, Router } from 'express';
import type {
  AgentProfileFields,
  CreateAgentInput,
  UpdateAgentInput,
} from '../../../change-requests/core/domain/inputs.js';
import { formatLevels } from '../../../models/core/domain/providers/kinds.js';
import { modelRefOf } from '../../../models/core/domain/providers/provider.js';
import {
  carriesSettings,
  formatReason,
  settingKeys,
  uncarriedSettingsReason,
} from '../../../models/core/domain/providers/settings.js';
import { type ChainMain, chainRefusal } from '../../../models/core/domain/subscriptions/chain.js';
import {
  getProviderRegistry,
  type IProviderRegistry,
} from '../../../models/core/ports/ProviderRegistry.port.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import type { Agent } from '../../../shared/core/domain/types.js';
import { badRequest, conflict, notFound } from '../../../shared/features/_shared/httpErrors.js';
import { serialiseAgent, serialisePage } from '../../../shared/features/_shared/serialise.js';
import { budgetRefusal } from '../../core/domain/agent-budget.js';
import { type AgentNameAttributes, computeAgentName } from '../../core/domain/agent-name.js';
import { type AgentTurnCapOf, agentTurnCapsAtGlobal } from '../../core/domain/agent-turn-cap.js';
import {
  allHarnessCapabilities,
  type Effort,
  type ExecutionProfile,
  harnessCapabilities,
} from '../../core/domain/execution-profile.js';
import {
  allExecutionProfiles,
  executionProfile,
  NO_MODEL_PROFILE,
} from '../../core/domain/profile-catalog.js';
import { getAgentService } from '../../core/ports/AgentService.port.js';

export const agentsRouter: ExpressRouter = Router();

// The execution profile catalog (execution-profiles Phase 1). Read-only and
// code-owned: this is what the agents page's profile picker is fed from, so the
// UI offers exactly the tuples the platform can actually run.
//
// Declared BEFORE `/:id` — Express matches in order, and `/execution-profiles`
// would otherwise be swallowed as an id and 400 on the uuid check.
agentsRouter.get('/execution-profiles', (_req, res) => {
  res.json({ data: allExecutionProfiles() });
});

// What each harness can actually express — the SAME declaration the catalog
// validates against (`execution-profile.ts`). The create form's effort picker
// reads its options from here, not from the efforts the catalog profiles
// happen to carry: a catalog entry is a preset, and offering only its effort
// made the pick a consequence of the other three rather than a choice.
//
// Declared before `/:id` for the same reason as the route above.
export function harnessOptions() {
  return allHarnessCapabilities().map((c) => ({
    id: c.id,
    displayName: c.displayName,
    modes: c.modes,
    efforts: c.efforts,
    fast: c.fast,
    authModes: c.authModes,
    usdMetered: c.usdMetered,
    wires: c.modelApis,
    routed: isRouted(c.id),
  }));
}

agentsRouter.get('/harnesses', (_req, res) => {
  res.json({ data: harnessOptions() });
});

// The wire still carries a profile id under `configuration.profile` (the web
// picker's own shape, unchanged by admin-ui-execution-and-defaults Phase 10)
// — this is the ONE place it is resolved into the agent row's own harness/
// model/mode/effort/caps columns, at write time, so a missing, stale or
// unknown profile is a 400 on the request that wrote it rather than a crash
// on the change request that later picks the agent up. Returns the resolved
// fields plus the trimmed `configuration` (profile fields never persist
// there — only per-agent `parameters` do).
//
// `effort` is the one profile field a request may override: the catalog entry
// supplies the rest of the tuple (caps, permission mode, credential), but how
// hard the model thinks is the operator's call per agent and is part of the
// computed name. `undefined` = take the profile's; `null` = deliberately none.
//
// `configuration.modelEntryId` is the other override: the model entry a
// routed agent runs (llm-provider-design D4). A preset is a model entry now
// (D8, Phase 3), so `configuration.presetId` is refused, naming the change.
async function resolveProfileFields(
  type: string,
  configuration: unknown,
  effort: Effort | null | undefined,
): Promise<{ fields: AgentProfileFields; configuration: Record<string, unknown> }> {
  const raw = (configuration ?? {}) as Record<string, unknown>;
  if (raw['presetId'] !== undefined) {
    throw badRequest(
      'configuration.presetId is gone: a preset is a model entry now — pick it as configuration.modelEntryId.',
    );
  }
  const profileId = raw['profile'];
  if (typeof profileId !== 'string' || profileId.length === 0) {
    throw badRequest('Agent configuration is not runnable: names no profile');
  }
  let profile: ExecutionProfile;
  try {
    profile = executionProfile(profileId);
  } catch (error) {
    throw badRequest(
      `Agent configuration is not runnable: ${errorMessage(error, 'unknown execution profile')}`,
      undefined,
      error,
    );
  }
  assertTypeAgreesWithHarness(type, profile.harness, profile.id);
  const resolvedEffort = effort === undefined ? profile.effort : effort;
  assertEffortSupported(profile.harness, resolvedEffort);
  const parameters =
    typeof raw['parameters'] === 'object' && raw['parameters'] !== null
      ? (raw['parameters'] as Record<string, unknown>)
      : {};

  const { model, family, contextWindow, authMode, modelEntryId } = await modelFields(profile, raw);
  if (modelEntryId !== null) await assertEntryTakes(profile.harness, modelEntryId, resolvedEffort);
  const fallbackEntryIds = await fallbackChain(
    profile.harness,
    modelEntryId,
    raw['fallbackEntryIds'],
  );
  await assertSettingsCarried(profile.harness, profile.mode, [modelEntryId, ...fallbackEntryIds]);
  const subscriptionFallbacks = subscriptionChain(
    { harness: profile.harness, mode: profile.mode, model, modelEntryId, fallbackEntryIds },
    raw['subscriptionFallbacks'],
  );
  // The form may set the ceiling (Phase 4c); the template's stands otherwise.
  const maxBudgetUsd = budgetOf(raw['maxBudgetUsd'], profile.maxBudgetUsd);
  const refusal = budgetRefusal({
    modelEntryId,
    metered: await isMetered([modelEntryId, ...fallbackEntryIds]),
    harness: profile.harness,
    maxBudgetUsd,
  });
  if (refusal !== null) {
    throw badRequest(`Agent configuration is not runnable: ${refusal}`);
  }

  return {
    fields: {
      harness: profile.harness,
      model,
      modelEntryId,
      fallbackEntryIds,
      subscriptionFallbacks,
      mode: profile.mode,
      effort: resolvedEffort,
      maxBudgetUsd,
      taskBudgetTokens: profile.taskBudgetTokens,
      permissionMode: profile.permissionMode,
      authMode,
      contextWindow,
      family,
    },
    configuration: { parameters },
  };
}

// What the agent runs on: its model entry's model, lineage and window and its
// provider's credential mode when it has an entry (llm-provider-design D4) —
// the template supplies the run shape only — else the template's own model.
async function modelFields(
  profile: ExecutionProfile,
  raw: Record<string, unknown>,
): Promise<{
  model: string | null;
  family: string | null;
  contextWindow: number | null;
  authMode: ExecutionProfile['authMode'];
  modelEntryId: string | null;
}> {
  const found = await entryForAgent(profile, raw);
  if (found !== null) {
    const off = disabledReason(found);
    if (off !== null) throw badRequest(`Agent configuration is not runnable: ${off}`);
    return {
      model: modelRefOf(found.entry),
      family: found.entry.family,
      contextWindow: found.entry.contextWindow,
      authMode: found.provider.keyed ? 'api_key' : 'none',
      modelEntryId: found.entry.id,
    };
  }
  return {
    model: profile.model,
    // A harness that owns its model access names its lineage in its
    // declaration (subscription-fallback D2).
    family: harnessCapabilities(profile.harness).family,
    contextWindow: profile.contextWindow,
    authMode: profile.authMode,
    modelEntryId: null,
  };
}

// Whether agents on a harness run a model entry: a harness pointed at a
// provider declares the wires it drives. Claude Code owns its model access.
function isRouted(harness: ExecutionProfile['harness']): boolean {
  return harnessCapabilities(harness).modelApis.length > 0;
}

type EntryWithProvider = NonNullable<Awaited<ReturnType<IProviderRegistry['entryById']>>>;

// The model entry an agent written from this profile runs: the one the form
// picked (`configuration.modelEntryId`), else the one the template's model
// names. Null for
// a harness that owns its model access, and for a model no entry describes.
async function entryForAgent(
  profile: ExecutionProfile,
  raw: Record<string, unknown>,
): Promise<EntryWithProvider | null> {
  const picked = raw['modelEntryId'];
  if (picked !== undefined && picked !== null) return await pickedEntry(profile, picked);
  if (!isRouted(profile.harness)) return null;
  return profile.model === null ? null : await namedEntry(profile.model);
}

async function pickedEntry(profile: ExecutionProfile, picked: unknown): Promise<EntryWithProvider> {
  if (!isRouted(profile.harness)) {
    throw badRequest(
      `Profile '${profile.id}' runs on harness '${profile.harness}', which reaches its model itself: it takes no model entry.`,
    );
  }
  const found = typeof picked === 'string' ? await getProviderRegistry().entryById(picked) : null;
  if (found === null) throw badRequest(`Unknown model entry '${JSON.stringify(picked)}'.`);
  return found;
}

async function namedEntry(model: string): Promise<EntryWithProvider | null> {
  const registry = getProviderRegistry();
  const named = await registry.entry(model);
  return named === null ? null : await registry.entryById(named.id);
}

// What a model entry's model can do, checked when an agent is written rather
// than at run time (D5, D6, R20): the effort is one of the levels the entry
// states (all pass when it states none), and the harness drives the wire the
// entry speaks.
async function assertEntryTakes(
  harness: ExecutionProfile['harness'],
  modelEntryId: string,
  effort: Effort | null,
): Promise<void> {
  const found = await getProviderRegistry().entryById(modelEntryId);
  if (found === null) return;
  const { entry, provider } = found;
  const wire = entry.wire ?? provider.wire;
  // A format its kind has not built has no reasoning spelling: every run on
  // it would fail (plan 6). Saves refuse one; this catches an older row.
  const unbuilt = formatReason(provider.kind, wire, `Model entry '${modelRefOf(entry)}'`);
  if (unbuilt !== null) throw badRequest(unbuilt);
  // Its levels, else every rung — cut to what its format can say (plan 6.2).
  const says = formatLevels(provider.kind, wire);
  const levels = (entry.levels.length > 0 ? entry.levels : says).filter((level) =>
    says.includes(level),
  );
  if (effort !== null && !levels.includes(effort)) {
    throw badRequest(
      `Model entry '${modelRefOf(entry)}' does not take effort '${effort}'. It takes: ${levels.join(', ')}.`,
    );
  }
  const wires = harnessCapabilities(harness).modelApis;
  if (!wires.includes(wire)) {
    throw badRequest(
      `Harness '${harness}' does not drive the '${wire}' wire that model entry '${modelRefOf(entry)}' speaks. ` +
        `It drives: ${wires.join(', ') || '(none)'}.`,
    );
  }
}

// An entry's request settings reach the request only where the harness, in
// this mode, writes the run's own configuration (plan 5b.5); elsewhere they
// would be stored and never sent, so the write is refused.
async function assertSettingsCarried(
  harness: ExecutionProfile['harness'],
  mode: ExecutionProfile['mode'],
  entryIds: readonly (string | null)[],
): Promise<void> {
  if (carriesSettings(harness, mode)) return;
  const registry = getProviderRegistry();
  for (const id of entryIds) {
    const found = id === null ? null : await registry.entryById(id);
    if (found !== null && settingKeys(found.entry).length > 0) {
      throw badRequest(uncarriedSettingsReason({ harness, mode }, found.entry));
    }
  }
}

// The subscription chain a write states (subscription-fallback D4): at most two
// `{profile, effort}` links on subscription harnesses, each running the row's
// mode at an effort its harness takes, none repeating the main or another, on
// a headless agent with no model-entry chain. Families may differ: crossing
// vendors is the point.
function subscriptionChain(main: ChainMain, raw: unknown): SubscriptionLink[] {
  if (raw === undefined || raw === null) return [];
  const parsed = subscriptionFallbacksSchema.safeParse(raw);
  if (!parsed.success) {
    throw badRequest(
      `subscriptionFallbacks must be at most ${String(MAX_SUBSCRIPTION_FALLBACKS)} links of {profile, effort}.`,
    );
  }
  const refusal = chainRefusal(main, parsed.data);
  if (refusal !== null) throw badRequest(`Agent configuration is not runnable: ${refusal}`);
  return parsed.data;
}

// The entries a run fails over to, in order (D7, R41), as the write states
// them: each exists, is enabled, is not the agent's own entry nor named twice,
// speaks a wire the harness drives, and is of the agent's own family — a
// fallback of another lineage could make an L3 reviewer the producer's kin
// mid-run. An unknown family never qualifies: it cannot be shown to match.
async function fallbackChain(
  harness: ExecutionProfile['harness'],
  modelEntryId: string | null,
  raw: unknown,
): Promise<string[]> {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || !raw.every((id): id is string => typeof id === 'string')) {
    throw badRequest('fallbackEntryIds must be a list of model entry ids.');
  }
  if (raw.length === 0) return [];
  if (modelEntryId === null) {
    throw badRequest('Only an agent on a model entry can fail over: pick its entry first.');
  }
  const registry = getProviderRegistry();
  const primary = await registry.entryById(modelEntryId);
  const family = primary?.entry.family ?? null;
  const seen = new Set([modelEntryId]);
  for (const id of raw) {
    if (seen.has(id)) {
      throw badRequest(`Model entry '${id}' is in the chain twice, or is the agent's own entry.`);
    }
    seen.add(id);
    const found = await registry.entryById(id);
    if (found === null) throw badRequest(`Unknown model entry '${id}' in the fallback chain.`);
    const key = modelRefOf(found.entry);
    const off = disabledReason(found);
    if (off !== null) throw badRequest(`The fallback chain cannot run: ${off}`);
    if (family === null || found.entry.family !== family) {
      throw badRequest(
        `Fallback '${key}' is of family '${found.entry.family ?? 'unknown'}', not the agent's ` +
          `'${family ?? 'unknown'}': a chain stays in its family (R41).`,
      );
    }
    await assertEntryTakes(harness, id, null);
  }
  return [...raw];
}

// A USD ceiling as a write states it: a number, `null` for none, absent for
// the template's.
function budgetOf(raw: unknown, template: number | null): number | null {
  if (raw === undefined) return template;
  if (raw === null) return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw badRequest('maxBudgetUsd must be a number of USD, or null for none.');
  }
  return raw;
}

// Whether any of these entries is on a keyed provider — billed (D9).
async function isMetered(entryIds: readonly (string | null)[]): Promise<boolean> {
  const registry = getProviderRegistry();
  for (const id of entryIds) {
    if (id === null) continue;
    const found = await registry.entryById(id);
    if (found?.provider.keyed === true) return true;
  }
  return false;
}

// Why an agent on this entry cannot run now, or null (D15).
function disabledReason({ entry, provider }: EntryWithProvider): string | null {
  if (provider.disabled) return `provider '${provider.id}' is disabled.`;
  if (entry.disabled) return `model entry '${modelRefOf(entry)}' is disabled.`;
  return null;
}

// A harness expresses the efforts it declares and no others — a `none` harness
// expresses nothing, and dsh's provider route stops at 'high'. An agent that
// RUNS a model must name one: "send nothing and let the harness decide" is not
// a state any more, because it showed as a blank cell and dropped the last
// segment of the computed name. Checked against the declared capability rather
// than a list restated here, so a harness that gains a rung needs no change at
// this call site.
function assertEffortSupported(harness: string, effort: Effort | null): void {
  const caps = harnessCapabilities(harness as ExecutionProfile['harness']);
  if (effort === null) {
    if (caps.efforts.length === 0) return;
    throw badRequest(
      `An agent on harness '${harness}' runs a model, so it must name an effort. ` +
        `Pick one of: ${caps.efforts.join(', ')}.`,
    );
  }
  if (!caps.efforts.includes(effort)) {
    throw badRequest(
      `Harness '${harness}' cannot express effort '${effort}'. ` +
        `Supported: ${caps.efforts.join(', ') || '(none)'}.`,
    );
  }
}

// The ONE place a row's type and its harness are checked to agree
// (harness-session-modes D2). `type` says who the agent is; the harness says
// how it runs. A `model` on `none` would run nothing and a `human` on a real
// harness would claim a model a person does not have — both are the row
// lying about itself, and the write is where that is cheapest to refuse.
// `label` names the profile id when there is one (a fresh pick), or is
// omitted when re-checking an existing row's own harness against a new
// `type` alone (a PUT that changes type but not `configuration`).
function assertTypeAgreesWithHarness(type: string, harness: string, label?: string): void {
  const runsModel = harness !== 'none';
  const named = label ?? `harness '${harness}'`;
  if (type === 'model' && !runsModel) {
    throw badRequest(
      `Agent type 'model' needs a profile that runs a model; '${named}' runs none. Pick a headless, auto-session or user-session profile.`,
    );
  }
  if (type !== 'model' && runsModel) {
    throw badRequest(
      `Agent type '${type}' runs no model, but '${named}' does (harness '${harness}'). Use '${NO_MODEL_PROFILE}'.`,
    );
  }
}

// An agent as the wire carries it: its row, with the turn cap its runs are held to at global
// scope and the setting that cap comes from (_plans/agent-run-caps-as-settings.md, 3.3). The row
// owns no cap: both fields come from the settings.
function withTurnCap(agent: Agent, capOf: AgentTurnCapOf) {
  return { ...serialiseAgent(agent), ...capOf(agent) };
}

async function agentWire(agent: Agent) {
  return withTurnCap(agent, await agentTurnCapsAtGlobal());
}

agentsRouter.get('/', validate({ query: listQuerySchema }), async (req, res) => {
  const { cursor, limit } = req.query as { cursor?: string; limit?: number };
  const page = await getAgentService().list({
    ...(cursor !== undefined && { cursor }),
    ...(limit !== undefined && { limit }),
  });
  const capOf = await agentTurnCapsAtGlobal();
  res.json(serialisePage(page, (agent) => withTurnCap(agent, capOf)));
});

// An agent IS its attributes — a row with the same type, harness, model, mode
// and effort as another would be the same agent under a second id, and the two
// would compute the same name. Refused on the write, whether the collision is
// created (POST) or edited into existence (PUT raising an effort onto the exact
// attributes a sibling row already has). `self` is excused: a PUT that changes
// nothing name-bearing still finds its own row.
// The name an agent with these attributes computes. The model word comes from
// the model entry the model names, the same way every READ resolves it —
// resolved the same way here, or a write would look for a name no read ever
// produces and every twin would slip through.
async function nameOf(attrs: AgentNameAttributes): Promise<string> {
  const entry = attrs.model === null ? null : await getProviderRegistry().entry(attrs.model);
  return computeAgentName({
    ...attrs,
    modelLabel: entry?.label ?? null,
    modelProvider: entry?.providerId ?? null,
  });
}

// A query parameter that carries JSON, parsed or refused naming it.
function jsonOf(text: string, name: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw badRequest(`${name} must be JSON.`, undefined, error);
  }
}

async function assertNoTwin(self: string | null, attrs: AgentNameAttributes): Promise<void> {
  const twin = await getAgentService().findByName(await nameOf(attrs));
  if (twin && twin.id !== self) throw conflict('An agent with these attributes already exists');
}

// The name the create form shows before it sends (D12: the api is the one
// place a name is computed), resolved exactly as a write would resolve it,
// and whether an agent already has it. Declared before `/:id`.
agentsRouter.get(
  '/name-preview',
  validate({ query: agentNamePreviewQuerySchema }),
  async (req, res) => {
    const query = req.query as unknown as {
      type: string;
      profile: string;
      effort?: Effort;
      fast?: boolean;
      modelEntryId?: string;
      subscriptionFallbacks?: string;
    };
    const resolved = await resolveProfileFields(
      query.type,
      {
        profile: query.profile,
        ...(query.modelEntryId !== undefined && { modelEntryId: query.modelEntryId }),
        ...(query.subscriptionFallbacks !== undefined && {
          subscriptionFallbacks: jsonOf(query.subscriptionFallbacks, 'subscriptionFallbacks'),
        }),
      },
      query.effort,
    );
    const name = await nameOf({
      type: query.type,
      harness: resolved.fields.harness ?? 'none',
      model: resolved.fields.model ?? null,
      mode: resolved.fields.mode ?? null,
      effort: resolved.fields.effort ?? null,
      fast: query.fast,
      subscriptionFallbacks: resolved.fields.subscriptionFallbacks ?? [],
    });
    const taken = (await getAgentService().findByName(name)) !== null;
    res.json({ data: { name, taken } });
  },
);

export async function createAgent(body: CreateAgentBody) {
  const resolved = await resolveProfileFields(body.type, body.configuration, body.effort);
  await assertNoTwin(null, {
    type: body.type,
    harness: resolved.fields.harness ?? 'none',
    model: resolved.fields.model ?? null,
    mode: resolved.fields.mode ?? null,
    effort: resolved.fields.effort ?? null,
    fast: body.fast,
    subscriptionFallbacks: resolved.fields.subscriptionFallbacks ?? [],
  });
  const created = await getAgentService().create({
    ...(body as CreateAgentInput),
    ...resolved.fields,
    configuration: resolved.configuration,
  });
  return agentWire(created);
}

agentsRouter.post('/', validate({ body: createAgentBodySchema }), async (req, res) => {
  res.status(201).json({ data: await createAgent(req.body as CreateAgentBody) });
});

agentsRouter.get('/:id', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const agent = await getAgentService().findById(id);
  if (!agent) throw notFound('Agent', id);
  res.json({ data: await agentWire(agent) });
});

async function assertAgentTakes(
  agent: Pick<Agent, 'harness' | 'modelEntryId'>,
  effort: Effort | null,
): Promise<void> {
  assertEffortSupported(agent.harness, effort);
  if (agent.modelEntryId != null) {
    await assertEntryTakes(agent.harness, agent.modelEntryId, effort);
  }
}

export async function updateAgentSettings(id: string, patch: UpdateAgentBody) {
  const existing = await getAgentService().findById(id);
  if (!existing) throw notFound('Agent', id);
  // Either half may change on a PUT; the pair is checked as it will be
  // stored either way — against a freshly resolved profile when
  // `configuration` is part of this request, or against the row's OWN
  // current harness when only `type` is (flipping `model` to `human`
  // without touching the profile pick must still be refused).
  const body: UpdateAgentInput = {};
  if (patch.description !== undefined) body.description = patch.description;
  if (patch.isActive !== undefined) body.isActive = patch.isActive;
  if (patch.type !== undefined) body.type = patch.type;
  if (patch.effort !== undefined) body.effort = patch.effort;
  if (patch.fast !== undefined) body.fast = patch.fast;
  if (patch.configuration === undefined) {
    if (patch.type !== undefined) {
      assertTypeAgreesWithHarness(patch.type, existing.harness);
    }
    // Effort alone may change without re-picking a profile — it is the row's
    // own column, and the name recomputes from it on read. Checked against
    // the row's CURRENT harness, which is the one that will run it.
    if (patch.effort !== undefined) await assertAgentTakes(existing, patch.effort);
  } else {
    const resolved = await resolveProfileFields(
      patch.type ?? existing.type,
      patch.configuration,
      patch.effort,
    );
    Object.assign(body, resolved.fields, { configuration: resolved.configuration });
  }
  await assertNoTwin(id, {
    type: body.type ?? existing.type,
    harness: body.harness ?? existing.harness,
    model: body.model ?? existing.model,
    mode: body.mode ?? existing.mode,
    effort: body.effort === undefined ? existing.effort : body.effort,
    fast: body.fast ?? existing.fast,
    // Editing the chain renames the agent (Q9): the chain is part of its name.
    subscriptionFallbacks: body.subscriptionFallbacks ?? existing.subscriptionFallbacks ?? [],
  });
  const updated = await getAgentService().update(id, body);
  return agentWire(updated);
}

agentsRouter.put(
  '/:id',
  validate({ params: idParamSchema, body: updateAgentBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    res.json({ data: await updateAgentSettings(id, req.body) });
  },
);

// Deleting an agent something still points at is refused, not absorbed. An
// assignment that named it would otherwise be silently unassigned — the
// activity stops running with nothing on screen saying why — and run history
// (`activity_records`, `agent_sessions`) would lose the agent it names. Clear
// the assignments first (or reassign them), then delete.
export async function deleteAgent(id: string): Promise<{ name: string }> {
  const existing = await getAgentService().findById(id);
  if (!existing) throw notFound('Agent', id);
  const usage = await getAgentService().countUsage(id);
  const blockers = [
    usage.assignments > 0 &&
      `assigned to ${String(usage.assignments)} ${usage.assignments === 1 ? 'activity' : 'activities'}`,
    usage.activityRecords > 0 &&
      `has run ${String(usage.activityRecords)} ${usage.activityRecords === 1 ? 'activity' : 'activities'}`,
    usage.sessions > 0 &&
      `owns ${String(usage.sessions)} ${usage.sessions === 1 ? 'session' : 'sessions'}`,
  ].filter((blocker): blocker is string => blocker !== false);
  if (blockers.length > 0) {
    throw conflict(
      `Agent ${existing.name} is in use (${blockers.join(', ')}) and cannot be deleted. ` +
        'Reassign or clear what points at it first.',
    );
  }
  await getAgentService().delete(id);
  return { name: existing.name };
}

agentsRouter.delete('/:id', validate({ params: idParamSchema }), async (req, res) => {
  await deleteAgent((req.params as { id: string }).id);
  res.status(204).send();
});
