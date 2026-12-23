// The ops toolset over MCP, against the fakes (_plans/cr-retro/hermes-bot-platform.md, 4.4): an MCP
// client on `/api/mcp/ops` lists exactly the tools, and each reads what its route or service
// reads; only an operations System — registered, of no customer — is served: a person and a
// customer's System are refused, and the operations System is refused the bots' toolset. As
// bot-tools.int.spec.ts lists the bots' tools, this lists every ops tool.
//
// _plans/cr-retro/bots-as-general-tools.md, 1.2–1.3: `assignments_effective` reads the proposals
// customer's repositories only, each with its project and where each row is set.
//
// _plans/retro-findings-tool.md, 4.4: `retro_findings` is a person's read across customers
// (`rogo.view`, `rogo-x`), through the tool guard; an operations System is refused.

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { OPS_TOOL_INPUTS, OPS_TOOL_RESULTS } from '@rogo/api-schemas';
import pino from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  callGuarded,
  type GuardWay,
  ToolErrorForModel,
  ToolRefusedError,
} from '../../src/agent-execution/core/conversations/tool-guard.js';
import { PeopleBook } from '../../src/agent-execution/core/domain/model-redaction.js';
import { registerProviderDiscovery } from '../../src/models/core/ports/ProviderDiscovery.port.js';
import { HttpProviderDiscovery } from '../../src/models/infrastructure/HttpProviderDiscovery.js';
import { FakeGrants } from '../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { registerGrants } from '../../src/organization/core/ports/Grants.port.js';
import { getToolset } from '../../src/platform/core/agent-toolsets/Toolsets.port.js';
import {
  DeploymentInfoService,
  registerDeploymentInfo,
  resetDeploymentInfo,
} from '../../src/platform/core/deployment/DeploymentInfoService.js';
import { parseSnapshot } from '../../src/platform/infrastructure/data/disk/deployment/FsDeploymentSnapshotReader.js';
import {
  ImprovementSuggestionService,
  registerImprovementSuggestionService,
} from '../../src/run-insights/core/improvement-suggestions/ImprovementSuggestionService.js';
import { InMemoryImprovementSuggestionStore } from '../../src/run-insights/core/improvement-suggestions/ports/__fakes__/InMemoryImprovementSuggestionStore.js';
import type { FindingTarget } from '../../src/run-insights/core/run-analysis/domain/finding.js';
import type { AuditNumber } from '../../src/run-insights/core/run-audit/domain.js';
import { InMemoryRunAuditStore } from '../../src/run-insights/core/run-audit/ports/__fakes__/InMemoryRunAuditStore.js';
import {
  RunAuditService,
  registerRunAuditService,
  resetRunAuditService,
} from '../../src/run-insights/core/run-audit/RunAuditService.js';
import { scopeOf } from '../../src/run-insights/core/run-retrospectives/domain.js';
import { WORKFLOW_IMPROVEMENT } from '../../src/run-insights/core/run-retrospectives/types/workflow-improvement.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { writeFixtureRecord } from '../_helpers/run-records.js';
import {
  type RetrospectivesRig,
  resetRetrospectivesRig,
  retrospectivesRig,
} from '../_helpers/run-retrospectives.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PERSON = { 'x-test-user': 'ops@example.com' };
const SPLASH = { id: 'splash', kind: 'openai_compatible', baseUrl: 'https://splash.test/v1' };
const QWEN = { servedName: 'incoai/Qwen3.8-27B-Splash', label: 'Qwen 27B', family: 'qwen' };

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

// Another customer with a repository of its own, under the harness's client.
function seedOtherCustomer(h: TestHarness): { repository: string } {
  const now = new Date('2026-09-01');
  const base = { description: null, settings: {}, isActive: true, createdAt: now, updatedAt: now };
  const customer = randomUUID();
  const product = randomUUID();
  const project = randomUUID();
  const repository = randomUUID();
  h.store.customers.set(customer, {
    ...base,
    id: customer,
    clientId: TEST_IDS.clientId,
    name: 'Another',
  });
  h.store.products.set(product, { ...base, id: product, customerId: customer, name: 'P' });
  h.store.projects.set(project, { ...base, id: project, productId: product, name: 'Q' });
  h.store.repositories.set(repository, {
    ...base,
    id: repository,
    projectId: project,
    name: 'theirs',
    repoUrl: 'https://example.com/theirs.git',
    defaultBranch: 'main',
    clonePath: null,
  });
  return { repository };
}

interface EffectiveRow {
  activityType: string;
  agentId: string | null;
  agent: string | null;
  from: string | null;
}

interface EffectiveRepository {
  id: string;
  name: string;
  projectId: string;
  rows: EffectiveRow[];
}

function first<T>(values: Iterable<T>): T {
  const [value] = values;
  if (value === undefined) throw new Error('the harness seeds one of each');
  return value;
}

function json(result: ToolResult): Record<string, unknown> {
  const [part] = result.content;
  return JSON.parse(part?.text ?? '{}') as Record<string, unknown>;
}

function codeOf(result: ToolResult): string | undefined {
  return (json(result)['error'] as { code?: string } | undefined)?.code;
}

// A refusal's code, from the guard or from the tool.
async function refusedCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ToolRefusedError || error instanceof ToolErrorForModel) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('the ops toolset', () => {
  let h: TestHarness;
  let rig: RetrospectivesRig;
  let audits: InMemoryRunAuditStore;
  let customerId: string;
  let ops: Client;
  const clients: Client[] = [];

  async function connect(user: string, path = '/api/mcp/ops'): Promise<Client> {
    if (!h.app.listening) await once(h.app, 'listening');
    const { port } = h.app.address() as AddressInfo;
    const client = new Client({ name: 'spec', version: '0' });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(port)}${path}`),
      { requestInit: { headers: { 'x-test-user': user } } },
    );
    // The SDK's own transport against its own `Transport` type does not pass
    // `exactOptionalPropertyTypes`; the cast is on the SDK, not on our shapes.
    await client.connect(transport as unknown as Parameters<Client['connect']>[0]);
    clients.push(client);
    return client;
  }

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolResult> =>
    (await ops.callTool({ name, arguments: args })) as ToolResult;

  const post = (path: string, user: Record<string, string>) =>
    request(h.app)
      .post(path)
      .set({ ...user, accept: 'application/json, text/event-stream' })
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });

  // The ops System's proposals go to the harness's customer.
  async function proposeIntoCustomer(): Promise<void> {
    const system = (await h.systems.list()).find((s) => s.auth0ClientId === 'ops-client');
    if (system === undefined) throw new Error('the ops System');
    await h.systems.update(system.id, { proposesForCustomerId: customerId });
  }

  beforeEach(async () => {
    h = buildTestApp();
    customerId = first(h.store.customers.values()).id;
    await h.systems.add({
      name: 'Rogo ops bots',
      auth0ClientId: 'ops-client',
      customerId: null,
      createdBy: 'ops',
    });
    await h.systems.add({
      name: 'Analyst',
      auth0ClientId: 'analyst-client',
      customerId,
      createdBy: 'ops',
    });
    rig = retrospectivesRig();
    audits = new InMemoryRunAuditStore();
    registerRunAuditService(
      new RunAuditService({
        checks: rig.analysis,
        store: audits,
        logger: pino({ level: 'silent' }),
      }),
    );
    ops = await connect('ops-client@clients');
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) await client.close();
    resetRunAuditService();
    resetRetrospectivesRig();
    resetDeploymentInfo();
    resetAllPorts();
  });

  it('refuses agent administration by an operations System', async () => {
    expect(
      codeOf(
        await call('agent_update', { agentId: TEST_IDS.nullAgentId, patch: { isActive: false } }),
      ),
    ).toBe('FORBIDDEN');
    expect(codeOf(await call('assignments_list', { scopeLevel: 'global' }))).toBe('FORBIDDEN');
  });

  it('lists exactly the tools', async () => {
    const listed = await ops.listTools();
    expect(listed.tools.map((t) => t.name).toSorted((a, b) => a.localeCompare(b))).toEqual(
      Object.keys(OPS_TOOL_INPUTS).toSorted((a, b) => a.localeCompare(b)),
    );
  });

  it("serves an operations System only, and the bots' toolset never serves one", async () => {
    const person = await post('/api/mcp/ops', PERSON);
    expect(person.status).toBe(403);
    expect(person.body.error.code).toBe('SYSTEMS_ONLY');

    const customers = await post('/api/mcp/ops', { 'x-test-user': 'analyst-client@clients' });
    expect(customers.status).toBe(403);
    expect(customers.body.error.code).toBe('OPERATIONS_ONLY');

    const bots = await post('/api/mcp', { 'x-test-user': 'ops-client@clients' });
    expect(bots.status).toBe(403);
    expect(bots.body.error.code).toBe('OUTSIDE_CUSTOMER');
  });

  it('reads providers, what a provider serves that no entry describes, and its history', async () => {
    expect((await request(h.app).post('/api/providers').set(PERSON).send(SPLASH)).status).toBe(201);
    const entry = await request(h.app).post('/api/providers/splash/entries').set(PERSON).send(QWEN);
    expect(entry.status).toBe(201);
    registerProviderDiscovery(
      new HttpProviderDiscovery({
        env: {},
        fetch: () =>
          Promise.resolve(
            Response.json({
              data: [
                { id: QWEN.servedName, name: 'Qwen 27B' },
                { id: 'incoai/Qwen4-32B-Splash', name: 'Qwen 4 32B' },
              ],
            }),
          ),
      }),
    );

    const providers = await call('providers_list');
    expect(providers.isError).toBeFalsy();
    expect(json(providers)['providers']).toEqual([
      expect.objectContaining({
        id: 'splash',
        keySet: false,
        entries: [expect.objectContaining({ servedName: QWEN.servedName, agentCount: 0 })],
      }),
    ]);
    // Never the URL, the account or the settings.
    expect(JSON.stringify(json(providers))).not.toContain('splash.test');

    const served = await call('provider_models', { providerId: 'splash' });
    expect(served.isError).toBeFalsy();
    expect(json(served)['models']).toEqual([
      expect.objectContaining({ servedName: QWEN.servedName, entered: true }),
      expect.objectContaining({ servedName: 'incoai/Qwen4-32B-Splash', entered: false }),
    ]);

    const history = await call('provider_history', { providerId: 'splash' });
    expect(history.isError).toBeFalsy();
    expect((json(history)['changes'] as { eventType: string }[]).map((c) => c.eventType)).toContain(
      'model_entry.created',
    );

    expect(codeOf(await call('provider_history', { providerId: 'nope' }))).toBe('NOT_FOUND');
  });

  it('reads the agents, the global assignments and the subscriptions', async () => {
    const agents = await call('agents_list');
    expect(agents.isError).toBeFalsy();
    expect(Array.isArray(json(agents)['agents'])).toBe(true);
    // Each agent's turn cap is the one its runs are held to at global scope, with its setting
    // (_plans/agent-run-caps-as-settings.md, 3.3): the hosted Claude Code session reads
    // `sessions.maxTurns`, a person has none.
    const listed = json(agents)['agents'] as { id: string; type: string }[];
    expect(listed.find((a) => a.id === '00000000-0000-4000-8000-000000000030')).toMatchObject({
      maxTurns: 1000,
      maxTurnsSetting: 'sessions.maxTurns',
    });
    expect(listed.find((a) => a.type === 'human')).toMatchObject({
      maxTurns: null,
      maxTurnsSetting: null,
    });

    const assignments = await call('assignments_global');
    expect(assignments.isError).toBeFalsy();
    expect(Array.isArray(json(assignments)['assignments'])).toBe(true);

    const subscriptions = await call('subscriptions_list');
    expect(subscriptions.isError).toBeFalsy();
    expect((json(subscriptions)['subscriptions'] as unknown[]).length).toBeGreaterThan(0);
  });

  it('sums what the audited runs of a window cost, naming no change request', async () => {
    const crId = (
      await createCrWithBranch(
        { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
        'tester',
      )
    ).id;
    const { recordId } = await writeFixtureRecord(rig.records, {
      crId,
      customerId,
      repositoryId: TEST_IDS.repositoryId,
      attempts: [{ id: 'a1', activityType: 'developer' }],
    });
    const claimed = await audits.claim({
      recordId,
      checkSet: 'audit',
      setVersion: 1,
      claimedBy: 'spec',
      staleBefore: new Date(0),
    });
    expect(claimed).not.toBeNull();
    await audits.complete(
      {
        id: '00000000-0000-4000-8000-00000000a0d1',
        recordId,
        checkSet: 'audit',
        setVersion: 1,
        analysisId: '00000000-0000-4000-8000-00000000a0d2',
        rebuild: false,
        changeRequestId: crId,
        crNumber: 1,
        customerId,
        repositoryId: TEST_IDS.repositoryId,
        crStatus: 'completed',
        sealedAt: new Date(),
        complete: true,
        blockingFailed: 0,
        advisoryFailed: 0,
        errored: 0,
        passed: 1,
        checks: [],
        numbers: [
          { scope: 'step', key: 'developer', metric: 'cost_usd', value: 1.25 },
          { scope: 'model', key: 'claude-sonnet-5-5', metric: 'tokens_out', value: 900 },
          { scope: 'step', key: 'developer', metric: 'context_ms', value: 7 },
        ],
        ledger: [],
        obligations: [],
        coverage: [],
        reviewThreads: [],
        attestations: [],
        doerClaims: [],
        readyChecks: [],
        attempts: [],
        stepIns: [],
      },
      'spec',
    );

    const costs = await call('run_costs');
    expect(costs.isError).toBeFalsy();
    expect(json(costs)).toMatchObject({
      runs: 1,
      // An audit from before the split (CR-17): legacy, its dollars unsplit.
      splitRuns: 0,
      legacyRuns: 1,
      unaudited: 0,
      truncated: false,
    });
    expect(json(costs)['numbers']).toEqual([
      { scope: 'model', key: 'claude-sonnet-5-5', metric: 'runs_unsplit', value: 1 },
      { scope: 'model', key: 'claude-sonnet-5-5', metric: 'tokens_out', value: 900 },
      { scope: 'step', key: 'developer', metric: 'cost_usd', value: 1.25 },
      { scope: 'step', key: 'developer', metric: 'cost_usd_unsplit', value: 1.25 },
      { scope: 'step', key: 'developer', metric: 'runs_unsplit', value: 1 },
    ]);
    expect(JSON.stringify(json(costs))).not.toContain(crId);

    const before = await call('run_costs', { until: '2000-01-01T00:00:00Z' });
    expect(json(before)).toMatchObject({ runs: 0 });
    expect(
      codeOf(
        await call('run_costs', { since: '2026-01-02T00:00:00Z', until: '2026-01-01T00:00:00Z' }),
      ),
    ).toBe('VALIDATION_FAILED');
  });

  // CR-17 (D6): a window mixing audit@9 and audit@10 audits, and a record rebuilt under audit@10.
  it('keeps cost_usd = charged + estimated + unsplit per group, each record counted once', async () => {
    type Num = AuditNumber;
    const crIds: string[] = [];
    // Each its own change request: one final record each.
    async function auditedRecord(versions: { version: number; numbers: Num[] }[]): Promise<void> {
      const crId = (
        await createCrWithBranch(
          { repositoryId: TEST_IDS.repositoryId, title: 'Mixed audits', requirements: '# r\n' },
          'tester',
        )
      ).id;
      crIds.push(crId);
      const { recordId } = await writeFixtureRecord(rig.records, {
        crId,
        customerId,
        repositoryId: TEST_IDS.repositoryId,
        attempts: [{ id: randomUUID(), activityType: 'developer' }],
      });
      for (const { version, numbers } of versions) {
        const checkSet = `audit@${String(version)}`;
        await audits.claim({
          recordId,
          checkSet,
          setVersion: version,
          claimedBy: 'spec',
          staleBefore: new Date(0),
        });
        await audits.complete(
          {
            id: randomUUID(),
            recordId,
            checkSet,
            setVersion: version,
            analysisId: randomUUID(),
            rebuild: version === 10 && versions.length > 1,
            changeRequestId: crId,
            crNumber: 1,
            customerId,
            repositoryId: TEST_IDS.repositoryId,
            crStatus: 'completed',
            sealedAt: new Date(),
            complete: true,
            blockingFailed: 0,
            advisoryFailed: 0,
            errored: 0,
            passed: 1,
            checks: [],
            numbers,
            ledger: [],
            obligations: [],
            coverage: [],
            reviewThreads: [],
            attestations: [],
            doerClaims: [],
            readyChecks: [],
            attempts: [],
            stepIns: [],
          },
          'spec',
        );
      }
    }
    const run = (metric: string, value: number): Num => ({
      scope: 'run',
      key: 'run',
      metric,
      value,
    });
    const step = (metric: string, value: number): Num => ({
      scope: 'step',
      key: 'developer',
      metric,
      value,
    });
    // An audit@9 record: no split.
    await auditedRecord([
      {
        version: 9,
        numbers: [run('cost_usd', 2), run('tokens_cached', 50), step('cost_usd', 2)],
      },
    ]);
    // An audit@10 record: a key session's $1 charged and a plan's $0.80 estimated.
    await auditedRecord([
      {
        version: 10,
        numbers: [
          run('cost_usd', 1.8),
          run('cost_usd_charged', 1),
          run('cost_usd_estimated', 0.8),
          run('tokens_cached', 300),
          run('tokens_cached_unknown_sessions', 1),
          run('unpriced_subscription_sessions', 2),
          step('cost_usd', 1.8),
          step('cost_usd_charged', 1),
          step('cost_usd_estimated', 0.8),
        ],
      },
    ]);
    // A record audited under audit@9 and rebuilt under audit@10: only the rebuild counts.
    await auditedRecord([
      { version: 9, numbers: [run('cost_usd', 5), step('cost_usd', 5)] },
      {
        version: 10,
        numbers: [
          run('cost_usd', 5),
          run('cost_usd_charged', 0),
          run('cost_usd_estimated', 5),
          step('cost_usd', 5),
          step('cost_usd_charged', 0),
          step('cost_usd_estimated', 5),
        ],
      },
    ]);

    const costs = json(await call('run_costs'));
    expect(costs).toMatchObject({ runs: 3, splitRuns: 2, legacyRuns: 1, unaudited: 0 });
    const numbers = costs['numbers'] as Num[];
    const numberAt = (scope: string, metric: string) =>
      numbers.find((n) => n.scope === scope && n.metric === metric)?.value ?? 0;
    for (const scope of ['run', 'step']) {
      expect(numberAt(scope, 'cost_usd')).toBeCloseTo(8.8, 10);
      expect(
        numberAt(scope, 'cost_usd_charged') +
          numberAt(scope, 'cost_usd_estimated') +
          numberAt(scope, 'cost_usd_unsplit'),
      ).toBeCloseTo(numberAt(scope, 'cost_usd'), 10);
      expect(numberAt(scope, 'runs_split')).toBe(2);
      expect(numberAt(scope, 'runs_unsplit')).toBe(1);
    }
    expect(numberAt('run', 'cost_usd_charged')).toBe(1);
    expect(numberAt('run', 'cost_usd_estimated')).toBeCloseTo(5.8, 10);
    expect(numberAt('run', 'cost_usd_unsplit')).toBe(2);
    // Legacy cache counts are legacy evidence, kept apart.
    expect(numberAt('run', 'tokens_cached')).toBe(300);
    expect(numberAt('run', 'tokens_cached_legacy')).toBe(50);
    expect(numberAt('run', 'tokens_cached_unknown_sessions')).toBe(1);
    expect(numberAt('run', 'unpriced_subscription_sessions')).toBe(2);
    // tokens-and-cost-everywhere 5.5: one line names the charged, estimated and unsplit parts apart — the audit@9
    // dollars stay unsplit, never charged — and the subscription sessions with no price.
    expect(costs['says']).toBe(
      '3 runs: ~$8.80 — $1.00 charged, ~$5.80 estimated (API-equivalent, list price), ' +
        '$2.00 unsplit (audited before the split: neither charged nor estimated); ' +
        '2 unpriced subscription sessions.',
    );
    // Sums and counts only: no change request, record or customer is named.
    for (const crId of crIds) expect(JSON.stringify(costs)).not.toContain(crId);
    expect(JSON.stringify(costs)).not.toContain(customerId);
  });

  it('reads the system status and what is deployed', async () => {
    const status = await call('system_status');
    expect(status.isError).toBeFalsy();
    expect(json(status)).toHaveProperty('status');

    const deployed = await call('deployed');
    expect(json(deployed)).toMatchObject({ deploySha: expect.any(String) });
  });

  // _plans/mvp-rework/14-skills-for-my-sessions.md, 3.1: the editor bridge parses these four
  // (`deployment`: _plans/central-admin/second-prod-instance-and-demo-repo.md, 4.3).
  it('answers deployed, deployment, system_status and subscriptions_list in their result schemas, unchanged', async () => {
    // The admin's snapshot of prod-1, which runs C: an older build than the newest on main.
    const snapshot = parseSnapshot(
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a checked-in fixture beside this spec.
      readFileSync(new URL('../fixtures/deployment/healthy.json', import.meta.url), 'utf8'),
    );
    registerDeploymentInfo(
      new DeploymentInfoService(
        { read: () => Promise.resolve(snapshot) },
        {
          instanceId: undefined,
          instanceName: undefined,
          stack: 'rogo',
          deploySha: 'c'.repeat(40),
          staleAfterMs: 180_000,
        },
        { now: () => new Date('2026-10-25T12:31:00.000Z') },
      ),
    );
    const page = json(await call('deployment', { size: 1 }));
    expect(page).toMatchObject({
      images: [{ sha: 'b'.repeat(40), summary: 'The newest build on main' }],
      runningOffPage: [{ sha: 'c'.repeat(40), summary: 'What prod-1 runs', runningHere: true }],
    });
    for (const name of ['deployed', 'deployment', 'system_status', 'subscriptions_list'] as const) {
      const result = await call(name);
      expect(result.isError, name).toBeFalsy();
      const body = json(result);
      // eslint-disable-next-line security/detect-object-injection -- `name` is one of the literals above
      expect(OPS_TOOL_RESULTS[name].parse(body), name).toEqual(body);
    }
  });

  it('proposes into its proposals customer — its one write — answering no work item text', async () => {
    const unset = await call('work_item_propose', {
      kind: 'request',
      title: 'Switch the fast tier’s fallback',
      description: 'The leaderboard moved.',
      rationale: 'GPT-6-Luna leads.',
      key: 'models/fast-fallback',
    });
    expect(codeOf(unset)).toBe('NO_PROPOSALS_CUSTOMER');

    const system = (await h.systems.list()).find((s) => s.auth0ClientId === 'ops-client');
    if (system === undefined) throw new Error('the ops System');
    await h.systems.update(system.id, { proposesForCustomerId: customerId });
    const proposed = await call('work_item_propose', {
      kind: 'request',
      title: 'Switch the fast tier’s fallback',
      description: 'The leaderboard moved.',
      rationale: 'GPT-6-Luna leads.',
      key: 'models/fast-fallback',
      proposedBy: 'models',
    });
    expect(proposed.isError).toBeFalsy();
    expect(json(proposed)).toMatchObject({ key: 'models/fast-fallback', status: 'pending' });
    expect(json(proposed)).not.toHaveProperty('title');

    const own = await call('work_item_proposals');
    const [listed] = json(own)['proposals'] as Record<string, unknown>[];
    expect(listed).toMatchObject({ key: 'models/fast-fallback', workItemRef: null });
    expect(listed).not.toHaveProperty('title');
    expect(listed).not.toHaveProperty('draft');
    expect(h.workItems.items.size).toBe(0);
  });

  it("reads what is in force on the proposals customer's repositories, each with its project", async () => {
    expect(codeOf(await call('assignments_effective'))).toBe('NO_PROPOSALS_CUSTOMER');

    await proposeIntoCustomer();
    const other = seedOtherCustomer(h);
    const set = await request(h.app).put('/api/activity-assignments').set(PERSON).send({
      activityType: 'developer',
      agentId: TEST_IDS.nullAgentId,
      scopeLevel: 'repository',
      scopeId: TEST_IDS.repositoryId,
    });
    expect(set.status).toBe(200);
    // Named as `agents_list` names it.
    const agent = (
      json(await call('agents_list'))['agents'] as { id: string; name: string }[]
    ).find((a) => a.id === TEST_IDS.nullAgentId)?.name;
    expect(agent).toEqual(expect.any(String));

    const all = await call('assignments_effective');
    expect(all.isError).toBeFalsy();
    const repositories = json(all)['repositories'] as EffectiveRepository[];
    // The customer's own, never another's.
    expect(repositories.map((r) => r.id)).toEqual([TEST_IDS.repositoryId]);
    const [repository] = repositories;
    expect(repository).toMatchObject({
      id: TEST_IDS.repositoryId,
      projectId: TEST_IDS.projectId,
      name: expect.any(String),
    });
    const rows = new Map(repository?.rows.map((row) => [row.activityType, row]));
    expect(rows.get('developer')).toMatchObject({
      agentId: TEST_IDS.nullAgentId,
      agent,
      from: 'repository',
    });
    expect(rows.get('solution_architect')).toMatchObject({
      agentId: TEST_IDS.nullAgentId,
      agent,
      from: 'global',
    });
    expect(JSON.stringify(json(all))).not.toContain(other.repository);

    const one = await call('assignments_effective', { repositoryId: TEST_IDS.repositoryId });
    expect((json(one)['repositories'] as EffectiveRepository[]).map((r) => r.id)).toEqual([
      TEST_IDS.repositoryId,
    ]);
    const explicit = await call('assignments_effective', { customerId });
    expect(explicit.isError, JSON.stringify(json(explicit))).toBeFalsy();
    expect((json(explicit)['repositories'] as EffectiveRepository[]).map((r) => r.id)).toEqual([
      TEST_IDS.repositoryId,
    ]);
    const foreignCustomer = await h.orgDirectory.customerOfRepository(other.repository);
    if (foreignCustomer === null) throw new Error('the other repository has a customer');
    expect(codeOf(await call('assignments_effective', { customerId: foreignCustomer }))).toBe(
      'OUTSIDE_CUSTOMER',
    );
    expect(
      codeOf(
        await call('assignments_effective', {
          customerId: foreignCustomer,
          repositoryId: other.repository,
        }),
      ),
    ).toBe('OUTSIDE_CUSTOMER');

    // Another customer's repository and one Rogo does not know are refused alike.
    expect(codeOf(await call('assignments_effective', { repositoryId: other.repository }))).toBe(
      'OUTSIDE_CUSTOMER',
    );
    expect(codeOf(await call('assignments_effective', { repositoryId: randomUUID() }))).toBe(
      'OUTSIDE_CUSTOMER',
    );
  });
  // ── retro_findings (_plans/retro-findings-tool.md, 4.4) ──

  const OTHER = '00000000-0000-4000-8000-00000000bb01';

  // A finished retrospective of a run whose one attempt started at `startedAt` on `deploySha`,
  // with its findings, written straight into the stores.
  async function retro(
    customer: string,
    findings: { fingerprint: string; target?: FindingTarget }[],
    run: { startedAt?: Date; deploySha?: string; changeRequestId?: string } = {},
  ) {
    const { recordId } = await writeFixtureRecord(rig.records, {
      customerId: customer,
      repositoryId: TEST_IDS.repositoryId,
      attempts: [
        {
          id: randomUUID(),
          activityType: 'developer',
          startedAt: (run.startedAt ?? new Date('2026-10-02T00:00:00Z')).toISOString(),
          deploySha: run.deploySha ?? 'aaaaaaa',
        },
      ],
    });
    const retrospective = await rig.store.create({
      id: randomUUID(),
      changeRequestId: run.changeRequestId ?? randomUUID(),
      customerId: customer,
      repositoryId: TEST_IDS.repositoryId,
      recordId,
      typeId: WORKFLOW_IMPROVEMENT,
      trigger: 'manual',
      requestedBy: { kind: 'person', id: 'ada@example.com' },
      note: null,
      onSnapshot: false,
    });
    if (retrospective === null) throw new Error('created');
    const analysisId = randomUUID();
    await rig.analyses.create({
      id: analysisId,
      asker: { kind: 'service', name: 'run-retrospectives', customerId: customer },
      customerId: customer,
      changeRequestId: retrospective.changeRequestId,
      conversationId: null,
      scopeRequest: { recordIds: [recordId] },
      recordIds: [recordId],
      analyst: 'model',
      checks: null,
      kind: WORKFLOW_IMPROVEMENT,
      question: 'q',
      state: 'running',
    });
    const ids = findings.map(() => randomUUID());
    await rig.analyses.add(
      findings.map((f, at) => ({
        id: ids.at(at) ?? '',
        analysisId,
        recordId,
        source: 'model' as const,
        checkOrKind: WORKFLOW_IMPROVEMENT,
        step: 'developer',
        category: 'failed_attempt',
        target: f.target ?? 'target_documents',
        key: 'max-turns',
        severity: 'major' as const,
        title: 'The developer ran out of turns',
        suggestion: 'Raise the cap for this step',
        fingerprint: f.fingerprint,
        evidence: [{ attempt: 'a1#1' }, { attempt: 'a1#2' }],
      })),
    );
    await rig.analyses.end(analysisId, {
      state: 'answered',
      answerText: 'One step ran out of turns.',
      answer: null,
      evidence: [],
    });
    await rig.store.link(retrospective.id, { checksAnalysisId: null, analysisId });
    return { retrospective, ids };
  }

  // A decision written straight into the store, in the finding's scope.
  async function decided(
    made: Awaited<ReturnType<typeof retro>>,
    at: number,
    fingerprint: string,
    kind: 'accepted' | 'not_now' | 'fixed',
  ) {
    const { retrospective } = made;
    await rig.store.decide({
      id: randomUUID(),
      findingId: made.ids.at(at) ?? '',
      retrospectiveId: retrospective.id,
      ...scopeOf(
        'target_documents',
        retrospective.customerId,
        retrospective.repositoryId,
        fingerprint,
      ),
      decision: kind,
      decidedBy: 'ada@example.com',
      note: null,
      fixedIn: kind === 'fixed' ? 'abc1234' : null,
    });
  }

  const noCustomer: GuardWay = {
    way: 'conversation',
    conversationId: randomUUID(),
    customerId: null,
    model: 'm',
  };
  const pinnedTo = (customer: string, access?: 'full'): GuardWay => ({
    way: 'conversation',
    conversationId: randomUUID(),
    customerId: customer,
    model: 'm',
    ...(access !== undefined && { access }),
  });

  // The tool as a person's model calls it: through the guard, on the registered `rogo-ops` table.
  async function asPerson(
    sub: string,
    way: GuardWay,
    args: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    const toolset = getToolset('rogo-ops');
    const tool = toolset.tools.find((t) => t.name === 'retro_findings');
    if (tool === undefined) throw new Error('retro_findings');
    return (await callGuarded(toolset, tool, args, {
      way,
      callerOf: () => sub,
      book: new PeopleBook(sub),
    })) as Record<string, unknown>;
  }

  type Row = { findingId: string } & Record<string, unknown>;
  const rowsOf = (result: Record<string, unknown>) => result['findings'] as Row[];
  const idsOf = (result: Record<string, unknown>) => rowsOf(result).map((r) => r.findingId);

  function grantsForRetro(): void {
    registerGrants(
      new FakeGrants()
        .grant('op', 'super_admin', '*')
        .grant('viewer', 'viewer', customerId)
        .grant('viewer', 'viewer', OTHER),
    );
  }

  it('retro_findings: every customer’s findings for a rogo.view holder, with the run’s SHAs and CR', async () => {
    grantsForRetro();
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
      'tester',
    );
    const mine = await retro(customerId, [{ fingerprint: 'a'.repeat(64) }], {
      changeRequestId: cr.id,
      deploySha: 'aaaaaaa',
    });
    const theirs = await retro(OTHER, [{ fingerprint: 'a'.repeat(64) }], { deploySha: 'bbbbbbb' });

    const all = await asPerson('op', noCustomer);
    expect(idsOf(all).toSorted((x, y) => x.localeCompare(y))).toEqual(
      [...mine.ids, ...theirs.ids].toSorted((x, y) => x.localeCompare(y)),
    );
    expect(all).toMatchObject({ customerId: null, next: null, truncated: false });
    const row = rowsOf(all).find((r) => r.findingId === mine.ids[0]);
    expect(row).toMatchObject({
      retrospectiveId: mine.retrospective.id,
      typeId: WORKFLOW_IMPROVEMENT,
      changeRequestId: cr.id,
      crNumber: cr.crNumber,
      customerId,
      repositoryId: TEST_IDS.repositoryId,
      rogoShas: ['aaaaaaa'],
      target: 'target_documents',
      severity: 'major',
      key: 'max-turns',
      suggestion: 'Raise the cap for this step',
      evidenceCount: 2,
      decision: null,
      seenInCrs: 1,
      raisedAfterFix: false,
    });
    // One short row: no evidence bodies.
    expect(row).not.toHaveProperty('evidence');
    // A finding of another customer's never counts in this one's recurrence.
    expect(rowsOf(all).find((r) => r.findingId === theirs.ids[0])).toMatchObject({
      rogoShas: ['bbbbbbb'],
      seenInCrs: 1,
      crNumber: null,
    });

    expect(idsOf(await asPerson('op', noCustomer, { customerId: OTHER }))).toEqual(theirs.ids);
    // Without `rogo.view` Rogo-wide, or in a customer's conversation, it is not there.
    expect(await refusedCode(asPerson('viewer', noCustomer))).toBe('FORBIDDEN');
    expect(await refusedCode(asPerson('op', pinnedTo(customerId)))).toBe('FORBIDDEN');
    // A full-access Ask pinned to a customer reads that customer's only.
    const full = await asPerson('op', pinnedTo(customerId, 'full'));
    expect(idsOf(full)).toEqual(mine.ids);
    expect(full['customerId']).toBe(customerId);
    expect(
      await refusedCode(asPerson('op', pinnedTo(customerId, 'full'), { customerId: OTHER })),
    ).toBe('OUTSIDE_CUSTOMER');
  });

  it('retro_findings: its rows keep their shape, without what the improvement suggestions read', async () => {
    grantsForRetro();
    const mine = await retro(customerId, [{ fingerprint: 'a'.repeat(64) }]);
    const row = rowsOf(await asPerson('op', noCustomer)).find((r) => r.findingId === mine.ids[0]);
    expect(Object.keys(row ?? {}).toSorted((x, y) => x.localeCompare(y))).toEqual(
      [
        'findingId',
        'retrospectiveId',
        'typeId',
        'changeRequestId',
        'crNumber',
        'customerId',
        'repositoryId',
        'createdAt',
        'rogoShas',
        'category',
        'target',
        'severity',
        'step',
        'key',
        'title',
        'suggestion',
        'evidenceCount',
        'decision',
        'fixedIn',
        'scopeDecision',
        'scopeFixedIn',
        'scopeFixedAt',
        'workItemRef',
        'scopeWorkItemRef',
        'seenInCrs',
        'raisedAfterFix',
      ].toSorted((x, y) => x.localeCompare(y)),
    );
  });

  it('retro_findings: an operations System is refused', async () => {
    await retro(customerId, [{ fingerprint: 'a'.repeat(64) }]);
    expect(codeOf(await call('retro_findings'))).toBe('SYSTEMS_NOT_ALLOWED');
  });

  it('retro_findings: open leaves decided scopes out and keeps a fix that did not hold; limit, window and cursor', async () => {
    grantsForRetro();
    const [fp1, fp2, fp3, fp4] = ['1', '2', '3', '4'].map((c) => c.repeat(64));
    const decidedOnes = await retro(customerId, [
      { fingerprint: fp1 ?? '' },
      { fingerprint: fp2 ?? '' },
      { fingerprint: fp3 ?? '' },
    ]);
    await decided(decidedOnes, 0, fp1 ?? '', 'accepted');
    await decided(decidedOnes, 1, fp2 ?? '', 'not_now');
    await decided(decidedOnes, 2, fp3 ?? '', 'fixed');
    const plain = await retro(customerId, [{ fingerprint: fp4 ?? '' }, { fingerprint: fp4 ?? '' }]);
    // A run after the fix raises it again; the scope's accept and "not now" close later ones.
    const raised = await retro(customerId, [{ fingerprint: fp3 ?? '' }], {
      startedAt: new Date(Date.now() + 60_000),
    });
    const closed = await retro(customerId, [
      { fingerprint: fp1 ?? '' },
      { fingerprint: fp2 ?? '' },
    ]);
    // The pre-fix build, looked back on after the fix: written last, so newest — and left out.
    const stale = await retro(
      customerId,
      [{ fingerprint: fp3 ?? '' }, { fingerprint: fp3 ?? '' }],
      {
        startedAt: new Date('2026-10-01T00:00:00Z'),
      },
    );

    const open = await asPerson('op', noCustomer);
    expect(idsOf(open).toSorted((x, y) => x.localeCompare(y))).toEqual(
      [...plain.ids, ...raised.ids].toSorted((x, y) => x.localeCompare(y)),
    );
    expect(rowsOf(open).find((r) => r.findingId === raised.ids[0])).toMatchObject({
      raisedAfterFix: true,
      scopeDecision: 'fixed',
      scopeFixedIn: 'abc1234',
    });
    const everything = await asPerson('op', noCustomer, { open: false });
    expect(idsOf(everything).toSorted((x, y) => x.localeCompare(y))).toEqual(
      [...decidedOnes.ids, ...plain.ids, ...raised.ids, ...closed.ids, ...stale.ids].toSorted(
        (x, y) => x.localeCompare(y),
      ),
    );
    expect(rowsOf(everything).find((r) => r.findingId === decidedOnes.ids[2])).toMatchObject({
      decision: 'fixed',
      fixedIn: 'abc1234',
    });

    // `limit` open rows come back though the newest findings are closed ones.
    const two = await asPerson('op', noCustomer, { limit: 2 });
    expect(rowsOf(two)).toHaveLength(2);
    expect(two['next']).toEqual(expect.any(String));
    // Page by page with `next`: every open row once, in the same order.
    const walked: string[] = [];
    let next: unknown;
    for (let page = 0; page < 10; page += 1) {
      const result = await asPerson('op', noCustomer, {
        limit: 1,
        ...(typeof next === 'string' && { after: next }),
      });
      walked.push(...idsOf(result));
      next = result['next'];
      if (next === null) break;
    }
    expect(walked).toEqual(idsOf(open));
    expect(await refusedCode(asPerson('op', noCustomer, { after: 'not-a-cursor' }))).toBe(
      'VALIDATION_FAILED',
    );
    // The window.
    expect(idsOf(await asPerson('op', noCustomer, { until: '2026-01-01T00:00:00Z' }))).toEqual([]);
    expect(await refusedCode(asPerson('op', noCustomer, { target: 'rogo_everything' }))).toBe(
      'VALIDATION_FAILED',
    );
  });

  // ── improvement suggestions (_plans/tech-debt-from-retros/top-improvements-tool.md, 7.2) ──

  function suggestions(): void {
    registerImprovementSuggestionService(
      new ImprovementSuggestionService({
        store: new InMemoryImprovementSuggestionStore(),
        retrospectives: rig.service,
        analysis: rig.analysis,
        rogoRepository: () => Promise.resolve(null),
        logger: pino({ level: 'silent' }),
        sleep: () => Promise.resolve(),
      }),
    );
  }

  async function asPersonTool(
    name: string,
    sub: string,
    way: GuardWay,
    args: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    const toolset = getToolset('rogo-ops');
    const tool = toolset.tools.find((t) => t.name === name);
    if (tool === undefined) throw new Error(name);
    return (await callGuarded(toolset, tool, args, {
      way,
      callerOf: () => sub,
      book: new PeopleBook(sub),
    })) as Record<string, unknown>;
  }

  it('improvements: a rogo.view holder starts a run, reads it and its history; others are refused', async () => {
    grantsForRetro();
    suggestions();
    await retro(customerId, [{ fingerprint: 'a'.repeat(64) }]);
    await retro(OTHER, [{ fingerprint: 'b'.repeat(64) }]);

    // The start is a card-less act: a full-access Ask's (or an editor's), never a run conversation's.
    const fullAcross: GuardWay = { ...noCustomer, access: 'full' };
    expect(await refusedCode(asPersonTool('improvements_suggest', 'op', noCustomer))).toBe(
      'FORBIDDEN',
    );
    const started = await asPersonTool('improvements_suggest', 'op', fullAcross, { n: 2 });
    expect(started).toMatchObject({
      created: true,
      customerId: null,
      params: { n: 2 },
      candidates: { given: 2, counted: 0 },
      says: expect.stringMatching(/improvements_read/),
    });
    expect(rig.launched).toEqual([started['analysisId']]);
    const again = await asPersonTool('improvements_suggest', 'op', fullAcross);
    expect(again).toMatchObject({ id: started['id'], created: false });

    const read = await asPersonTool('improvements_read', 'op', noCustomer);
    expect(read).toMatchObject({
      id: started['id'],
      state: 'queued',
      candidates: { given: 2, counted: 0 },
      top: [],
    });
    const history = await asPersonTool('improvements_history', 'op', noCustomer);
    expect(history['runs']).toEqual([expect.objectContaining({ id: started['id'], n: 2 })]);

    // Without `rogo.view` Rogo-wide, or in a confined conversation of a customer, none is there.
    expect(await refusedCode(asPersonTool('improvements_suggest', 'viewer', fullAcross))).toBe(
      'FORBIDDEN',
    );
    expect(await refusedCode(asPersonTool('improvements_read', 'viewer', noCustomer))).toBe(
      'FORBIDDEN',
    );
    expect(await refusedCode(asPersonTool('improvements_read', 'op', pinnedTo(customerId)))).toBe(
      'FORBIDDEN',
    );
  });

  it('improvements: a full-access Ask pinned to a customer starts and reads that customer’s only', async () => {
    grantsForRetro();
    suggestions();
    await retro(customerId, [{ fingerprint: 'a'.repeat(64) }]);
    await retro(OTHER, [{ fingerprint: 'b'.repeat(64) }]);
    const across = await asPersonTool('improvements_suggest', 'op', {
      ...noCustomer,
      access: 'full',
    });
    const full = pinnedTo(customerId, 'full');
    const mine = await asPersonTool('improvements_suggest', 'op', full);
    expect(mine).toMatchObject({ created: true, customerId, candidates: { given: 1 } });
    expect(await asPersonTool('improvements_read', 'op', full)).toMatchObject({ id: mine['id'] });
    expect(
      await refusedCode(asPersonTool('improvements_read', 'op', full, { id: across['id'] })),
    ).toBe('OUTSIDE_CUSTOMER');
    expect(
      await refusedCode(asPersonTool('improvements_suggest', 'op', full, { customerId: OTHER })),
    ).toBe('OUTSIDE_CUSTOMER');
    expect(
      ((await asPersonTool('improvements_history', 'op', full))['runs'] as unknown[]).length,
    ).toBe(1);
  });

  it('improvements: an operations System is refused on /api/mcp/ops', async () => {
    suggestions();
    for (const name of ['improvements_suggest', 'improvements_read', 'improvements_history']) {
      expect(codeOf(await call(name))).toBe('SYSTEMS_NOT_ALLOWED');
    }
  });
});
