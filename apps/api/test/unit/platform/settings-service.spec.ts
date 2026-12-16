// The settings reader (_plans/settings-registry/settings-registry.md, 2.2, 2.4, 2.5, 2.7; 1.2,
// 1.3, 1.9): a declared setting resolves default → env → the most specific override along the
// scope chain (a repository reaching its customer); a save is refused for an unknown or former key,
// an env-only setting, a level the declaration does not allow, a scope that does not exist and a
// value the declaration refuses; a renamed key's overrides keep resolving; an override that
// resolves for nothing is reported; two processes see each other's writes after their cache's TTL.

import type { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { MAX_DOES_ENTRIES } from '../../../src/platform/core/domain/settings/planning.js';
import {
  defineSetting,
  GLOBAL_SCOPE,
  type SettingScope,
  type TunableSetting,
} from '../../../src/platform/core/domain/settings/setting.js';
import { SettingRefusal } from '../../../src/platform/core/settings/errors.js';
import { SettingsService } from '../../../src/platform/core/settings/SettingsService.js';
import { PrismaSettingOverrides } from '../../../src/platform/infrastructure/data/prisma/PrismaSettingOverrides.js';
import { FakeSettingOverrides } from '../../../src/shared/core/ports/__fakes__/FakeSettingOverrides.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { transactionalEventLog } from '../../_helpers/transactional-event-log.js';

const CUSTOMER_ID = '11111111-1111-4111-8111-111111111111';
const REPOSITORY_ID = '22222222-2222-4222-8222-222222222222';
const CUSTOMER: SettingScope = { level: 'customer', id: CUSTOMER_ID };
const REPOSITORY: SettingScope = { level: 'repository', id: REPOSITORY_ID };
const OTHER_REPOSITORY: SettingScope = {
  level: 'repository',
  id: '33333333-3333-4333-8333-333333333333',
};

const COUNT = defineSetting({
  key: 'test-area.count',
  owner: 'test-area',
  kind: 'integer',
  description: 'A capped count.',
  default: 4,
  min: 0,
  max: 8,
  env: 'TEST_COUNT',
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

const FLAG = defineSetting({
  key: 'test-area.flag',
  owner: 'test-area',
  kind: 'boolean',
  description: 'A switch that is on by default.',
  default: true,
  scopes: ['global', 'customer', 'repository'],
  effect: 'live',
});

const GLOBAL_ONLY = defineSetting({
  key: 'test-area.globalOnly',
  owner: 'test-area',
  kind: 'integer',
  description: 'Overridable at global scope alone.',
  default: 10,
  scopes: ['global'],
  effect: 'restart',
});

const LOG_LEVEL = defineSetting({
  key: 'test-area.logLevel',
  owner: 'test-area',
  kind: 'enum',
  options: ['debug', 'info', 'warn'],
  description: 'Read from env alone.',
  default: 'info',
  env: 'TEST_LOG_LEVEL',
  envOnly: true,
  scopes: [],
  effect: 'restart',
});

// Declared as `old-area.limit` before a rename (1.9).
const RENAMED = defineSetting({
  key: 'new-area.limit',
  owner: 'new-area',
  kind: 'integer',
  description: 'A renamed limit.',
  default: 3,
  min: 1,
  max: 9,
  formerly: ['old-area.limit'],
  scopes: ['global', 'customer', 'repository'],
  effect: 'change_request',
});

const LIST: readonly TunableSetting[] = [COUNT, FLAG, GLOBAL_ONLY, LOG_LEVEL, RENAMED];

function fake(): FakeSettings {
  return new FakeSettings({
    settings: LIST,
    repositories: { [REPOSITORY_ID]: CUSTOMER_ID },
  });
}

async function refusal(run: Promise<unknown>): Promise<SettingRefusal> {
  const error = await run.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(SettingRefusal);
  return error as SettingRefusal;
}

describe('SettingsService — resolution', () => {
  it('resolves the default, then global, customer and repository overrides', async () => {
    const settings = fake();
    expect(await settings.get(COUNT)).toBe(4);
    expect(await settings.get(COUNT, REPOSITORY)).toBe(4);

    await settings.set(COUNT.key, GLOBAL_SCOPE, 5, 'person-1');
    expect(await settings.get(COUNT)).toBe(5);
    expect(await settings.get(COUNT, CUSTOMER)).toBe(5);

    await settings.set(COUNT.key, CUSTOMER, 6, 'person-1');
    expect(await settings.get(COUNT)).toBe(5);
    expect(await settings.get(COUNT, CUSTOMER)).toBe(6);
    // The repository reaches its customer through the chain; another repository does not.
    expect(await settings.get(COUNT, REPOSITORY)).toBe(6);
    expect(await settings.get(COUNT, OTHER_REPOSITORY)).toBe(5);

    await settings.set(COUNT.key, REPOSITORY, 7, 'person-1');
    expect(await settings.get(COUNT, REPOSITORY)).toBe(7);
    expect(await settings.get(COUNT, CUSTOMER)).toBe(6);
  });

  it('puts the env variable under every override', async () => {
    const settings = fake();
    settings.setEnv('TEST_COUNT', '6');
    expect(await settings.get(COUNT)).toBe(6);
    await settings.set(COUNT.key, GLOBAL_SCOPE, 2, 'person-1');
    expect(await settings.get(COUNT)).toBe(2);
    settings.setEnv('TEST_COUNT', undefined);
    await settings.reset(COUNT.key, GLOBAL_SCOPE, 'person-1');
    expect(await settings.get(COUNT)).toBe(4);
    // An env value its setting refuses leaves the default standing.
    settings.setEnv('TEST_COUNT', '99');
    expect(await settings.get(COUNT)).toBe(4);
  });

  it('keeps false and 0 as values, never as unset', async () => {
    const settings = fake();
    expect(await settings.set(FLAG.key, CUSTOMER, false, 'person-1')).not.toBeNull();
    expect(await settings.get(FLAG, CUSTOMER)).toBe(false);
    expect(await settings.get(FLAG)).toBe(true);
    expect(await settings.set(COUNT.key, GLOBAL_SCOPE, 0, 'person-1')).not.toBeNull();
    expect(await settings.get(COUNT)).toBe(0);
    expect(await settings.get(COUNT, REPOSITORY)).toBe(0);
  });

  it('reads an env-only setting from env, never from a planted override', async () => {
    const settings = fake();
    await settings.override(LOG_LEVEL, 'debug');
    expect(await settings.get(LOG_LEVEL)).toBe('info');
    settings.setEnv('TEST_LOG_LEVEL', 'warn');
    expect(await settings.get(LOG_LEVEL)).toBe('warn');
  });

  it('refuses a read at a scope that does not exist', async () => {
    const settings = fake();
    settings.removeScope(REPOSITORY);
    const refused = await refusal(settings.get(COUNT, REPOSITORY));
    expect(refused.code).toBe('scope_not_found');
    expect(refused.field).toBe('scope');
  });

  it('describes every declared setting at a scope: the local override, the effective value and its source', async () => {
    const settings = fake();
    settings.setEnv('TEST_COUNT', '6');
    await settings.set(FLAG.key, CUSTOMER, false, 'person-1');
    const views = await settings.describe(REPOSITORY);
    expect(views.map((view) => view.setting.key)).toEqual(LIST.map((setting) => setting.key));
    const count = views.find((view) => view.setting === COUNT);
    expect(count).toMatchObject({
      local: null,
      effective: 6,
      source: { from: 'env', variable: 'TEST_COUNT' },
    });
    const flag = views.find((view) => view.setting === FLAG);
    expect(flag).toMatchObject({
      local: null,
      effective: false,
      source: { from: 'override', scope: CUSTOMER },
    });
    const atCustomer = await settings.describe(CUSTOMER);
    expect(atCustomer.find((view) => view.setting === FLAG)?.local).toMatchObject({
      key: FLAG.key,
      value: false,
      changedBy: 'person-1',
    });
  });
});

describe('SettingsService — saving', () => {
  it('refuses an undeclared key and a former key: a save goes to the current key only', async () => {
    const settings = fake();
    const unknown = await refusal(settings.set('test-area.nothing', GLOBAL_SCOPE, 1, 'p'));
    expect(unknown.code).toBe('unknown_key');
    expect(unknown.field).toBe('key');
    const former = await refusal(settings.set('old-area.limit', GLOBAL_SCOPE, 4, 'p'));
    expect(former.code).toBe('unknown_key');
    expect(former.message).toContain("'new-area.limit'");
    expect((await refusal(settings.reset('old-area.limit', GLOBAL_SCOPE, 'p'))).code).toBe(
      'unknown_key',
    );
    expect(settings.store.rows.size).toBe(0);
  });

  it('refuses an env-only setting, a level the declaration does not allow and a missing scope', async () => {
    const settings = fake();
    const envOnly = await refusal(settings.set(LOG_LEVEL.key, GLOBAL_SCOPE, 'debug', 'p'));
    expect(envOnly.code).toBe('env_only');
    expect(envOnly.field).toBe('key');

    const level = await refusal(settings.set(GLOBAL_ONLY.key, CUSTOMER, 3, 'p'));
    expect(level.code).toBe('scope_not_allowed');
    expect(level.field).toBe('scope');
    expect((await refusal(settings.reset(GLOBAL_ONLY.key, REPOSITORY, 'p'))).code).toBe(
      'scope_not_allowed',
    );

    settings.removeScope(CUSTOMER);
    const missing = await refusal(settings.set(COUNT.key, CUSTOMER, 3, 'p'));
    expect(missing.code).toBe('scope_not_found');
    expect(missing.field).toBe('scope');
    expect((await refusal(settings.reset(COUNT.key, CUSTOMER, 'p'))).code).toBe('scope_not_found');
    expect(settings.store.rows.size).toBe(0);
  });

  it('refuses an out-of-range value and a value of the wrong type, never coercing', async () => {
    const settings = fake();
    const high = await refusal(settings.set(COUNT.key, GLOBAL_SCOPE, 9, 'p'));
    expect(high.code).toBe('invalid_value');
    expect(high.field).toBe('value');
    expect(high.message).toContain('above the maximum 8');
    const text = await refusal(settings.set(COUNT.key, GLOBAL_SCOPE, '4', 'p'));
    expect(text.code).toBe('invalid_value');
    expect(text.message).toContain('expected an integer');
    const flag = await refusal(settings.set(FLAG.key, GLOBAL_SCOPE, 'false', 'p'));
    expect(flag.code).toBe('invalid_value');
    expect(settings.store.rows.size).toBe(0);
  });

  it('reveals the inherited value when an override is reset', async () => {
    const settings = fake();
    await settings.set(COUNT.key, GLOBAL_SCOPE, 5, 'person-1');
    await settings.set(COUNT.key, REPOSITORY, 7, 'person-1');
    expect(await settings.get(COUNT, REPOSITORY)).toBe(7);
    const change = await settings.reset(COUNT.key, REPOSITORY, 'person-2');
    expect(change).toMatchObject({ key: COUNT.key, before: 7, after: null, changedBy: 'person-2' });
    expect(await settings.get(COUNT, REPOSITORY)).toBe(5);
    expect(await settings.reset(COUNT.key, REPOSITORY, 'person-2')).toBeNull();
  });

  it("keeps a setting's history across its former keys, newest first", async () => {
    const settings = fake();
    // Saved before the rename, under the old key.
    await settings.override('old-area.limit', 5, CUSTOMER);
    await settings.set(RENAMED.key, GLOBAL_SCOPE, 6, 'person-1');
    const history = await settings.history(RENAMED.key, 10);
    expect(history.map((change) => [change.key, change.after])).toEqual([
      [RENAMED.key, 6],
      ['old-area.limit', 5],
    ]);
    expect(await settings.history(RENAMED.key, 1)).toHaveLength(1);
    // A key nothing declares still has its own history.
    await settings.override('gone-area.thing', 1);
    expect((await settings.history('gone-area.thing', 10)).map((c) => c.key)).toEqual([
      'gone-area.thing',
    ]);
  });
});

// A setting its own feature writes (`ownWriter`, 6.1): the service checks the save, then hands
// it to the writer the wiring registered, never to the store.
const OWNED = defineSetting({
  key: 'test-area.acts',
  owner: 'test-area',
  kind: 'boolean',
  description: "A customer's switch its feature writes.",
  default: false,
  scopes: ['customer'],
  effect: 'live',
  ownWriter: true,
});

function owned() {
  const settings = new FakeSettings({
    settings: [...LIST, OWNED],
    repositories: { [REPOSITORY_ID]: CUSTOMER_ID },
  });
  const storeSet = vi.spyOn(settings.store, 'set');
  const storeReset = vi.spyOn(settings.store, 'reset');
  const answer = {
    key: OWNED.key,
    scope: CUSTOMER,
    before: null,
    after: true,
    changedBy: 'p',
    changedAt: new Date(),
  };
  const writer = {
    set: vi.fn(() => Promise.resolve(answer)),
    reset: vi.fn(() => Promise.resolve(null)),
  };
  return { settings, storeSet, storeReset, writer, answer };
}

describe('SettingsService — a setting its own feature writes (6.1)', () => {
  it('hands a save and a reset to the writer with the parsed value, never to the store', async () => {
    const { settings, storeSet, storeReset, writer, answer } = owned();
    settings.registerWriter(OWNED.key, writer);

    expect(await settings.set(OWNED.key, CUSTOMER, true, 'auth0|ada')).toBe(answer);
    expect(writer.set).toHaveBeenCalledWith(CUSTOMER, true, 'auth0|ada');
    expect(await settings.reset(OWNED.key, CUSTOMER, 'auth0|ada')).toBeNull();
    expect(writer.reset).toHaveBeenCalledWith(CUSTOMER, 'auth0|ada');

    expect(storeSet).not.toHaveBeenCalled();
    expect(storeReset).not.toHaveBeenCalled();
    expect(settings.store.rows.size).toBe(0);
  });

  it('refuses a save with no writer registered (not_writable_here), writing nothing', async () => {
    const { settings, storeSet, storeReset } = owned();
    const set = await refusal(settings.set(OWNED.key, CUSTOMER, true, 'p'));
    expect(set.code).toBe('not_writable_here');
    expect(set.field).toBe('key');
    expect((await refusal(settings.reset(OWNED.key, CUSTOMER, 'p'))).code).toBe(
      'not_writable_here',
    );
    expect(storeSet).not.toHaveBeenCalled();
    expect(storeReset).not.toHaveBeenCalled();
    expect(settings.store.rows.size).toBe(0);
  });

  it('checks the save before the writer: a level not allowed, a missing customer, a wrong value', async () => {
    const { settings, writer } = owned();
    settings.registerWriter(OWNED.key, writer);

    expect((await refusal(settings.set(OWNED.key, GLOBAL_SCOPE, true, 'p'))).code).toBe(
      'scope_not_allowed',
    );
    expect((await refusal(settings.set(OWNED.key, REPOSITORY, true, 'p'))).code).toBe(
      'scope_not_allowed',
    );
    expect((await refusal(settings.reset(OWNED.key, GLOBAL_SCOPE, 'p'))).code).toBe(
      'scope_not_allowed',
    );
    expect((await refusal(settings.set(OWNED.key, CUSTOMER, 'true', 'p'))).code).toBe(
      'invalid_value',
    );
    settings.removeScope(CUSTOMER);
    expect((await refusal(settings.set(OWNED.key, CUSTOMER, true, 'p'))).code).toBe(
      'scope_not_found',
    );
    expect((await refusal(settings.reset(OWNED.key, CUSTOMER, 'p'))).code).toBe('scope_not_found');

    expect(writer.set).not.toHaveBeenCalled();
    expect(writer.reset).not.toHaveBeenCalled();
  });

  it('takes a writer only for a setting its own feature writes', () => {
    const { settings, writer } = owned();
    expect(() => {
      settings.registerWriter(FLAG.key, writer);
    }).toThrow(/not a setting its own feature writes/);
    expect(() => {
      settings.registerWriter('test-area.nothing', writer);
    }).toThrow(/not a setting its own feature writes/);
  });

  it('reads it like any other setting', async () => {
    const { settings } = owned();
    expect(await settings.get(OWNED, CUSTOMER)).toBe(false);
    await settings.override(OWNED, true, CUSTOMER);
    expect(await settings.get(OWNED, CUSTOMER)).toBe(true);
  });
});

describe('SettingsService — snapshot (1.3)', () => {
  it('takes every change-request policy setting, and only those, from one read', async () => {
    const store = new FakeSettingOverrides();
    const settings = new FakeSettings({
      settings: LIST,
      store,
      repositories: { [REPOSITORY_ID]: CUSTOMER_ID },
    });
    await settings.set(COUNT.key, CUSTOMER, 6, 'person-1');
    await settings.set(FLAG.key, GLOBAL_SCOPE, false, 'person-1');
    await settings.override('old-area.limit', 8, GLOBAL_SCOPE);
    const list = vi.spyOn(store, 'list');

    const snapshot = await settings.snapshot(REPOSITORY);
    expect(snapshot).toEqual({ [COUNT.key]: 6, [RENAMED.key]: 8 });
    expect(list).toHaveBeenCalledTimes(1);
    expect(Object.isFrozen(snapshot)).toBe(true);
  });
});

describe('SettingsService — renamed keys and what resolves for nothing (1.9, 2.5, 2.7)', () => {
  it('resolves an override stored under a former key, and lets the current key shadow it', async () => {
    const settings = fake();
    await settings.override('old-area.limit', 5, CUSTOMER);
    expect(await settings.get(RENAMED, REPOSITORY)).toBe(5);
    expect(await settings.unresolved()).toEqual([]);

    await settings.set(RENAMED.key, CUSTOMER, 7, 'person-1');
    expect(await settings.get(RENAMED, REPOSITORY)).toBe(7);
    const unresolved = await settings.unresolved();
    expect(unresolved).toHaveLength(1);
    expect(unresolved[0]).toMatchObject({
      reason: 'shadowed',
      override: { key: 'old-area.limit', scope: CUSTOMER, value: 5 },
    });
  });

  it('reports an undeclared override, and one whose scope is gone', async () => {
    const settings = fake();
    await settings.override('gone-area.thing', 1);
    await settings.override(COUNT, 5, OTHER_REPOSITORY);
    await settings.override(COUNT, 6, REPOSITORY);
    settings.removeScope(OTHER_REPOSITORY);

    const reasons = (await settings.unresolved()).map(({ override, reason }) => [
      override.key,
      override.scope.id,
      reason,
    ]);
    expect(reasons).toEqual([
      ['gone-area.thing', null, 'undeclared'],
      [COUNT.key, OTHER_REPOSITORY.id, 'scope_gone'],
    ]);
  });

  it('reports an override its declaration now refuses', async () => {
    const settings = fake();
    await settings.override(COUNT, 99, CUSTOMER);
    await settings.override(GLOBAL_ONLY, 3, CUSTOMER);
    expect(await settings.get(COUNT, CUSTOMER)).toBe(4);
    expect((await settings.unresolved()).map(({ reason }) => reason)).toEqual([
      'invalid',
      'invalid',
    ]);
  });

  it('asks for each distinct scope the rows name once', async () => {
    const store = new FakeSettingOverrides();
    const chainOf = vi.fn((at: SettingScope) =>
      Promise.resolve(at.id === OTHER_REPOSITORY.id ? null : [at, GLOBAL_SCOPE]),
    );
    const settings = new SettingsService({ overrides: store, chainOf, env: {}, settings: LIST });
    await store.set(COUNT.key, REPOSITORY, 5, 'p');
    await store.set(FLAG.key, REPOSITORY, false, 'p');
    await store.set(COUNT.key, OTHER_REPOSITORY, 5, 'p');
    await store.set(COUNT.key, GLOBAL_SCOPE, 5, 'p');

    const unresolved = await settings.unresolved();
    expect(chainOf).toHaveBeenCalledTimes(2);
    expect(unresolved.map(({ reason }) => reason)).toEqual(['scope_gone']);
  });
});

// The Prisma adapter over one in-memory table, as setting-overrides-cache.spec.ts builds it: two
// adapters are two processes (the api and the worker), each with its own cache.
interface Row {
  id: string;
  key: string;
  scopeLevel: string;
  scopeId: string | null;
  value: unknown;
  changedBy: string;
  changedAt: Date;
}

function database() {
  const table: Row[] = [];
  let ids = 0;
  const tx = {
    ...transactionalEventLog(),
    settingOverride: {
      findFirst: ({ where }: { where: Pick<Row, 'key' | 'scopeLevel' | 'scopeId'> }) =>
        Promise.resolve(
          table.find(
            (row) =>
              row.key === where.key &&
              row.scopeLevel === where.scopeLevel &&
              row.scopeId === where.scopeId,
          ) ?? null,
        ),
      create: ({ data }: { data: Omit<Row, 'id'> }) => {
        ids += 1;
        table.push({ ...data, id: String(ids) });
        return Promise.resolve({});
      },
      update: ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
        const row = table.find((r) => r.id === where.id);
        if (row !== undefined) Object.assign(row, data);
        return Promise.resolve({});
      },
      delete: ({ where }: { where: { id: string } }) => {
        table.splice(
          table.findIndex((r) => r.id === where.id),
          1,
        );
        return Promise.resolve({});
      },
    },
  };
  const prisma = {
    settingOverride: {
      findMany: () => Promise.resolve(table.map((row) => ({ ...row }))),
    },
    $transaction: (run: (t: typeof tx) => Promise<unknown>) => run(tx),
  } as unknown as PrismaClient;
  let at = 0;
  const spawn = () =>
    new SettingsService({
      overrides: new PrismaSettingOverrides(prisma, { now: () => at }),
      chainOf: (scope) => Promise.resolve([scope, GLOBAL_SCOPE]),
      env: {},
    });
  return { spawn, advance: (ms: number) => (at += ms) };
}

describe('SettingsService — two processes, two caches (2.4)', () => {
  it('sees another process’s set and reset only once its own TTL runs out', async () => {
    const { spawn, advance } = database();
    const api = spawn();
    const worker = spawn();
    expect(await worker.get(MAX_DOES_ENTRIES)).toBe(4);

    await api.set(MAX_DOES_ENTRIES.key, GLOBAL_SCOPE, 6, 'person-1');
    expect(await api.get(MAX_DOES_ENTRIES)).toBe(6);
    advance(29_999);
    expect(await worker.get(MAX_DOES_ENTRIES)).toBe(4);
    advance(1);
    expect(await worker.get(MAX_DOES_ENTRIES)).toBe(6);

    await api.reset(MAX_DOES_ENTRIES.key, GLOBAL_SCOPE, 'person-1');
    expect(await api.get(MAX_DOES_ENTRIES)).toBe(4);
    advance(29_999);
    expect(await worker.get(MAX_DOES_ENTRIES)).toBe(6);
    advance(1);
    expect(await worker.get(MAX_DOES_ENTRIES)).toBe(4);
  });
});
