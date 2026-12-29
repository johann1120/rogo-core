import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { unassignedGlobalActivityTypes } from '../../src/agent-execution/core/assignments/global-coverage.js';
import {
  globalDefaultPolicy,
  readDefaultHarness,
} from '../../src/agent-execution/core/assignments/global-default-policy.js';
import { env } from '../../src/env.js';
import { ModelRatesService } from '../../src/models/core/model-rates/model-rates.js';
import { registerModelRates } from '../../src/models/core/ports/ModelRates.port.js';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { getNotificationService } from '../../src/platform/core/ports/NotificationService.port.js';
import { FakeModelRateOverrides } from '../../src/shared/core/ports/__fakes__/FakeModelRateOverrides.js';
import { CODE_MAP } from '../_helpers/dispatch.js';
import { closeEditors, editorOf } from '../_helpers/editor-session.js';
import { buildTestApp, resetAllPorts, seedChangeRequest, TEST_IDS } from './_setup.js';

const { clientId, customerId, productId, projectId, repositoryId } = TEST_IDS;
const GLOBAL = { level: 'global', id: null };
const DEPTH = 'product-subjects.areaSyncDepth';

afterEach(async () => {
  await closeEditors();
  resetAllPorts();
});

function defaultAgentIds(): string[] {
  const policy = globalDefaultPolicy(
    readDefaultHarness(env.ROGO_DEFAULT_HARNESS),
    env.ROGO_ASK_MODEL,
  );
  return [
    ...unassignedGlobalActivityTypes([]).map((type) => policy.defaultAgentFor(type)),
    ...policy.levelledDefaults.map((row) => row.agentId),
  ];
}

async function setup() {
  const people = new FakePeopleStore();
  await people.bootstrap(['operator']);
  const h = buildTestApp(people);
  h.store.branchFiles.set(`${repositoryId}:develop`, new Map(CODE_MAP));
  return { h, people, editor: await editorOf(h) };
}

describe('settings, agents and capabilities', () => {
  it('sets a setting at one scope, shows its history, and clears it', async () => {
    const { editor } = await setup();
    const scope = { level: 'customer', id: customerId };
    const before = await editor.ok('setting_clear', { key: DEPTH, scope });
    expect(await editor.ok('setting_set', { key: DEPTH, scope, value: 2 })).toMatchObject({
      effective: 2,
      local: { value: 2 },
    });
    expect(await editor.ok('setting_history', { key: DEPTH })).toMatchObject({
      changes: [{ scope, before: null, after: 2 }],
    });
    expect(await editor.ok('setting_clear', { key: DEPTH, scope })).toMatchObject({
      local: null,
      effective: before['effective'],
    });
    await editor.refused('setting_set', { key: DEPTH, scope: GLOBAL, value: 'many' });
    await editor.refused('setting_set', { key: 'no.such', scope: GLOBAL, value: 1 });
  });

  it('lists the setting values that are ignored', async () => {
    const { h, editor } = await setup();
    await h.settings.override('planning.retired', 3, { level: 'global', id: null });
    expect(await editor.ok('settings_unresolved', {})).toMatchObject({
      unresolved: [{ key: 'planning.retired', value: 3, reason: 'undeclared' }],
    });
  });

  it('creates an agent from the options, refuses its twin, and deletes it', async () => {
    const { h, editor } = await setup();
    const profile = 'headless-claude-sonnet-5-5';
    const options = await editor.ok('agent_options', {});
    expect(options['profiles']).toContainEqual(expect.objectContaining({ id: profile }));
    expect(options['harnesses']).toContainEqual(expect.objectContaining({ id: 'codex' }));
    const body = { type: 'model', configuration: { profile } };
    const made = await editor.ok('agent_create', body);
    const agentId = String(made['id']);
    expect(h.store.agents.get(agentId)).toMatchObject({ harness: 'claude_code' });
    await editor.refused('agent_create', body);
    await editor.ok('agent_delete', { agentId });
    expect(h.store.agents.has(agentId)).toBe(false);
  });

  it('fills the steps without a global agent, and only those', async () => {
    const { h, editor } = await setup();
    const [agent] = h.store.agents.values();
    if (agent === undefined) throw new Error('no agent');
    for (const id of defaultAgentIds()) h.store.agents.set(id, { ...agent, id });
    const [activity] = h.store.activities.values();
    if (activity === undefined) throw new Error('no activity');
    for (const activityType of unassignedGlobalActivityTypes([]))
      h.store.activities.set(activityType, { ...activity, activityType });
    const first = await editor.ok('assignments_apply_defaults', {});
    expect((first['created'] as string[]).length).toBeGreaterThan(0);
    expect(await editor.ok('assignments_apply_defaults', {})).toMatchObject({ created: [] });
  });

  it('adds a capability, keeps what a change leaves out, and removes it', async () => {
    const { editor } = await setup();
    const members = [{ repositoryId, functionalAreaId: 'payments' }];
    const { id: capabilityId } = await editor.ok('capability_add', {
      customerId,
      name: 'Paying',
      purpose: 'Money in.',
      members,
    });
    await editor.ok('capability_change', { customerId, capabilityId, name: 'Payments' });
    expect(await editor.ok('capabilities_list', { customerId })).toMatchObject({
      capabilities: [{ name: 'Payments', purpose: 'Money in.', members }],
    });
    await editor.refused('capability_change', { customerId, capabilityId });
    await editor.ok('capability_remove', { customerId, capabilityId });
    expect(await editor.ok('capabilities_list', { customerId })).toMatchObject({
      capabilities: [],
    });
    await editor.refused('capability_remove', { customerId, capabilityId });
  });
});

describe('models and subscriptions', () => {
  it('adds a provider and a model, changes each, and never answers a key or a header', async () => {
    const { editor } = await setup();
    expect(await editor.ok('provider_kinds', {})).toMatchObject({
      kinds: expect.arrayContaining([
        expect.objectContaining({ kind: 'openai_compatible' }),
      ]) as unknown[],
    });
    const added = await editor.ok('provider_add', {
      providerId: 'local_llm',
      kind: 'openai_compatible',
      baseUrl: 'http://llm.test/v1',
      settings: { headers: { 'x-team': 'spec-header' } },
    });
    expect(added).toMatchObject({ id: 'local_llm', keySet: false });
    expect(JSON.stringify(added)).not.toContain('spec-header');
    const made = await editor.ok('model_entry_add', {
      providerId: 'local_llm',
      servedName: 'small-1',
      label: 'Small',
      family: 'small',
      contextWindow: 32_000,
    });
    const { id: modelEntryId } = made['entry'] as { id: string };
    await editor.ok('model_entry_change', { modelEntryId, label: 'Small one' });
    await editor.ok('provider_change', { providerId: 'local_llm', disabled: true });
    const { providers } = await editor.ok('providers_list', {});
    expect(providers).toMatchObject([
      { id: 'local_llm', disabled: true, entries: [{ label: 'Small one', contextWindow: 32_000 }] },
    ]);
    await editor.refused('model_entry_change', { modelEntryId });
  });

  it('chooses the model of a use, and refuses one that does not exist', async () => {
    const { editor } = await setup();
    const { uses } = await editor.ok('model_uses_list', {});
    const [use] = uses as { id: string }[];
    const useId = use?.id;
    expect(
      await editor.ok('model_use_set', { useId, entryId: null, fallbackEntryIds: [] }),
    ).toMatchObject({ id: useId, entry: null, updatedBy: expect.any(String) as string });
    await editor.refused('model_use_set', {
      useId,
      entryId: randomUUID(),
      fallbackEntryIds: [],
    });
  });

  it('sets a model’s price and removes it', async () => {
    const { editor } = await setup();
    registerModelRates(
      new ModelRatesService({
        snapshot: { read: () => ({ valid: true, rows: [] }) },
        overrides: new FakeModelRateOverrides(() => new Date('2026-12-01')),
        neededModels: [],
      }),
    );
    const model = 'spec/model-1';
    await editor.ok('model_rate_set', {
      model,
      prompt: '0.000003',
      completion: '0.000015',
      cacheRead: null,
    });
    const { data } = await editor.ok('model_rates_list', {});
    expect(data).toContainEqual(expect.objectContaining({ model, origin: 'override' }));
    expect(await editor.ok('model_rate_remove', { model })).toMatchObject({ override: null });
  });

  it('changes a subscription, frees it, and reads its month', async () => {
    const { h, editor } = await setup();
    const harness = 'claude_code';
    const before = await h.subscriptions.get(harness);
    expect(await editor.ok('subscription_change', { harness, minPercentLeft: 17 })).toMatchObject({
      minPercentLeft: 17,
      maxConcurrent: before?.maxConcurrent,
    });
    await editor.refused('subscription_change', { harness });
    await h.subscriptions.acquireLease(harness, { kind: 'headless', holder: 'r', ttlMs: 90_000 });
    expect(await editor.ok('subscription_release_leases', { harness })).toMatchObject({
      leases: [],
    });
    expect(await editor.ok('subscription_clear_cooldown', { harness })).toMatchObject({
      cooldown: null,
    });
    expect(await editor.refused('subscription_refresh_usage', { harness })).toContain(
      'does not report its usage on demand',
    );
    expect(await editor.ok('subscription_figures', { month: '2026-11' })).toMatchObject({
      month: '2026-11',
    });
  });
});

describe('people and Systems', () => {
  it('adds a person, gives a role and takes it away, each recorded', async () => {
    const { h, people, editor } = await setup();
    const { id: personId } = await editor.ok('person_invite', {
      name: 'Reader',
      identities: [{ provider: 'auth0', subject: 'reader' }],
    });
    const place = { kind: 'customer', id: customerId };
    const grant = await editor.ok('person_grant', { personId, role: 'viewer', place });
    expect(await people.grantsFor(String(personId))).toMatchObject([{ role: 'viewer', place }]);
    await editor.refused('person_grant', { personId, role: 'super_admin', place });
    await editor.ok('person_grant_remove', { grantId: grant['id'] });
    expect(await people.grantsFor(String(personId))).toEqual([]);
    const admin = await people.byIdentity('auth0', 'operator');
    for (const type of ['grant.given', 'grant.removed'] as const)
      expect(h.audit.ofType(type)).toMatchObject([{ payload: { by: admin?.id, personId } }]);
  });

  it('adds a System, changes it, and switches it off', async () => {
    const { editor } = await setup();
    const { id: systemId } = await editor.ok('system_add', {
      name: 'Bots',
      auth0ClientId: 'bots-client',
      customerId,
    });
    await editor.ok('system_change', { systemId, active: false });
    const { systems } = await editor.ok('systems_list', {});
    expect(systems).toContainEqual(
      expect.objectContaining({ id: systemId, name: 'Bots', customerId, active: false }),
    );
    await editor.refused('system_change', { systemId });
  });
});

describe('the organization, repositories and notifications', () => {
  it('registers a repository, edits it, and reads its areas', async () => {
    const { editor } = await setup();
    const repository = { projectId, name: 'web', repoUrl: 'https://example.com/web.git' };
    const { id } = await editor.ok('repository_register', repository);
    await editor.refused('repository_register', repository);
    await editor.ok('repository_edit', { repositoryId: id, description: 'The site' });
    expect(await editor.ok('repositories_list', { repositoryId: id })).toMatchObject({
      repositories: [{ ...repository, description: 'The site' }],
    });
    const { areas } = await editor.ok('repository_area_map', { repositoryId });
    expect(JSON.stringify(areas)).toContain('payments');
    await editor.refused('repository_area_map', { repositoryId: randomUUID() });
  });

  it.each([
    ['client', clientId],
    ['customer', customerId],
    ['product', productId],
    ['project', projectId],
  ])('renames a %s, and keeps the rest', async (level, id) => {
    const { h, editor } = await setup();
    await editor.ok('org_edit', { level, id, description: 'Kept' });
    expect(await editor.ok('org_edit', { level, id, name: 'Renamed' })).toMatchObject({
      name: 'Renamed',
      description: 'Kept',
    });
    const rows = [h.store.clients, h.store.customers, h.store.products, h.store.projects];
    expect(rows.flatMap((map) => [...map.values()]).filter((r) => r.name === 'Renamed')).toEqual([
      expect.objectContaining({ id }),
    ]);
  });

  it('deletes only what the person was shown', async () => {
    const { h, editor } = await setup();
    const level = 'product';
    const shown = await editor.ok('org_delete_preview', { level, id: productId });
    expect(shown).toMatchObject({ goesWith: { projects: 1, repositories: 1, changeRequests: 0 } });
    await seedChangeRequest(h);
    expect(await editor.refused('org_delete', { level, id: productId, ...shown })).toContain(
      'STALE',
    );
    await editor.refused('org_delete', { level, id: productId });
    expect(h.store.products.has(productId)).toBe(true);
    const again = await editor.ok('org_delete_preview', { level, id: productId });
    expect(again).toMatchObject({ goesWith: { changeRequests: 1 } });
    await editor.ok('org_delete', { level, id: productId, ...again });
    expect(h.store.products.has(productId)).toBe(false);
    expect(h.store.repositories.has(repositoryId)).toBe(false);
  });

  it('deletes a repository with its change requests, once shown', async () => {
    const { h, editor } = await setup();
    await seedChangeRequest(h);
    const shown = await editor.ok('org_delete_preview', { level: 'repository', id: repositoryId });
    expect(shown).toMatchObject({ goesWith: { repositories: 0, changeRequests: 1 } });
    await editor.ok('repository_delete', { repositoryId, ...shown });
    expect(h.store.repositories.has(repositoryId)).toBe(false);
    expect(h.store.products.has(productId)).toBe(true);
  });

  it('lists the caller’s notifications, and marks only theirs as read', async () => {
    const { editor } = await setup();
    const notify = (recipientUserId: string) =>
      getNotificationService().create({
        changeRequestId: null,
        recipientUserId,
        type: 'info',
        severity: 'info',
        title: `For ${recipientUserId}`,
      });
    const mine = await notify('operator');
    await notify('operator');
    const theirs = await notify('someone');
    expect(await editor.ok('notifications_list', {})).toMatchObject({ unread: 2 });
    await editor.ok('notifications_mark_read', { notificationId: mine.id });
    expect(await editor.ok('notifications_list', { unreadOnly: true })).toMatchObject({
      unread: 1,
    });
    await editor.refused('notifications_mark_read', { notificationId: theirs.id });
    expect(await getNotificationService().unreadCount('someone')).toBe(1);
    expect(await editor.ok('notifications_mark_read', {})).toEqual({ marked: 1 });
  });
});
