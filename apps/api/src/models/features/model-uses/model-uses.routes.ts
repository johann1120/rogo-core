// Model uses, chosen in the UI (_plans/jev/jev-pilots-implementation.md 2.11). Mounted at
// `/api/model-uses`, guarded as the Providers routes are: a person only — no route here declares
// `allowsSystems()`, so every System is refused.
//
//   GET  /api/model-uses         every use in the catalog: its consumer, words, accepted wires,
//                                the entry and fallbacks as stored with each one's route state
//                                on this box, what it may be set to, and — for a decide purpose —
//                                its mode, whether ROGO_DECIDE_ACT lists it and the models it has
//                                a threshold for.
//   PUT  /api/model-uses/:useId  its entry and fallbacks. 422, naming the field, for an unknown
//                                use, an entry that does not exist or is disabled, a wire the use
//                                does not accept, a fallback with no entry, equal to the entry or
//                                repeated, more than two fallbacks.
//
// The catalog and the decide purposes are code; a row is only the choice.

import {
  type ModelUse,
  type ModelUseEntry,
  modelUseParamsSchema,
  type PutModelUseBody,
  putModelUseBodySchema,
  type Wire,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { actListed } from '../../../change-requests/core/decide/decide.js';
import {
  decidePurpose,
  isDecidePurposeName,
} from '../../../change-requests/core/decide/purposes.js';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { getAskPolicy } from '../../core/ask/ask.js';
import {
  type ModelEntryRecord,
  modelRefOf,
  type ProviderRecord,
} from '../../core/domain/providers/provider.js';
import { providerStanding } from '../../core/domain/providers/readiness.js';
import {
  MODEL_USE_CONSUMERS,
  MODEL_USES,
  type ModelUseDeclaration,
  modelUse,
} from '../../core/model-uses/catalog.js';
import { getModelUses } from '../../core/ports/ModelUses.port.js';
import { getProviderDiscovery } from '../../core/ports/ProviderDiscovery.port.js';
import { getProviderRegistry } from '../../core/ports/ProviderRegistry.port.js';

export const modelUsesRouter: ExpressRouter = Router();

// The most fallbacks a use takes (the migration caps the column too).
const MAX_FALLBACKS = 2;

interface Rows {
  readonly providers: ReadonlyMap<string, ProviderRecord>;
  readonly entries: ReadonlyMap<string, ModelEntryRecord>;
}

async function rows(): Promise<Rows> {
  const listed = await getProviderRegistry().list();
  return {
    providers: new Map(listed.providers.map((p) => [p.id, p])),
    entries: new Map(listed.entries.map((e) => [e.id, e])),
  };
}

function wireOf(entry: ModelEntryRecord, provider: ProviderRecord): Wire {
  return entry.wire ?? provider.wire;
}

function entryView(entry: ModelEntryRecord, provider: ProviderRecord): ModelUseEntry {
  const standing = providerStanding(provider, getProviderDiscovery().keySet(provider.id));
  let state: ModelUseEntry['state'] = 'ready';
  if (entry.disabled) state = 'disabled';
  else if (!standing.ready) state = standing.why;
  return {
    id: entry.id,
    model: modelRefOf(entry),
    label: entry.label,
    providerId: provider.id,
    wire: wireOf(entry, provider),
    state,
  };
}

function viewOf(all: Rows, id: string): ModelUseEntry | null {
  const entry = all.entries.get(id);
  const provider = entry === undefined ? undefined : all.providers.get(entry.providerId);
  return entry === undefined || provider === undefined ? null : entryView(entry, provider);
}

function decideOf(use: ModelUseDeclaration): ModelUse['decide'] {
  // A decide use is a purpose's (`decide.<purpose>`); an Ask use (`ask.<name>`) has none.
  const name = use.id.replace(/^decide\./, '');
  if (!isDecidePurposeName(name)) return null;
  const purpose = decidePurpose(name);
  return {
    mode: purpose.mode,
    actListed: actListed(name),
    thresholdModels: Object.keys(purpose.actThreshold).toSorted((a, b) => a.localeCompare(b)),
  };
}

async function serialise(use: ModelUseDeclaration, all: Rows): Promise<ModelUse> {
  const stored = await getModelUses().read(use.id);
  const askPolicy =
    use.consumer === 'ask'
      ? await getAskPolicy().configurationView(use.id.slice('ask.'.length))
      : undefined;
  const candidates = [...all.entries.values()].flatMap((entry) => {
    const provider = all.providers.get(entry.providerId);
    if (provider === undefined || provider.disabled || entry.disabled) return [];
    if (!accepts(use, wireOf(entry, provider))) return [];
    return [entryView(entry, provider)];
  });
  return {
    id: use.id,
    consumer: use.consumer,
    consumerLabel: MODEL_USE_CONSUMERS.get(use.consumer)?.label ?? use.consumer,
    label: use.label,
    description: use.description,
    accepts: [...use.accepts],
    ...(askPolicy === undefined ? {} : { askPolicy }),
    entry: stored?.entryId == null ? null : viewOf(all, stored.entryId),
    fallbacks: (stored?.fallbackEntryIds ?? []).flatMap((id) => viewOf(all, id) ?? []),
    candidates: candidates.toSorted((a, b) => a.model.localeCompare(b.model)),
    decide: decideOf(use),
    ...(stored?.inactiveReason === undefined ? {} : { inactiveReason: stored.inactiveReason }),
    updatedBy: stored?.updatedBy ?? null,
    updatedAt: stored?.updatedAt.toISOString() ?? null,
  };
}

function unprocessable(field: string, message: string): HttpError {
  return new HttpError(422, 'VALIDATION_FAILED', message, { problems: [{ field, message }] });
}

function accepts(use: ModelUseDeclaration, wire: Wire): boolean {
  return use.consumer === 'ask'
    ? getAskPolicy().acceptsWire(use.id.slice('ask.'.length), wire)
    : use.accepts.includes(wire);
}

// Why `id` cannot be this use's model (or a fallback), or null.
function entryProblem(use: ModelUseDeclaration, all: Rows, id: string): string | null {
  const entry = all.entries.get(id);
  const provider = entry === undefined ? undefined : all.providers.get(entry.providerId);
  if (entry === undefined || provider === undefined) return `No model entry has id '${id}'.`;
  if (entry.disabled || provider.disabled) {
    return `Model entry '${modelRefOf(entry)}' is disabled: enable it on the Providers page first.`;
  }
  const wire = wireOf(entry, provider);
  if (!accepts(use, wire)) {
    return `Model entry '${modelRefOf(entry)}' speaks '${wire}'; ${use.label} takes ${use.accepts.join(', ')} only.`;
  }
  return null;
}

function assertProviderChoiceAllowed(use: ModelUseDeclaration, body: PutModelUseBody): void {
  const problem =
    use.consumer === 'ask'
      ? getAskPolicy().providerChoiceProblem(
          use.id.slice('ask.'.length),
          body.entryId !== null || body.fallbackEntryIds.length > 0,
        )
      : null;
  if (problem !== null)
    throw unprocessable(body.entryId === null ? 'fallbackEntryIds' : 'entryId', problem);
}

function assertChoice(use: ModelUseDeclaration, all: Rows, body: PutModelUseBody): void {
  if (body.entryId !== null) {
    const problem = entryProblem(use, all, body.entryId);
    if (problem !== null) throw unprocessable('entryId', problem);
  }
  const fallbacks = body.fallbackEntryIds;
  if (fallbacks.length > 0 && body.entryId === null) {
    throw unprocessable('fallbackEntryIds', 'A fallback needs a model to fall back from.');
  }
  if (fallbacks.length > MAX_FALLBACKS) {
    throw unprocessable(
      'fallbackEntryIds',
      `At most ${String(MAX_FALLBACKS)} fallbacks; ${String(fallbacks.length)} were sent.`,
    );
  }
  for (const [i, id] of fallbacks.entries()) {
    const field = `fallbackEntryIds.${String(i)}`;
    if (id === body.entryId) throw unprocessable(field, 'A fallback cannot be the model itself.');
    if (fallbacks.indexOf(id) !== i) throw unprocessable(field, 'This fallback is listed twice.');
    const problem = entryProblem(use, all, id);
    if (problem !== null) throw unprocessable(field, problem);
  }
}

export async function listModelUses(): Promise<ModelUse[]> {
  const all = await rows();
  return Promise.all(MODEL_USES.map((use) => serialise(use, all)));
}

modelUsesRouter.get('/', async (_req, res) => {
  res.json({ data: await listModelUses() });
});

export async function setModelUse(
  useId: string,
  body: PutModelUseBody,
  by: string,
): Promise<ModelUse> {
  const use = modelUse(useId);
  if (use === null) throw unprocessable('useId', `No model use is '${useId}'.`);
  const all = await rows();
  assertProviderChoiceAllowed(use, body);
  assertChoice(use, all, body);
  await getModelUses().set(
    useId,
    { entryId: body.entryId, fallbackEntryIds: body.fallbackEntryIds },
    by,
  );
  return serialise(use, all);
}

modelUsesRouter.put(
  '/:useId',
  validate({ params: modelUseParamsSchema, body: putModelUseBodySchema }),
  async (req, res) => {
    const { useId } = req.params as { useId: string };
    const data = await setModelUse(useId, req.body as PutModelUseBody, actorId(actorOf(req)));
    res.json({ data });
  },
);
