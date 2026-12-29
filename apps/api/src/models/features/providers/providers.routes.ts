// Providers and model entries, edited in the UI (_plans/llm-provider-design/
// design.md, D2, D3, D15; implementation plan 1b.2). Mounted at
// `/api/providers` and `/api/model-entries`. Nothing is deleted: a provider or
// an entry is disabled. Every write is recorded (`GET /:id/history`).
//
// D15's refusals: id, kind, wire, keyed, provider and served name are not in
// the update schemas, so sending one is a 400; an entry's family is fixed once
// an agent runs it, a level an agent on it runs at is not removed, and a
// relabel that would give two agents one name is refused, each a 409 saying
// why and what to do instead.
//
// After a write, this process's registry forgets its cached rows, so the api's
// next run or agent write sees the edit at once; the worker's sees it within
// its cache's 30 s.
//
// Presets (D8, R42): an entry on a kind with presets may carry one, served as
// `@preset/<slug>`. Saving it brings the provider's preset to the entry's
// first — the designated version is read, and a version written only when it
// differs — and only then stores the row: a failed write answers 502 with the
// provider's answer, and nothing is saved. The answer says whether a version
// was written (`presetWritten`). The slug never changes: it is the served name.
//
// Settings (plan 5b): an entry's request settings and a preset's parameters
// are checked on save against what its kind declares for its format, narrowed
// by what the provider publishes the model takes — read from its catalogue on
// every save that sets either, and stored. A catalogue that cannot be read
// keeps the stored set and says so (`catalogueUnread`). An entry's settings
// are refused while an agent on it, or a chain through it, runs where they
// would not be sent.

import {
  type CreateModelEntryBody,
  type CreateProviderBody,
  clearModelRateOverrideQuerySchema,
  createModelEntryBodySchema,
  createProviderBodySchema,
  type EntryPreset,
  idParamSchema,
  MODEL_RATE_UNIT,
  type ModelEntry,
  type ModelRateRow,
  type PresetWritten,
  type Provider,
  type ProviderAccount,
  type ProviderChange,
  type ProviderKind,
  providerIdSchema,
  providerKindSchema,
  type SetModelRateOverrideBody,
  setModelRateOverrideBodySchema,
  type UpdateModelEntryBody,
  type UpdateProviderBody,
  updateModelEntryBodySchema,
  updateProviderBodySchema,
  type Wire,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, type Request, type Response, Router } from 'express';
import { z } from 'zod';
import { getAgentService } from '../../../agent-execution/core/ports/AgentService.port.js';
import { getLogger } from '../../../logger.js';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import type { Agent } from '../../../shared/core/domain/types.js';
import {
  badRequest,
  conflict,
  HttpError,
  notFound,
} from '../../../shared/features/_shared/httpErrors.js';
import type { ModelEntryPatch, ProviderPatch } from '../../core/domain/providers/changes.js';
import { searchModels } from '../../core/domain/providers/discovery.js';
import {
  accountFieldsReason,
  familyLockReason,
  levelRemovalReason,
  relabelClashes,
  relabelRefusal,
} from '../../core/domain/providers/edit-rules.js';
import { FAILOVER_CLASSES } from '../../core/domain/providers/errors.js';
import { kindFormat, providerKind } from '../../core/domain/providers/kinds.js';
import {
  newEntryPresetReason,
  type PresetTarget,
  presetEditReason,
} from '../../core/domain/providers/presets.js';
import { providerKeyEnv, providerManagementKeyEnv } from '../../core/domain/providers/provider.js';
import {
  carriesSettings,
  chainSettings,
  keyHeaderReason,
  levelsReason,
  narrowedSettings,
  settingsReason,
  uncarriedSettingsReason,
  wireReason,
} from '../../core/domain/providers/settings.js';
import { getModelRates, type ModelRateView } from '../../core/ports/ModelRates.port.js';
import { getModelUses } from '../../core/ports/ModelUses.port.js';
import {
  getProviderAdmin,
  ModelEntryTakenError,
  type ModelEntryView,
  type ProviderChangeRow,
  ProviderTakenError,
  type ProviderView,
} from '../../core/ports/ProviderAdmin.port.js';
import {
  getProviderDiscovery,
  ProviderUnreachableError,
} from '../../core/ports/ProviderDiscovery.port.js';
import {
  getProviderPresets,
  PresetApiError,
  syncPreset,
} from '../../core/ports/ProviderPresets.port.js';
import { getProviderRegistry } from '../../core/ports/ProviderRegistry.port.js';

export const providersRouter: ExpressRouter = Router();
export const modelEntriesRouter: ExpressRouter = Router();

const providerParamsSchema = z.object({ id: providerIdSchema });
const modelsQuerySchema = z.object({ q: z.string().max(200).optional() });

// The history a dialog lists.
const HISTORY_LIMIT = 50;

function byLabel(a: ModelEntryView, b: ModelEntryView): number {
  return a.label.localeCompare(b.label);
}

function serialiseEntry(entry: ModelEntryView): ModelEntry {
  return {
    id: entry.id,
    providerId: entry.providerId,
    servedName: entry.servedName,
    label: entry.label,
    family: entry.family,
    contextWindow: entry.contextWindow,
    levels: [...entry.levels],
    wire: entry.wire,
    preset: entry.preset,
    settings: entry.settings,
    supportedSettings: entry.supportedSettings === null ? null : [...entry.supportedSettings],
    disabled: entry.disabled,
    agentCount: entry.agentCount,
  };
}

// Whether the key is set is the api's own env, asked here; its value never is.
function serialiseProvider(provider: ProviderView): Provider {
  return {
    id: provider.id,
    kind: provider.kind,
    baseUrl: provider.baseURL,
    wire: provider.wire,
    keyed: provider.keyed,
    account: provider.account,
    keySet: getProviderDiscovery().keySet(provider.id),
    keyEnv: providerKeyEnv(provider.id),
    settings: provider.settings,
    disabled: provider.disabled,
    entries: provider.entries.toSorted(byLabel).map((entry) => serialiseEntry(entry)),
  };
}

function serialiseChange(change: ProviderChangeRow): ProviderChange {
  return {
    id: change.id,
    eventType: change.eventType,
    at: change.at.toISOString(),
    userId: change.userId,
    data: change.data,
  };
}

function by(req: Request): string {
  return actorId(actorOf(req));
}

// This process reads the edit back on its next run, not when its cache ages out.
function edited(): void {
  getProviderRegistry().invalidate?.();
}

// A kind takes only the account fields its declaration names (R8): any other
// would be stored and never sent. Refused as a bad request, naming the field.
function assertAccountFits(kind: ProviderKind, account: ProviderAccount | undefined): void {
  if (account === undefined) return;
  const reason = accountFieldsReason(kind, account);
  if (reason !== null) throw badRequest(reason);
}

async function providerOr404(id: string): Promise<ProviderView> {
  const provider = await getProviderAdmin().findProvider(id);
  if (provider === null) throw notFound('Provider', id);
  return provider;
}

function providerPatchOf(body: UpdateProviderBody): ProviderPatch {
  return {
    ...(body.baseUrl !== undefined && { baseURL: body.baseUrl }),
    ...(body.account !== undefined && { account: body.account }),
    ...(body.settings !== undefined && { settings: body.settings }),
    ...(body.disabled !== undefined && { disabled: body.disabled }),
  };
}

function entryPatchOf(body: UpdateModelEntryBody): ModelEntryPatch {
  return {
    ...(body.label !== undefined && { label: body.label }),
    ...(body.family !== undefined && { family: body.family }),
    ...(body.contextWindow !== undefined && { contextWindow: body.contextWindow }),
    ...(body.levels !== undefined && { levels: body.levels }),
    ...(body.preset !== undefined && { preset: body.preset }),
    ...(body.settings !== undefined && { settings: body.settings }),
    ...(body.disabled !== undefined && { disabled: body.disabled }),
  };
}

// A preset is written to the provider's URL on this box, with the account's
// key. Refused before the provider is asked when this box lacks either, naming
// what to set.
function presetTargetOf(provider: ProviderView): PresetTarget {
  if (provider.baseURL === null) {
    throw badRequest(`Provider '${provider.id}' has no URL on this box: set its URL first.`);
  }
  if (!provider.keyed) {
    throw badRequest(
      `Provider '${provider.id}' is not keyed, and a preset is written with the account's key.`,
    );
  }
  if (!getProviderPresets(provider.kind).keySet(provider.id)) {
    throw badRequest(
      `This box holds no key to write provider '${provider.id}''s presets with: set ` +
        `${providerManagementKeyEnv(provider.id)}, or ${providerKeyEnv(provider.id)}.`,
    );
  }
  return { id: provider.id, keyed: provider.keyed, baseURL: provider.baseURL };
}

// Brings the provider's preset to the entry's (D8): the version written, null
// when the designated one already matched, or the provider's failure.
async function writePreset(
  provider: ProviderView,
  preset: EntryPreset,
): Promise<PresetWritten | PresetApiError> {
  const target = presetTargetOf(provider);
  try {
    return await syncPreset(getProviderPresets(provider.kind), target, preset);
  } catch (error) {
    if (error instanceof PresetApiError) return error;
    throw error;
  }
}

// A preset the provider did not take is a 502 naming its URL and quoting its
// answer, as "fetch models" is, so the form says where the problem is.
function presetRefused(error: PresetApiError): HttpError {
  return new HttpError(
    502,
    'PRESET_NOT_WRITTEN',
    `The preset was not written to the provider, so nothing was saved. ${error.message}`,
    undefined,
    { retriable: FAILOVER_CLASSES.has(error.errorClass), cause: error },
  );
}

async function answerSavedEntry(
  res: Response,
  status: number,
  save: () => Promise<SavedModelEntry>,
): Promise<void> {
  try {
    res.status(status).json(await save());
  } catch (error) {
    if (!(error instanceof HttpError) || error.code !== 'PRESET_NOT_WRITTEN') throw error;
    const { code, message, retriable } = error;
    res.status(error.statusCode).json({ error: { code, message, retriable } });
  }
}

// Every agent, named as the roster names them, a page at a time.
async function allAgents(): Promise<Agent[]> {
  const agents: Agent[] = [];
  let cursor: string | null = null;
  do {
    const page = await getAgentService().list({
      limit: 100,
      ...(cursor !== null && { cursor }),
    });
    agents.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return agents;
}

// What the provider publishes the model takes of its kind's settings (plan
// 5b.3): a plain entry's own list, a preset's chain's common one. `unread`
// says why the catalogue could not be asked; the caller keeps what it had.
// A wire with no format built — a decision wire (_plans/jev/jev-openrouter-and-fallback.md
// 1.2) — has no setting to narrow, and OpenRouter's plain `/models` omits its
// decision models: the catalogue is not asked, and nothing is unread.
interface CatalogueRead {
  readonly supported: string[] | null;
  readonly unread: string | null;
}

async function readCatalogue(
  provider: ProviderView,
  wire: Wire,
  servedName: string,
  preset: EntryPreset | null,
): Promise<CatalogueRead> {
  if (!providerKind(provider.kind).publishesSupported || kindFormat(provider.kind, wire) === null) {
    return { supported: null, unread: null };
  }
  if (provider.baseURL === null) {
    return { supported: null, unread: `provider '${provider.id}' has no URL on this box` };
  }
  try {
    const models = await getProviderDiscovery().models({ ...provider, baseURL: provider.baseURL });
    const listed = (name: string): string[] | null =>
      models.find((model) => model.servedName === name)?.supportedParameters ?? null;
    const published =
      preset === null
        ? listed(servedName)
        : chainSettings(preset.models.map((name) => listed(name)));
    return { supported: narrowedSettings(provider.kind, wire, published), unread: null };
  } catch (error) {
    if (!(error instanceof ProviderUnreachableError)) throw error;
    return { supported: null, unread: error.message };
  }
}

// An entry's settings and its preset's parameters, against its kind's set for
// its format narrowed by the model (plan 5b.4): a 400 naming the key.
function assertSettingsFit(
  provider: ProviderView,
  wire: Wire,
  supported: readonly string[] | null,
  key: string,
  body: Readonly<Record<string, unknown>>,
  preset: EntryPreset | null,
): void {
  const subject = { kind: provider.kind, wire, supported };
  const reason =
    settingsReason({ ...subject, what: `Model entry '${key}'` }, body) ??
    (preset === null
      ? null
      : settingsReason({ ...subject, what: `The preset of '${key}'` }, preset.parameters));
  if (reason !== null) throw badRequest(reason);
}

// A header setting never carries the key: refused by name on every format a
// request with these headers goes over (plan 6.2).
function assertKeyHeaders(
  wires: readonly Wire[],
  headers: Readonly<Record<string, string>> | undefined,
  what: string,
): void {
  const reason = keyHeaderReason(wires, headers ?? {}, what);
  if (reason !== null) throw badRequest(reason);
}

// Settings on an entry reach a run only where its harness, in its mode,
// writes the run's own configuration (plan 5b.5): refused while an agent on
// the entry, or with it in its chain, runs anywhere else.
function assertSettingsCarriedBy(agents: readonly Agent[], entry: ModelEntryView): void {
  const users = agents.filter(
    (agent) => agent.modelEntryId === entry.id || (agent.fallbackEntryIds ?? []).includes(entry.id),
  );
  const stuck = users.find((agent) => !carriesSettings(agent.harness, agent.mode));
  if (stuck !== undefined) throw conflict(uncarriedSettingsReason(stuck, entry));
}

// D15: the family is fixed once an agent runs the entry, a level an agent on
// it runs at stays, and a relabel must leave every agent a name of its own.
// The agents are read only when an edit could touch one.
// A model use's entry is never disabled under it (_plans/jev/jev-pilots-implementation.md 2.11):
// the use is moved to another model first. An agent's entry is not guarded here.
async function assertNoModelUseLoses(entry: ModelEntryView, patch: ModelEntryPatch): Promise<void> {
  if (patch.disabled !== true || entry.disabled) return;
  const uses = await getModelUses().naming(entry.id);
  if (uses.length === 0) return;
  throw conflict(
    `Model entry '${entry.providerId}/${entry.servedName}' is the model or a fallback of ${uses.join(', ')}: choose another for it on the Model uses page before disabling this entry.`,
  );
}

async function assertEntryEditAllowed(
  entry: ModelEntryView,
  patch: ModelEntryPatch,
): Promise<void> {
  await assertNoModelUseLoses(entry, patch);
  if (patch.family !== undefined) {
    const reason = familyLockReason(entry, patch.family);
    if (reason !== null) throw conflict(reason);
  }
  const label = patch.label !== undefined && patch.label !== entry.label ? patch.label : null;
  if (entry.agentCount === 0 || (label === null && patch.levels === undefined)) return;
  const agents = await allAgents();
  if (patch.levels !== undefined) {
    const reason = levelRemovalReason(agents, entry, patch.levels);
    if (reason !== null) throw conflict(reason);
  }
  if (label !== null) {
    const clashes = relabelClashes(agents, entry, label);
    if (clashes.length > 0) throw conflict(relabelRefusal(label, clashes));
  }
}

// What each provider kind is (`core/domain/providers/kinds.ts`): its name,
// default wire, the account settings it takes, the request settings per
// format (plan 5b.4) and its decision wires. Declared before `/:id`.
export function providerKinds() {
  return providerKindSchema.options.map((kind) => {
    const declared = providerKind(kind);
    return {
      kind,
      displayName: declared.displayName,
      defaultWire: declared.defaultWire,
      presets: declared.presets,
      accountFields: declared.accountFields,
      formats: Object.entries(declared.formats).map(([wire, format]) => ({
        wire: wire as Wire,
        settings: [...format.settings],
      })),
      decisionWires: [...declared.decisionWires],
    };
  });
}

providersRouter.get('/kinds', (_req, res) => {
  res.json({ data: providerKinds() });
});

// Model rates (CR-14): what a subscription request on each model is priced at, as an
// API-equivalent estimate — the operator's override for the exact id, else the reviewed
// snapshot's row, else none — whether or not a provider row names the model. The id travels in
// the body or the query, never the path: it may hold slashes. A save is a complete upsert and a
// clear an idempotent delete, each under the verified actor; a body that does not parse is a 400
// before anything is written, and a store that fails is a 500. Declared before `/:id`.
function serialiseRate(row: ModelRateView): ModelRateRow {
  return {
    model: row.model,
    unit: MODEL_RATE_UNIT,
    effective: row.effective,
    origin: row.origin,
    snapshot:
      row.snapshot === null
        ? null
        : {
            prompt: row.snapshot.prompt,
            completion: row.snapshot.completion,
            cacheRead: row.snapshot.cacheRead,
            source: row.snapshot.source,
            sourceModel: row.snapshot.sourceModel,
            asOf: row.snapshot.asOf,
          },
    override:
      row.override === null
        ? null
        : {
            prompt: row.override.prompt,
            completion: row.override.completion,
            cacheRead: row.override.cacheRead,
            updatedBy: row.override.updatedBy,
            updatedAt: row.override.updatedAt.toISOString(),
          },
    needed: row.needed,
  };
}

export async function listModelRates() {
  const list = await getModelRates().list();
  return {
    data: list.rows.map((row) => serialiseRate(row)),
    unit: MODEL_RATE_UNIT,
    snapshotValid: list.snapshotValid,
  };
}

export async function setModelRate(
  body: SetModelRateOverrideBody,
  changedBy: string,
): Promise<ModelRateRow> {
  const started = Date.now();
  const change = await getModelRates().set(
    body.model,
    { prompt: body.prompt, completion: body.completion, cacheRead: body.cacheRead },
    changedBy,
  );
  getLogger().info(
    { existed: change.existed, durationMs: Date.now() - started },
    'models.rate_override.set',
  );
  return serialiseRate(change.row);
}

export async function clearModelRate(model: string): Promise<ModelRateRow> {
  const started = Date.now();
  const change = await getModelRates().clear(model);
  getLogger().info(
    { existed: change.existed, durationMs: Date.now() - started },
    'models.rate_override.cleared',
  );
  return serialiseRate(change.row);
}

providersRouter.get('/model-rates', async (_req, res) => {
  res.json(await listModelRates());
});

providersRouter.put(
  '/model-rates',
  validate({ body: setModelRateOverrideBodySchema }),
  async (req, res) => {
    res.json({ data: await setModelRate(req.body as SetModelRateOverrideBody, by(req)) });
  },
);

providersRouter.delete(
  '/model-rates',
  validate({ query: clearModelRateOverrideQuerySchema }),
  async (req, res) => {
    const { model } = req.query as { model: string };
    res.json({ data: await clearModelRate(model) });
  },
);

providersRouter.get('/', async (_req, res) => {
  const providers = await getProviderAdmin().list();
  res.json({
    data: providers
      .toSorted((a, b) => a.id.localeCompare(b.id))
      .map((provider) => serialiseProvider(provider)),
  });
});

export async function addProvider(body: CreateProviderBody, changedBy: string): Promise<Provider> {
  assertAccountFits(body.kind, body.account);
  // A built format, or its kind's decision wire as its default (jev-openrouter-and-fallback 1.2).
  const unspoken = wireReason(body.kind, body.wire, `Provider '${body.id}'`, 'provider');
  if (unspoken !== null) throw badRequest(unspoken);
  assertKeyHeaders([body.wire], body.settings?.headers, `Provider '${body.id}'`);
  try {
    const created = await getProviderAdmin().createProvider(
      {
        id: body.id,
        kind: body.kind,
        baseURL: body.baseUrl,
        wire: body.wire,
        keyed: body.keyed,
        account: body.account ?? {},
        settings: body.settings ?? {},
      },
      changedBy,
    );
    edited();
    return serialiseProvider(created);
  } catch (error) {
    if (error instanceof ProviderTakenError) throw conflict(error.message, error);
    throw error;
  }
}

providersRouter.post('/', validate({ body: createProviderBodySchema }), async (req, res) => {
  res.status(201).json({ data: await addProvider(req.body as CreateProviderBody, by(req)) });
});

export async function changeProvider(
  id: string,
  body: UpdateProviderBody,
  changedBy: string,
): Promise<Provider> {
  const provider = await providerOr404(id);
  assertAccountFits(provider.kind, body.account);
  // Its headers go with every request to it: on its own wire and each
  // entry's.
  assertKeyHeaders(
    [provider.wire, ...provider.entries.flatMap((entry) => entry.wire ?? [])],
    body.settings?.headers,
    `Provider '${id}'`,
  );
  const updated = await getProviderAdmin().updateProvider(id, providerPatchOf(body), changedBy);
  edited();
  return serialiseProvider(updated);
}

providersRouter.patch(
  '/:id',
  validate({ params: providerParamsSchema, body: updateProviderBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    res.json({ data: await changeProvider(id, req.body as UpdateProviderBody, by(req)) });
  },
);

// "Fetch models" (D3): what the provider says it serves, searched, at most 50.
// A provider that cannot be asked is a 502 naming its URL, so the form says
// where the problem is rather than "Internal server error".
providersRouter.get(
  '/:id/models',
  validate({ params: providerParamsSchema, query: modelsQuerySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { q } = req.query as { q?: string };
    const provider = await providerOr404(id);
    if (provider.baseURL === null) {
      throw badRequest(`Provider '${id}' has no URL on this box: set its URL first.`);
    }
    try {
      const models = await getProviderDiscovery().models({
        ...provider,
        baseURL: provider.baseURL,
      });
      res.json({ data: searchModels(models, q) });
    } catch (error) {
      if (!(error instanceof ProviderUnreachableError)) throw error;
      res.status(502).json({
        error: { code: 'PROVIDER_UNREACHABLE', message: error.message, retriable: true },
      });
    }
  },
);

export interface SavedModelEntry {
  readonly data: ModelEntry;
  readonly presetWritten: PresetWritten | null;
  readonly catalogueUnread: string | null;
}

export async function addModelEntry(
  id: string,
  body: CreateModelEntryBody,
  changedBy: string,
): Promise<SavedModelEntry> {
  const provider = await providerOr404(id);
  const preset = body.preset ?? null;
  const reason = newEntryPresetReason(provider.kind, body.servedName, preset);
  if (reason !== null) throw badRequest(reason);
  // Refused before a preset is written for an entry that would not be saved.
  if (provider.entries.some((entry) => entry.servedName === body.servedName)) {
    throw conflict(new ModelEntryTakenError(id, body.servedName).message);
  }
  const wire = body.wire ?? provider.wire;
  const settings = body.settings ?? {};
  const entryName = `Model entry '${id}/${body.servedName}'`;
  const levels = body.levels ?? [];
  // A built format, or a decision wire without a preset or levels (jev-openrouter-and-fallback
  // 1.2).
  const unfit =
    wireReason(provider.kind, wire, entryName, { preset, levels }) ??
    levelsReason(provider.kind, wire, levels, entryName);
  if (unfit !== null) throw badRequest(unfit);
  assertKeyHeaders(
    [wire],
    { ...provider.settings.headers, ...settings.headers },
    `Model entry '${id}/${body.servedName}'`,
  );
  const catalogue = await readCatalogue(provider, wire, body.servedName, preset);
  assertSettingsFit(
    provider,
    wire,
    catalogue.supported,
    `${id}/${body.servedName}`,
    settings.body ?? {},
    preset,
  );
  const presetWritten = preset === null ? null : await writePreset(provider, preset);
  if (presetWritten instanceof PresetApiError) throw presetRefused(presetWritten);
  try {
    const created = await getProviderAdmin().createEntry(
      {
        providerId: id,
        servedName: body.servedName,
        label: body.label,
        family: body.family ?? null,
        contextWindow: body.contextWindow ?? null,
        levels,
        wire: body.wire ?? null,
        preset,
        settings,
        supportedSettings: catalogue.supported,
      },
      changedBy,
    );
    edited();
    return {
      data: serialiseEntry(created),
      presetWritten,
      catalogueUnread: catalogue.unread,
    };
  } catch (error) {
    if (error instanceof ModelEntryTakenError) throw conflict(error.message, error);
    throw error;
  }
}

providersRouter.post(
  '/:id/entries',
  validate({ params: providerParamsSchema, body: createModelEntryBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    await answerSavedEntry(res, 201, () =>
      addModelEntry(id, req.body as CreateModelEntryBody, by(req)),
    );
  },
);

providersRouter.get(
  '/:id/history',
  validate({ params: providerParamsSchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    await providerOr404(id);
    const changes = await getProviderAdmin().history(id, HISTORY_LIMIT);
    res.json({ data: changes.map((change) => serialiseChange(change)) });
  },
);

// An entry's settings or preset moving (plan 5b): its headers, settings and
// preset parameters checked against its kind, format and model, the model's
// list read again from the catalogue and set on the patch. Answers why the
// catalogue could not be read — the stored list then stands — or null.
async function checkSettingsMove(
  entry: ModelEntryView,
  provider: ProviderView,
  patch: ModelEntryPatch,
): Promise<string | null> {
  const wire = entry.wire ?? provider.wire;
  const preset = patch.preset ?? entry.preset;
  const settings = patch.settings ?? entry.settings;
  const key = `${entry.providerId}/${entry.servedName}`;
  assertKeyHeaders(
    [wire],
    { ...provider.settings.headers, ...settings.headers },
    `Model entry '${key}'`,
  );
  const catalogue = await readCatalogue(provider, wire, entry.servedName, preset);
  if (catalogue.unread === null) patch.supportedSettings = catalogue.supported;
  const supported = catalogue.unread === null ? catalogue.supported : entry.supportedSettings;
  assertSettingsFit(provider, wire, supported, key, settings.body ?? {}, preset);
  // A chain through the entry counts too, so the agents are read even when
  // none runs it first.
  if (Object.keys(settings.body ?? {}).length > 0) {
    assertSettingsCarriedBy(await allAgents(), { ...entry, settings });
  }
  return catalogue.unread;
}

// An entry's preset or levels moving, against its kind: a decision entry gains
// neither, judged on the entry as it would be saved (jev-openrouter-and-fallback
// 1.2); a preset keeps its slug; a format says every level. A 400 naming why.
function assertPresetAndLevelsFit(
  entry: ModelEntryView,
  provider: ProviderView,
  patch: ModelEntryPatch,
): void {
  if (patch.preset === undefined && patch.levels === undefined) return;
  const wire = entry.wire ?? provider.wire;
  const what = `Model entry '${entry.providerId}/${entry.servedName}'`;
  const reason =
    wireReason(provider.kind, wire, what, {
      preset: patch.preset ?? entry.preset,
      levels: patch.levels ?? entry.levels,
    }) ??
    (patch.preset === undefined
      ? null
      : presetEditReason(provider.kind, entry.servedName, patch.preset)) ??
    (patch.levels === undefined ? null : levelsReason(provider.kind, wire, patch.levels, what));
  if (reason !== null) throw badRequest(reason);
}

export async function changeModelEntry(
  id: string,
  body: UpdateModelEntryBody,
  changedBy: string,
): Promise<SavedModelEntry> {
  const entry = await getProviderAdmin().findEntry(id);
  if (entry === null) throw notFound('Model entry', id);
  const patch = entryPatchOf(body);
  const settingsMove = patch.preset !== undefined || patch.settings !== undefined;
  const provider =
    settingsMove || patch.levels !== undefined ? await providerOr404(entry.providerId) : null;
  if (provider !== null) assertPresetAndLevelsFit(entry, provider, patch);
  await assertEntryEditAllowed(entry, patch);
  const catalogueUnread =
    provider !== null && settingsMove ? await checkSettingsMove(entry, provider, patch) : null;
  const presetWritten =
    provider === null || patch.preset === undefined
      ? null
      : await writePreset(provider, patch.preset);
  if (presetWritten instanceof PresetApiError) throw presetRefused(presetWritten);
  const updated = await getProviderAdmin().updateEntry(id, patch, changedBy);
  edited();
  return { data: serialiseEntry(updated), presetWritten, catalogueUnread };
}

modelEntriesRouter.patch(
  '/:id',
  validate({ params: idParamSchema, body: updateModelEntryBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    await answerSavedEntry(res, 200, () =>
      changeModelEntry(id, req.body as UpdateModelEntryBody, by(req)),
    );
  },
);
