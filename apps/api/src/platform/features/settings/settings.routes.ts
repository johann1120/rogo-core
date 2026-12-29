// The settings registry's routes (_plans/settings-registry/settings-registry.md, 4.1). Mounted at
// `/api/settings`, guarded as the Providers and Model uses routes are: a person only — no route
// here declares `allowsSystems()`, so every System is refused (1.8, decision 11).
//
//   GET    /api/settings?level=&id=          every declared setting at a scope (no level: global):
//                                            its descriptor, the override stored at exactly that
//                                            scope, the value in force there and where it came from.
//   GET    /api/settings/unresolved          every stored override no setting resolves (2.7):
//                                            undeclared, shadowed, its scope gone, or refused.
//   PUT    /api/settings/:key                `{ scope, value }`: saves the override under the person
//                                            and answers the setting's fresh view at that scope.
//   DELETE /api/settings/:key?level=&id=     removes that scope's override and answers the fresh
//                                            view: the inherited value revealed.
//   GET    /api/settings/:key/history?limit= its sets and resets, newest first (50; 200 at most).
//
// Refusals (`SettingRefusal`): an unknown or former key is 404 `NOT_FOUND`; an env-only setting, a
// scope the declaration does not allow, a customer or repository that does not exist, a value
// the declaration refuses and a setting only its own feature writes whose writer this process does
// not run (`not_writable_here`) are 422 `VALIDATION_FAILED`, naming the field, with the refusal's
// code in `details.refusal`. A setting its feature writes (`ownWriter`, 6.1) is saved through that
// feature's service, with whatever it keeps beside the override. A malformed body, scope or limit is 400 `VALIDATION_FAILED` (`validate`).
//
// The declarations are code; a row is only the override.

import {
  type PutSettingBody,
  putSettingBodySchema,
  type SettingChangeWire,
  type SettingHistoryQuery,
  type SettingScopeWire,
  type SettingUnresolvedWire,
  type SettingViewWire,
  settingHistoryQuerySchema,
  settingParamsSchema,
  settingScopeQuerySchema,
  type TunableSettingValue,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, type Request, Router } from 'express';

import { actorId } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { describeSetting } from '../../core/domain/settings/descriptor.js';
import type {
  SettingChange,
  SettingScope,
  SettingSource,
} from '../../core/domain/settings/setting.js';
import { getSettings, type SettingView } from '../../core/ports/Settings.port.js';
import { SettingRefusal } from '../../core/settings/errors.js';
import { actorOf } from '../middleware/actor.js';
import { validate } from '../middleware/validate.js';

export const settingsRouter: ExpressRouter = Router();

// The wire scope and the domain's are the same shape; the domain's is readonly.
function scopeOf(wire: SettingScopeWire): SettingScope {
  return wire.level === 'global'
    ? { level: 'global', id: null }
    : { level: wire.level, id: wire.id };
}

function wireScope(scope: SettingScope): SettingScopeWire {
  return scope.level === 'global'
    ? { level: 'global', id: null }
    : { level: scope.level, id: scope.id };
}

function wireSource(source: SettingSource): SettingViewWire['source'] {
  if (source.from === 'override') return { from: 'override', scope: wireScope(source.scope) };
  return source.from === 'env' ? { from: 'env', variable: source.variable } : { from: 'default' };
}

// A list is copied: a declared default is frozen and readonly.
function wireValue(value: unknown): TunableSettingValue {
  return Array.isArray(value) ? [...(value as string[])] : (value as TunableSettingValue);
}

function serialiseView(view: SettingView): SettingViewWire {
  return {
    setting: describeSetting(view.setting),
    local:
      view.local === null
        ? null
        : {
            value: view.local.value,
            changedBy: view.local.changedBy,
            changedAt: view.local.changedAt.toISOString(),
          },
    effective: wireValue(view.effective),
    source: wireSource(view.source),
  };
}

function serialiseChange(change: SettingChange): SettingChangeWire {
  return {
    key: change.key,
    scope: wireScope(change.scope),
    before: change.before,
    after: change.after,
    changedBy: change.changedBy,
    changedAt: change.changedAt.toISOString(),
  };
}

function httpErrorOf(error: unknown): unknown {
  if (!(error instanceof SettingRefusal)) return error;
  if (error.code === 'unknown_key')
    return new HttpError(404, 'NOT_FOUND', error.message, undefined, { cause: error });
  return new HttpError(
    422,
    'VALIDATION_FAILED',
    error.message,
    {
      refusal: error.code,
      ...(error.details === undefined ? {} : { context: error.details }),
      problems: [{ field: error.field, message: error.message }],
    },
    { cause: error },
  );
}

async function orHttp<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw httpErrorOf(error);
  }
}

// The scope `validate` parsed from `?level=&id=` (settingScopeQuerySchema's transform).
function queryScope(req: Request): SettingScope {
  return scopeOf(req.query as unknown as SettingScopeWire);
}

// One setting's fresh view at a scope, after a set or reset.
async function viewAt(key: string, at: SettingScope): Promise<SettingViewWire> {
  const views = await getSettings().describe(at);
  const view = views.find((candidate) => candidate.setting.key === key);
  // The set or reset just accepted the key, so the list carries it.
  if (view === undefined)
    throw new HttpError(404, 'NOT_FOUND', `No setting is declared as '${key}'.`);
  return serialiseView(view);
}

settingsRouter.get('/', validate({ query: settingScopeQuerySchema }), async (req, res) => {
  const views = await orHttp(() => getSettings().describe(queryScope(req)));
  res.json({ data: views.map((view) => serialiseView(view)) });
});

export async function unresolvedSettings(): Promise<SettingUnresolvedWire[]> {
  const unresolved = await getSettings().unresolved();
  return unresolved.map(
    ({ override, reason }): SettingUnresolvedWire => ({
      key: override.key,
      scope: wireScope(override.scope),
      value: override.value,
      changedBy: override.changedBy,
      changedAt: override.changedAt.toISOString(),
      reason,
    }),
  );
}

// Before `/:key`, which would otherwise take it.
settingsRouter.get('/unresolved', async (_req, res) => {
  res.json({ data: await unresolvedSettings() });
});

export function setSetting(
  key: string,
  { scope, value }: PutSettingBody,
  by: string,
): Promise<SettingViewWire> {
  const at = scopeOf(scope);
  return orHttp(async () => {
    await getSettings().set(key, at, value, by);
    return viewAt(key, at);
  });
}

export function clearSetting(
  key: string,
  scope: SettingScopeWire,
  by: string,
): Promise<SettingViewWire> {
  const at = scopeOf(scope);
  return orHttp(async () => {
    await getSettings().reset(key, at, by);
    return viewAt(key, at);
  });
}

export async function settingHistory(key: string, limit: number): Promise<SettingChangeWire[]> {
  const changes = await getSettings().history(key, limit);
  return changes.map((change) => serialiseChange(change));
}

settingsRouter.put(
  '/:key',
  validate({ params: settingParamsSchema, body: putSettingBodySchema }),
  async (req, res) => {
    const { key } = req.params as { key: string };
    res.json({ data: await setSetting(key, req.body as PutSettingBody, actorId(actorOf(req))) });
  },
);

settingsRouter.delete(
  '/:key',
  validate({ params: settingParamsSchema, query: settingScopeQuerySchema }),
  async (req, res) => {
    const { key } = req.params as { key: string };
    const scope = req.query as unknown as SettingScopeWire;
    res.json({ data: await clearSetting(key, scope, actorId(actorOf(req))) });
  },
);

settingsRouter.get(
  '/:key/history',
  validate({ params: settingParamsSchema, query: settingHistoryQuerySchema }),
  async (req, res) => {
    const { key } = req.params as { key: string };
    const { limit } = req.query as unknown as SettingHistoryQuery;
    res.json({ data: await settingHistory(key, limit) });
  },
);
