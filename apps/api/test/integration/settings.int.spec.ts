// The settings registry's routes (_plans/settings-registry/settings-registry.md, 4.1): every
// declared setting at a scope with its local override, effective value and source walking the
// chain (default, env, global, customer, repository); a save under the person who made it; every
// refusal answered without storing anything (unknown or former key 404, env-only, a scope the
// declaration does not allow, a scope that does not exist, a value out of range or of the wrong
// type 422 naming the field, a malformed body or scope 400); a reset revealing the inherited
// value; the history newest first; `false` and `0` kept as values; Systems refused on every route
// (1.8); and the overrides nothing resolves (2.7).
//
// Kinds, env layers, former keys and refusals are shown against a spec's own declarations,
// registered as the reader over the harness's store, so the spec does not depend on what the
// shipped list happens to declare.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_DOES_ENTRIES } from '../../src/platform/core/domain/settings/planning.js';
import {
  defineSetting,
  type SettingScope,
} from '../../src/platform/core/domain/settings/setting.js';
import { registerSettings } from '../../src/platform/core/ports/Settings.port.js';
import { FakeSettings } from '../../src/shared/core/ports/__fakes__/FakeSettings.js';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };
const SYSTEM = { 'x-test-user': 'pm-client@clients' };

const KEY = MAX_DOES_ENTRIES.key; // planning.step.maxDoesEntries: integer 2..8, default 4
const CUSTOMER = '00000000-0000-4000-8000-000000000101';
const OTHER_CUSTOMER = '00000000-0000-4000-8000-000000000102';
const REPOSITORY = '00000000-0000-4000-8000-000000000201';

const GLOBAL: SettingScope = { level: 'global', id: null };
const AT_CUSTOMER: SettingScope = { level: 'customer', id: CUSTOMER };
const AT_REPOSITORY: SettingScope = { level: 'repository', id: REPOSITORY };

interface ViewBody {
  setting: { key: string; kind: string; default: unknown; scopes: string[]; envOnly: boolean };
  local: { value: unknown; changedBy: string; changedAt: string } | null;
  effective: unknown;
  source: { from: string; variable?: string; scope?: { level: string; id: string | null } };
}

interface ChangeBody {
  key: string;
  scope: { level: string; id: string | null };
  before: unknown;
  after: unknown;
  changedBy: string;
  changedAt: string;
}

interface ErrorBody {
  error: {
    code: string;
    message: string;
    details?: { refusal?: string; problems?: { field: string; message: string }[] };
  };
}

function query(at: SettingScope): string {
  return at.id === null ? '' : `?level=${at.level}&id=${at.id}`;
}

describe('settings routes', () => {
  let harness: TestHarness;
  const api = () => request(harness.app);

  beforeEach(() => {
    harness = buildTestApp();
    harness.settings.linkRepository(REPOSITORY, CUSTOMER);
  });

  afterEach(() => {
    resetAllPorts();
  });

  async function list(at: SettingScope = GLOBAL): Promise<ViewBody[]> {
    const res = await api()
      .get(`/api/settings${query(at)}`)
      .set(auth);
    expect(res.status).toBe(200);
    return (res.body as { data: ViewBody[] }).data;
  }

  async function viewOf(key: string, at: SettingScope = GLOBAL): Promise<ViewBody> {
    const view = (await list(at)).find((candidate) => candidate.setting.key === key);
    if (view === undefined) throw new Error(`no view for ${key}`);
    return view;
  }

  function put(key: string, scope: SettingScope, value: unknown) {
    return api().put(`/api/settings/${key}`).set(auth).send({ scope, value });
  }

  function stored(): number {
    return harness.settingOverrides.rows.size + harness.settingOverrides.changes.length;
  }

  describe('list', () => {
    it('answers every declared setting at global with no level, from its default', async () => {
      const views = await list();
      expect(views.map((view) => view.setting.key)).toContain(KEY);
      const view = await viewOf(KEY);
      expect(view.setting).toMatchObject({
        key: KEY,
        kind: 'integer',
        default: 4,
        scopes: ['global', 'customer', 'repository'],
        envOnly: false,
      });
      expect(view.local).toBeNull();
      expect(view.effective).toBe(4);
      expect(view.source).toEqual({ from: 'default' });
    });

    it('walks the chain: global, then customer, then repository', async () => {
      await harness.settings.override(MAX_DOES_ENTRIES, 5, GLOBAL);
      expect(await viewOf(KEY, AT_REPOSITORY)).toMatchObject({
        local: null,
        effective: 5,
        source: { from: 'override', scope: { level: 'global', id: null } },
      });

      await harness.settings.override(MAX_DOES_ENTRIES, 6, AT_CUSTOMER);
      expect(await viewOf(KEY, AT_CUSTOMER)).toMatchObject({
        local: { value: 6, changedBy: 'spec' },
        effective: 6,
        source: { from: 'override', scope: { level: 'customer', id: CUSTOMER } },
      });
      expect(await viewOf(KEY, AT_REPOSITORY)).toMatchObject({
        local: null,
        effective: 6,
        source: { from: 'override', scope: { level: 'customer', id: CUSTOMER } },
      });
      // Global itself is untouched by the customer's.
      expect(await viewOf(KEY)).toMatchObject({ local: { value: 5 }, effective: 5 });

      await harness.settings.override(MAX_DOES_ENTRIES, 7, AT_REPOSITORY);
      const atRepository = await viewOf(KEY, AT_REPOSITORY);
      expect(atRepository).toMatchObject({
        local: { value: 7, changedBy: 'spec' },
        effective: 7,
        source: { from: 'override', scope: { level: 'repository', id: REPOSITORY } },
      });
      expect(Number.isNaN(Date.parse(atRepository.local?.changedAt ?? ''))).toBe(false);
    });

    it('a customer that is not the repository’s does not reach it', async () => {
      await harness.settings.override(MAX_DOES_ENTRIES, 6, {
        level: 'customer',
        id: OTHER_CUSTOMER,
      });
      expect(await viewOf(KEY, AT_REPOSITORY)).toMatchObject({
        effective: 4,
        source: { from: 'default' },
      });
    });

    it('refuses a malformed scope 400 and a scope that does not exist 422', async () => {
      for (const path of [
        '/api/settings?level=customer',
        `/api/settings?level=global&id=${CUSTOMER}`,
        `/api/settings?level=client&id=${CUSTOMER}`,
        '/api/settings?level=customer&id=not-a-uuid',
      ]) {
        const res = await api().get(path).set(auth);
        expect(res.status, path).toBe(400);
        expect((res.body as ErrorBody).error.code).toBe('VALIDATION_FAILED');
      }

      harness.settings.removeScope(AT_CUSTOMER);
      const res = await api()
        .get(`/api/settings${query(AT_CUSTOMER)}`)
        .set(auth);
      expect(res.status).toBe(422);
      expect((res.body as ErrorBody).error).toMatchObject({
        code: 'VALIDATION_FAILED',
        details: { refusal: 'scope_not_found', problems: [{ field: 'scope' }] },
      });
    });
  });

  describe('set', () => {
    it('saves under the person and answers the fresh view at that scope', async () => {
      const res = await put(KEY, AT_CUSTOMER, 6);
      expect(res.status).toBe(200);
      const view = (res.body as { data: ViewBody }).data;
      expect(view).toMatchObject({
        setting: { key: KEY },
        local: { value: 6, changedBy: 'tester' },
        effective: 6,
        source: { from: 'override', scope: { level: 'customer', id: CUSTOMER } },
      });
      expect([...harness.settingOverrides.rows.values()]).toEqual([
        expect.objectContaining({ key: KEY, scope: AT_CUSTOMER, value: 6, changedBy: 'tester' }),
      ]);

      // Inherited at the repository, with its source the customer.
      expect(await viewOf(KEY, AT_REPOSITORY)).toMatchObject({
        local: null,
        effective: 6,
        source: { from: 'override', scope: { level: 'customer', id: CUSTOMER } },
      });
    });

    it('sets a pair role to resume at a repository and reads it back, the other role untouched', async () => {
      const reviewer = 'review-and-ship.sessions.developer.reviewer';
      const doer = 'review-and-ship.sessions.developer.doer';
      expect(await viewOf(reviewer, AT_REPOSITORY)).toMatchObject({ effective: 'fresh' });
      const res = await put(reviewer, AT_REPOSITORY, 'resume');
      expect(res.status).toBe(200);
      expect(await viewOf(reviewer, AT_REPOSITORY)).toMatchObject({
        local: { value: 'resume' },
        effective: 'resume',
      });
      expect(await viewOf(doer, AT_REPOSITORY)).toMatchObject({ local: null, effective: 'fresh' });
      expect((await put(reviewer, AT_REPOSITORY, 'sometimes')).status).toBe(422);
    });

    it('turns independent evidence on at a customer, off again at a repository, and resets it', async () => {
      const key = 'review-and-ship.detailedDesignReview.independentEvidence';
      expect(await viewOf(key, AT_REPOSITORY)).toMatchObject({
        setting: { kind: 'boolean', default: false, effect: 'change_request' },
        local: null,
        effective: false,
        source: { from: 'default' },
      });
      expect((await put(key, AT_CUSTOMER, true)).status).toBe(200);
      expect(await viewOf(key, AT_REPOSITORY)).toMatchObject({
        local: null,
        effective: true,
        source: { from: 'override', scope: { level: 'customer', id: CUSTOMER } },
      });
      expect(await viewOf(key)).toMatchObject({ local: null, effective: false });
      expect((await put(key, AT_REPOSITORY, false)).status).toBe(200);
      expect(await viewOf(key, AT_REPOSITORY)).toMatchObject({
        local: { value: false },
        effective: false,
        source: { from: 'override', scope: { level: 'repository', id: REPOSITORY } },
      });
      expect((await put(key, AT_REPOSITORY, 'on')).status).toBe(422);
      const reset = await api()
        .delete(`/api/settings/${key}${query(AT_REPOSITORY)}`)
        .set(auth);
      expect(reset.status).toBe(200);
      expect((reset.body as { data: ViewBody }).data).toMatchObject({
        local: null,
        effective: true,
        source: { from: 'override', scope: { level: 'customer', id: CUSTOMER } },
      });
      expect(
        (await list(AT_REPOSITORY)).some((view) => view.setting.key.includes('doerFlow')),
      ).toBe(false);
    });

    it('takes the key with its dots, at either end of the range', async () => {
      expect((await put(KEY, GLOBAL, 2)).status).toBe(200);
      const res = await put(KEY, GLOBAL, 8);
      expect(res.status).toBe(200);
      expect((res.body as { data: ViewBody }).data.effective).toBe(8);
    });

    it.each([
      ['an unknown key', 'planning.step.noSuchThing', GLOBAL, 3, 404, null, null],
      ['out of range, below', KEY, GLOBAL, 1, 422, 'invalid_value', 'value'],
      ['out of range, above', KEY, GLOBAL, 9, 422, 'invalid_value', 'value'],
      ['a string for an integer', KEY, GLOBAL, '5', 422, 'invalid_value', 'value'],
      ['a fraction for an integer', KEY, GLOBAL, 4.5, 422, 'invalid_value', 'value'],
      ['null for an integer', KEY, GLOBAL, null, 422, 'invalid_value', 'value'],
      ['a list for an integer', KEY, GLOBAL, [5], 422, 'invalid_value', 'value'],
    ] as const)('refuses %s, storing nothing', async (_what, key, scope, value, status, refusal, field) => {
      const res = await put(key, scope, value);
      expect(res.status).toBe(status);
      const body = res.body as ErrorBody;
      if (status === 404) {
        expect(body.error.code).toBe('NOT_FOUND');
      } else {
        expect(body.error).toMatchObject({
          code: 'VALIDATION_FAILED',
          details: { refusal, problems: [{ field }] },
        });
      }
      expect(stored()).toBe(0);
    });

    it('refuses a scope that does not exist 422, storing nothing', async () => {
      harness.settings.removeScope(AT_REPOSITORY);
      const res = await put(KEY, AT_REPOSITORY, 5);
      expect(res.status).toBe(422);
      expect((res.body as ErrorBody).error).toMatchObject({
        code: 'VALIDATION_FAILED',
        details: { refusal: 'scope_not_found', problems: [{ field: 'scope' }] },
      });
      expect(stored()).toBe(0);
    });

    it.each([
      ['no value', { scope: GLOBAL }],
      ['no scope', { value: 5 }],
      ['a customer scope with no id', { scope: { level: 'customer' }, value: 5 }],
      ['a global scope with an id', { scope: { level: 'global', id: CUSTOMER }, value: 5 }],
      ['a client scope', { scope: { level: 'client', id: CUSTOMER }, value: 5 }],
      ['a scope id that is no uuid', { scope: { level: 'customer', id: 'acme' }, value: 5 }],
      ['an extra field', { scope: GLOBAL, value: 5, note: 'x' }],
    ])('refuses a malformed body (%s) 400, storing nothing', async (_what, body) => {
      const res = await api().put(`/api/settings/${KEY}`).set(auth).send(body);
      expect(res.status).toBe(400);
      expect((res.body as ErrorBody).error.code).toBe('VALIDATION_FAILED');
      expect(stored()).toBe(0);
    });

    it('a set of the value already stored writes no history', async () => {
      await put(KEY, GLOBAL, 5);
      const res = await put(KEY, GLOBAL, 5);
      expect(res.status).toBe(200);
      expect(harness.settingOverrides.changes).toHaveLength(1);
    });
  });

  describe('reset', () => {
    it('removes that scope’s override and reveals the inherited value', async () => {
      await put(KEY, AT_CUSTOMER, 6);
      await put(KEY, AT_REPOSITORY, 3);
      expect((await viewOf(KEY, AT_REPOSITORY)).effective).toBe(3);

      const res = await api()
        .delete(`/api/settings/${KEY}${query(AT_REPOSITORY)}`)
        .set(auth);
      expect(res.status).toBe(200);
      expect((res.body as { data: ViewBody }).data).toMatchObject({
        local: null,
        effective: 6,
        source: { from: 'override', scope: { level: 'customer', id: CUSTOMER } },
      });

      const toDefault = await api()
        .delete(`/api/settings/${KEY}${query(AT_CUSTOMER)}`)
        .set(auth);
      expect(toDefault.status).toBe(200);
      expect((toDefault.body as { data: ViewBody }).data).toMatchObject({
        local: null,
        effective: 4,
        source: { from: 'default' },
      });
      expect(harness.settingOverrides.rows.size).toBe(0);
    });

    it('resets global with no level, and a reset with nothing stored answers the view', async () => {
      await put(KEY, GLOBAL, 5);
      const res = await api().delete(`/api/settings/${KEY}`).set(auth);
      expect(res.status).toBe(200);
      expect((res.body as { data: ViewBody }).data).toMatchObject({ local: null, effective: 4 });

      const again = await api().delete(`/api/settings/${KEY}`).set(auth);
      expect(again.status).toBe(200);
      expect(harness.settingOverrides.changes).toHaveLength(2);
    });

    it('refuses an unknown key 404, a malformed scope 400 and a gone scope 422', async () => {
      await harness.settings.override(MAX_DOES_ENTRIES, 6, AT_CUSTOMER);
      const before = stored();

      const unknown = await api().delete('/api/settings/planning-the-work.nope').set(auth);
      expect(unknown.status).toBe(404);
      expect((unknown.body as ErrorBody).error.code).toBe('NOT_FOUND');

      const malformed = await api().delete(`/api/settings/${KEY}?level=customer`).set(auth);
      expect(malformed.status).toBe(400);

      harness.settings.removeScope(AT_CUSTOMER);
      const gone = await api()
        .delete(`/api/settings/${KEY}${query(AT_CUSTOMER)}`)
        .set(auth);
      expect(gone.status).toBe(422);
      expect((gone.body as ErrorBody).error.details?.refusal).toBe('scope_not_found');

      expect(stored()).toBe(before);
    });
  });

  describe('history', () => {
    it('answers every set and reset newest first, with before, after and who', async () => {
      await put(KEY, GLOBAL, 5);
      await put(KEY, AT_CUSTOMER, 6);
      await put(KEY, GLOBAL, 7);
      await api().delete(`/api/settings/${KEY}`).set(auth);

      const res = await api().get(`/api/settings/${KEY}/history`).set(auth);
      expect(res.status).toBe(200);
      const changes = (res.body as { data: ChangeBody[] }).data;
      expect(
        changes.map(({ scope, before, after, changedBy }) => ({
          scope,
          before,
          after,
          changedBy,
        })),
      ).toEqual([
        { scope: GLOBAL, before: 7, after: null, changedBy: 'tester' },
        { scope: GLOBAL, before: 5, after: 7, changedBy: 'tester' },
        { scope: AT_CUSTOMER, before: null, after: 6, changedBy: 'tester' },
        { scope: GLOBAL, before: null, after: 5, changedBy: 'tester' },
      ]);
      for (const change of changes) {
        expect(change.key).toBe(KEY);
        expect(Number.isNaN(Date.parse(change.changedAt))).toBe(false);
      }
    });

    it('takes a limit up to 200 and refuses one out of range 400', async () => {
      await put(KEY, GLOBAL, 5);
      await put(KEY, GLOBAL, 6);
      const one = await api().get(`/api/settings/${KEY}/history?limit=1`).set(auth);
      expect(one.status).toBe(200);
      expect((one.body as { data: ChangeBody[] }).data).toEqual([
        expect.objectContaining({ before: 5, after: 6 }),
      ]);
      expect((await api().get(`/api/settings/${KEY}/history?limit=200`).set(auth)).status).toBe(
        200,
      );
      for (const limit of ['0', '201', 'many', '1.5']) {
        const res = await api().get(`/api/settings/${KEY}/history?limit=${limit}`).set(auth);
        expect(res.status, limit).toBe(400);
      }
    });

    it('answers an empty history for a setting never changed', async () => {
      const res = await api().get(`/api/settings/${KEY}/history`).set(auth);
      expect(res.status).toBe(200);
      expect((res.body as { data: ChangeBody[] }).data).toEqual([]);
    });
  });

  describe('unresolved', () => {
    it('lists an override nothing declares and one whose scope is gone', async () => {
      await harness.settings.override('planning.retired', 3, GLOBAL);
      await harness.settings.override(MAX_DOES_ENTRIES, 6, AT_CUSTOMER);
      harness.settings.removeScope(AT_CUSTOMER);

      const res = await api().get('/api/settings/unresolved').set(auth);
      expect(res.status).toBe(200);
      const data = (res.body as { data: Record<string, unknown>[] }).data;
      expect(data).toHaveLength(2);
      expect(data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: 'planning.retired',
            scope: GLOBAL,
            value: 3,
            changedBy: 'spec',
            reason: 'undeclared',
          }),
          expect.objectContaining({
            key: KEY,
            scope: AT_CUSTOMER,
            value: 6,
            reason: 'scope_gone',
          }),
        ]),
      );
    });

    it('answers an empty list when every override resolves', async () => {
      await put(KEY, GLOBAL, 5);
      const res = await api().get('/api/settings/unresolved').set(auth);
      expect(res.status).toBe(200);
      expect((res.body as { data: unknown[] }).data).toEqual([]);
    });
  });

  describe('Systems', () => {
    it('refuses a System on every route, writing nothing', async () => {
      await harness.systems.add({
        name: 'Postmortems',
        auth0ClientId: 'pm-client',
        customerId: CUSTOMER,
        createdBy: 'ops@example.com',
      });
      await harness.settings.override(MAX_DOES_ENTRIES, 6, GLOBAL);
      const before = stored();
      const calls = [
        api().get('/api/settings'),
        api().get(`/api/settings${query(AT_CUSTOMER)}`),
        api().get('/api/settings/unresolved'),
        api().put(`/api/settings/${KEY}`).send({ scope: GLOBAL, value: 5 }),
        api().delete(`/api/settings/${KEY}`),
        api().get(`/api/settings/${KEY}/history`),
      ];
      for (const call of calls) {
        const res = await call.set(SYSTEM);
        expect(res.status).toBe(403);
        expect((res.body as ErrorBody).error.code).toBe('SYSTEM_NOT_ALLOWED');
      }
      expect(stored()).toBe(before);
      expect((await viewOf(KEY)).local).toMatchObject({ value: 6, changedBy: 'spec' });
    });
  });

  // The kinds and refusals the shipped list cannot show: an env layer, a boolean, a scope a
  // declaration leaves out, an env-only setting and a renamed key.
  describe('a spec’s own declarations', () => {
    const FLAG = defineSetting({
      key: 'tunable-settings.spec.flag',
      owner: 'tunable-settings',
      kind: 'boolean',
      description: 'A boolean with an env layer, never overridden per customer.',
      default: true,
      scopes: ['global', 'repository'],
      effect: 'live',
      env: 'ROGO_SPEC_FLAG',
    });
    const COUNT = defineSetting({
      key: 'tunable-settings.spec.count',
      owner: 'tunable-settings',
      kind: 'integer',
      description: 'An integer down to 0, renamed from oldCount.',
      default: 3,
      min: 0,
      max: 10,
      scopes: ['global', 'customer', 'repository'],
      effect: 'change_request',
      formerly: ['tunable-settings.spec.oldCount'],
    });
    const BOOT = defineSetting({
      key: 'tunable-settings.spec.boot',
      owner: 'tunable-settings',
      kind: 'integer',
      description: 'Read from env alone, at boot.',
      default: 1,
      scopes: [],
      effect: 'restart',
      env: 'ROGO_SPEC_BOOT',
      envOnly: true,
    });
    let settings: FakeSettings;

    beforeEach(() => {
      settings = new FakeSettings({
        settings: [FLAG, COUNT, BOOT],
        store: harness.settingOverrides,
        repositories: { [REPOSITORY]: CUSTOMER },
      });
      registerSettings(settings);
    });

    it('describes each with its env layer as the source under no override', async () => {
      settings.setEnv('ROGO_SPEC_FLAG', 'false');
      settings.setEnv('ROGO_SPEC_BOOT', '9');
      const views = await list(AT_REPOSITORY);
      expect(views.map((view) => view.setting.key)).toEqual([FLAG.key, COUNT.key, BOOT.key]);
      expect(views[0]).toMatchObject({
        effective: false,
        source: { from: 'env', variable: 'ROGO_SPEC_FLAG' },
      });
      expect(views[2]).toMatchObject({
        setting: { envOnly: true, scopes: [] },
        effective: 9,
        source: { from: 'env', variable: 'ROGO_SPEC_BOOT' },
      });
    });

    it('keeps false and 0 as values, over a true env and a non-zero default', async () => {
      settings.setEnv('ROGO_SPEC_FLAG', 'true');
      const flag = await put(FLAG.key, AT_REPOSITORY, false);
      expect(flag.status).toBe(200);
      expect((flag.body as { data: ViewBody }).data).toMatchObject({
        local: { value: false, changedBy: 'tester' },
        effective: false,
        source: { from: 'override', scope: { level: 'repository', id: REPOSITORY } },
      });

      const count = await put(COUNT.key, GLOBAL, 0);
      expect(count.status).toBe(200);
      expect((count.body as { data: ViewBody }).data).toMatchObject({
        local: { value: 0 },
        effective: 0,
        source: { from: 'override', scope: { level: 'global', id: null } },
      });
      expect(await viewOf(COUNT.key, AT_REPOSITORY)).toMatchObject({ effective: 0 });

      const history = await api().get(`/api/settings/${FLAG.key}/history`).set(auth);
      expect((history.body as { data: ChangeBody[] }).data).toEqual([
        expect.objectContaining({ before: null, after: false }),
      ]);
    });

    it.each([
      ['a former key', 'tunable-settings.spec.oldCount', GLOBAL, 5, 404, null, null],
      ['an env-only setting', 'tunable-settings.spec.boot', GLOBAL, 5, 422, 'env_only', 'key'],
      [
        'a scope the declaration leaves out',
        'tunable-settings.spec.flag',
        AT_CUSTOMER,
        false,
        422,
        'scope_not_allowed',
        'scope',
      ],
      [
        'a string for a boolean',
        'tunable-settings.spec.flag',
        GLOBAL,
        'false',
        422,
        'invalid_value',
        'value',
      ],
      ['0 for a boolean', 'tunable-settings.spec.flag', GLOBAL, 0, 422, 'invalid_value', 'value'],
      [
        'false for an integer',
        'tunable-settings.spec.count',
        GLOBAL,
        false,
        422,
        'invalid_value',
        'value',
      ],
    ] as const)('refuses %s, storing nothing', async (_what, key, scope, value, status, refusal, field) => {
      const res = await put(key, scope, value);
      expect(res.status).toBe(status);
      const body = res.body as ErrorBody;
      if (status === 404) {
        expect(body.error.code).toBe('NOT_FOUND');
        // A former key names the key to save under.
        expect(body.error.message).toContain(COUNT.key);
      } else {
        expect(body.error).toMatchObject({
          code: 'VALIDATION_FAILED',
          details: { refusal, problems: [{ field }] },
        });
      }
      expect(stored()).toBe(0);
    });

    it('refuses a reset of a former key, an env-only setting and a left-out scope', async () => {
      await settings.override('tunable-settings.spec.oldCount', 5, GLOBAL);
      const before = stored();
      const former = await api().delete('/api/settings/tunable-settings.spec.oldCount').set(auth);
      expect(former.status).toBe(404);
      const envOnly = await api().delete(`/api/settings/${BOOT.key}`).set(auth);
      expect(envOnly.status).toBe(422);
      expect((envOnly.body as ErrorBody).error.details?.refusal).toBe('env_only');
      const leftOut = await api()
        .delete(`/api/settings/${FLAG.key}${query(AT_CUSTOMER)}`)
        .set(auth);
      expect(leftOut.status).toBe(422);
      expect((leftOut.body as ErrorBody).error.details?.refusal).toBe('scope_not_allowed');
      expect(stored()).toBe(before);
    });

    it('resolves a former key’s override as the current key’s, and reads its history', async () => {
      await settings.override('tunable-settings.spec.oldCount', 5, AT_CUSTOMER);
      expect(await viewOf(COUNT.key, AT_REPOSITORY)).toMatchObject({
        effective: 5,
        source: { from: 'override', scope: { level: 'customer', id: CUSTOMER } },
      });
      await put(COUNT.key, GLOBAL, 7);
      const res = await api().get(`/api/settings/${COUNT.key}/history`).set(auth);
      expect(
        (res.body as { data: ChangeBody[] }).data.map(({ key, after }) => ({ key, after })),
      ).toEqual([
        { key: COUNT.key, after: 7 },
        { key: 'tunable-settings.spec.oldCount', after: 5 },
      ]);
    });

    it('lists a former key’s row the current key shadows', async () => {
      await settings.override('tunable-settings.spec.oldCount', 5, GLOBAL);
      await put(COUNT.key, GLOBAL, 7);
      const res = await api().get('/api/settings/unresolved').set(auth);
      expect((res.body as { data: unknown[] }).data).toEqual([
        expect.objectContaining({
          key: 'tunable-settings.spec.oldCount',
          scope: GLOBAL,
          value: 5,
          reason: 'shadowed',
        }),
      ]);
    });
  });
});
