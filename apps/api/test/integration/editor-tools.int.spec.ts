import {
  installProjectedInputUpdates,
  installProjectedScenario,
  projectedInputsOf,
} from '../_helpers/cr-state-controls.js';
// The editor way in over MCP, against the fakes (_plans/mvp-rework/14-skills-for-my-sessions.md, 3.3):
// `POST /api/agent-tools/mcp` serves a person — never a System — every catalog tool their grants
// reach, reads and acts, each call checked again by 12's guard and run as the person through their
// editor (`via:editor:<client>:<sub>`); an act is requested and immediately approved by that person.

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import pino from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAgentService } from '../../src/agent-execution/core/ports/AgentService.port.js';
import { registerConversationPurpose } from '../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import { getConversationStore } from '../../src/agent-execution/core/ports/ConversationStore.port.js';
import { getConversations } from '../../src/agent-execution/core/ports/Conversations.port.js';
import type { FakeCrTiming } from '../../src/change-requests/core/timing/__fakes__/FakeCrTiming.js';
import { getCrTiming } from '../../src/change-requests/core/timing/CrTiming.port.js';
import { pendingApprovals } from '../../src/change-requests/features/agent-interface/approval-tools.js';
import { getLogger } from '../../src/logger.js';
import { EveryoneGrants } from '../../src/organization/core/grants/EveryoneGrants.js';
import { FakeGrants } from '../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { getGrants, registerGrants } from '../../src/organization/core/ports/Grants.port.js';
import { DevGrants } from '../../src/organization/infrastructure/data/dev/DevGrants.js';
import type { ApprovalSubject } from '../../src/platform/core/agent-approvals/ApprovalRequests.port.js';
import { approvalRequesterSub } from '../../src/platform/core/agent-approvals/ApprovalService.js';
import type { CatalogTool, Toolset } from '../../src/platform/core/agent-toolsets/Toolsets.port.js';
import { toolsets } from '../../src/platform/core/agent-toolsets/Toolsets.port.js';
import { checkEditorTools } from '../../src/platform/features/agent-interface/editor.routes.js';
import { editorCandidates } from '../../src/platform/features/agent-interface/editor-tools.js';
import { buildRunConversationPurpose } from '../../src/run-insights/core/run-analysis/conversations/purpose.js';
import { RunConversations } from '../../src/run-insights/core/run-analysis/conversations/RunConversations.js';
import { InMemoryConversationStore } from '../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryConversationStore.js';
import type { RunCheckouts } from '../../src/run-insights/core/run-analysis/ports/RunCheckouts.port.js';
import { COST } from '../../src/run-insights/core/run-retrospectives/types/cost.js';
import { Viewer } from '../../src/shared/core/domain/access-scope.js';
import type { RoleGrant } from '../../src/shared/core/domain/permission.js';
import { writeFixtureRecord } from '../_helpers/run-records.js';
import {
  type RetrospectivesRig,
  resetRetrospectivesRig,
  retrospectivesRig,
} from '../_helpers/run-retrospectives.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const PATH = '/api/agent-tools/mcp';
const ADA = 'ada@example.com';

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

function json(result: ToolResult): Record<string, unknown> {
  const [part] = result.content;
  return JSON.parse(part?.text ?? '{}') as Record<string, unknown>;
}

function codeOf(result: ToolResult): string | undefined {
  return (json(result)['error'] as { code?: string } | undefined)?.code;
}

// Every name the registered catalog offers a person, sorted.
const offeredNames = (): string[] =>
  editorCandidates(toolsets())
    .map(({ tool }) => tool.name)
    .toSorted((a, b) => a.localeCompare(b));
const PROVIDER_TOOLS = new Set(['providers_list', 'provider_models', 'provider_history']);

// Every `agent_trace.access` and `editor_tools.call` line the api logs, read off a spy on the one
// base logger `getLogger()` returns — no module mock, so the file shares the `default` project's
// imports.
const spyOnInfo = () => vi.spyOn(getLogger(), 'info');
let infoSpy: ReturnType<typeof spyOnInfo>;
const logged = (): { message: string; fields: Record<string, unknown> }[] =>
  infoSpy.mock.calls.flatMap((args) => {
    const [fields, message] = args as unknown as [Record<string, unknown>, string | undefined];
    return message === 'agent_trace.access' || message === 'editor_tools.call'
      ? [{ message, fields }]
      : [];
  });

const fakeTool = (name: string): CatalogTool => ({
  name,
  description: name,
  inputShape: {},
  effect: 'read',
  card: false,
  callers: 'any',
  run: () => Promise.resolve({}),
});

const fakeToolset = (id: Toolset['id'], names: string[]): Toolset => ({
  id,
  tools: names.map((name) => fakeTool(name)),
  errorOf: () => ({ code: 'INTERNAL', status: 500, message: 'x' }),
});

describe('the editor way in', () => {
  let h: TestHarness;
  const clients: Client[] = [];
  const grantDirectories: string[] = [];

  async function devGrants(sub: string, grants: readonly RoleGrant[]) {
    const directory = await mkdtemp(path.join(tmpdir(), 'rogo-editor-grants-'));
    grantDirectories.push(directory);
    const file = path.join(directory, 'grants.json');
    const write = (rows: readonly RoleGrant[]) =>
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the spec's own temporary grants file.
      writeFile(file, JSON.stringify({ [sub]: rows }));
    await write(grants);
    vi.stubEnv('ROGO_DEV_GRANTS_FILE', file);
    // The actual adapter selected by ROGO_DEV_GRANTS_FILE in the composition root, reading each call.
    registerGrants(new DevGrants(file, new EveryoneGrants()));
    return write;
  }

  function foreignOrganization() {
    const customer = h.store.customers.get(TEST_IDS.customerId);
    const product = h.store.products.get(TEST_IDS.productId);
    const project = h.store.projects.get(TEST_IDS.projectId);
    const repository = h.store.repositories.get(TEST_IDS.repositoryId);
    if (!customer || !product || !project || !repository) throw new Error('seeded organization');
    const customerId = randomUUID();
    const productId = randomUUID();
    const projectId = randomUUID();
    const repositoryId = randomUUID();
    h.store.customers.set(customerId, { ...customer, id: customerId });
    h.store.products.set(productId, { ...product, id: productId, customerId });
    h.store.projects.set(projectId, { ...project, id: projectId, productId });
    h.store.repositories.set(repositoryId, { ...repository, id: repositoryId, projectId });
    return { customerId, projectId, repositoryId };
  }

  async function approval(
    requestedBy: string,
    subject: ApprovalSubject,
    options: { at?: Date; expiresAt?: Date } = {},
  ) {
    const id = randomUUID();
    const { request: stored } = await h.approvals.createOrFindPending({
      id,
      subject,
      tool: 'cancel_cr',
      args: subject.kind === 'change_request' ? { changeRequestId: subject.id } : {},
      facts: {},
      reason: 'An owned request fixture',
      requestedBy,
      requestedBySub: approvalRequesterSub(requestedBy),
      dedupeKey: id,
      expiresAt: options.expiresAt ?? new Date(Date.now() + 60_000),
      at: options.at ?? new Date(),
    });
    return stored;
  }

  async function recordedRun(): Promise<{
    rig: RetrospectivesRig;
    crId: string;
    recordId: string;
  }> {
    const cr = await seedChangeRequest(h, { status: 'failed' });
    const host = h.intake.sessions;
    const agent = [...h.store.agents.values()].find((row) => row.mode === 'auto_session');
    if (agent === undefined) throw new Error('missing seeded hosted agent');
    const checkouts: RunCheckouts = {
      prepare: (id) => Promise.resolve({ root: `/tmp/rogo-editor-run-analysis/${id}`, dirs: [] }),
      release: () => Promise.resolve(),
      lookOnlyCopy: () => {
        throw new Error('a hosted session never takes a writable copy');
      },
      files: () => Promise.resolve(null),
      diff: () => Promise.resolve(''),
      sweep: () => Promise.resolve([]),
    };
    const rig = retrospectivesRig({
      conversations: ({ records, analyses }) => {
        const conversations = new RunConversations({
          base: getConversations,
          rows: getConversationStore,
          conversations: new InMemoryConversationStore(),
          analyses,
          host: () => host,
          reads: () => ({
            reader: records,
            catalog: records,
            findings: analyses,
            analyses,
            checkouts,
            files: (repositoryId, sha) => checkouts.files(repositoryId, sha),
          }),
          checkouts,
          agentFor: () => Promise.resolve(agent.id),
          agentOf: (id) => getAgentService().findById(id),
          readBudget: 100_000,
          logger: pino({ level: 'silent' }),
        });
        registerConversationPurpose(buildRunConversationPurpose(conversations, () => host));
        return conversations;
      },
    });
    const { recordId } = await writeFixtureRecord(rig.records, {
      crId: cr.id,
      customerId: TEST_IDS.customerId,
      repositoryId: TEST_IDS.repositoryId,
      crStatus: 'failed',
      attempts: [{ id: 'a1', activityType: 'developer' }],
    });
    return { rig, crId: cr.id, recordId };
  }

  async function finishedFinding(): Promise<{
    rig: RetrospectivesRig;
    retrospectiveId: string;
    findingId: string;
  }> {
    const { rig, crId } = await recordedRun();
    const retrospective = await rig.service.request(
      crId,
      COST,
      { kind: 'person', id: ADA },
      'manual',
    );
    const analysisId = retrospective.analysisId;
    if (analysisId === null) throw new Error('retrospective did not start');
    const findingId = randomUUID();
    await rig.analyses.add([
      {
        id: findingId,
        analysisId,
        recordId: retrospective.recordId,
        source: 'model',
        checkOrKind: COST,
        step: 'developer',
        category: 'failed_attempt',
        target: 'target_documents',
        key: 'max-turns',
        severity: 'major',
        title: 'Raise the developer turn cap',
        suggestion: 'The cap stopped the attempt.',
        fingerprint: 'c'.repeat(64),
        evidence: [{ attempt: 'a1#1' }],
      },
    ]);
    await rig.analyses.end(analysisId, {
      state: 'answered',
      answerText: 'The cap stopped the attempt.',
      answer: null,
      evidence: [],
    });
    return { rig, retrospectiveId: retrospective.id, findingId };
  }

  async function connect(user: string, client = 'claude_code'): Promise<Client> {
    if (!h.app.listening) await once(h.app, 'listening');
    const { port } = h.app.address() as AddressInfo;
    const mcp = new Client({ name: 'spec', version: '0' });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(port)}${PATH}`),
      { requestInit: { headers: { 'x-test-user': user, 'x-rogo-client': client } } },
    );
    // The SDK's own transport against its own `Transport` type does not pass
    // `exactOptionalPropertyTypes`; the cast is on the SDK, not on our shapes.
    await mcp.connect(transport as unknown as Parameters<Client['connect']>[0]);
    clients.push(mcp);
    return mcp;
  }

  const listed = async (mcp: Client): Promise<string[]> =>
    (await mcp.listTools()).tools.map((t) => t.name).toSorted((a, b) => a.localeCompare(b));

  const call = async (
    mcp: Client,
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<ToolResult> => (await mcp.callTool({ name, arguments: args })) as ToolResult;

  const post = (headers: Record<string, string>) =>
    request(h.app)
      .post(PATH)
      .set({ ...headers, accept: 'application/json, text/event-stream' })
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });

  beforeEach(async () => {
    h = buildTestApp();
    installProjectedInputUpdates(h.store);
    installProjectedInputUpdates(h.store);
    infoSpy = spyOnInfo();
    await h.systems.add({
      name: 'Rogo ops bots',
      auth0ClientId: 'ops-client',
      customerId: null,
      createdBy: 'ops',
    });
  });

  afterEach(async () => {
    for (const mcp of clients.splice(0)) await mcp.close();
    for (const directory of grantDirectories.splice(0)) {
      await rm(directory, { recursive: true, force: true });
    }
    vi.unstubAllEnvs();
    infoSpy.mockRestore();
    resetRetrospectivesRig();
    resetAllPorts();
  });

  it.each([
    'claude_code',
  ] as const)('%s lists every unique catalog tool to a person who holds everything', async (client) => {
    // Today's grants (`EveryoneGrants`): every signed-in person holds every permission.
    const mcp = await connect(ADA, client);
    const listedNames = await listed(mcp);
    expect(listedNames).toEqual(offeredNames());
    expect(listedNames).toEqual(
      [
        ...new Set(toolsets().flatMap((toolset) => toolset.tools.map((tool) => tool.name))),
      ].toSorted((a, b) => a.localeCompare(b)),
    );
    expect(new Set(listedNames).size).toBe(listedNames.length);
    // Reads and acts.
    for (const name of [
      'explain_cr',
      'retry_step',
      'cancel_cr',
      'intake_create',
      'mark_done',
      'work_item_create',
      'run_ask',
      'retro_run',
      'retro_follow_up',
      'finding_decide',
      'finding_propose',
      'work_item_propose',
      'work_item_proposals',
      'pending_approvals',
      'withdraw_request',
      'recent_signals',
      'recent_work_signals',
      'assignments_effective',
    ]) {
      expect(listedNames).toContain(name);
    }
  });

  it.each([
    'claude_code',
    'codex',
  ] as const)('%s owns requests across clients, conversations and raw subjects containing colon and pipe', async (client) => {
    const sub = 'auth0|ada:tenant:operator';
    const cr = await seedChangeRequest(h);
    const requesters = [
      sub,
      `via:editor:claude_code:${sub}`,
      `via:editor:codex:${sub}`,
      `via:${randomUUID()}:${sub}`,
      `via:${randomUUID()}:${sub}`,
    ];
    const owned = [];
    for (const requester of requesters) {
      owned.push(await approval(requester, { kind: 'change_request', id: cr.id }));
    }
    const other = await approval(`via:editor:codex:${sub}:another`, {
      kind: 'change_request',
      id: cr.id,
    });
    await devGrants(sub, [
      { role: 'engineer', place: { kind: 'customer', id: TEST_IDS.customerId } },
    ]);
    const mcp = await connect(sub, client);
    const pending = json(await call(mcp, 'pending_approvals')) as { requests: { id: string }[] };
    expect(pending.requests.map((row) => row.id).toSorted((a, b) => a.localeCompare(b))).toEqual(
      owned.map((row) => row.id).toSorted((a, b) => a.localeCompare(b)),
    );
    const unchanged = await h.approvals.byId(other.id);
    expect(codeOf(await call(mcp, 'withdraw_request', { requestId: other.id }))).toBe('NOT_FOUND');
    expect(await h.approvals.byId(other.id)).toEqual(unchanged);
    for (const row of owned) {
      const result = await call(mcp, 'withdraw_request', { requestId: row.id });
      expect(result.isError, JSON.stringify(json(result))).toBeFalsy();
      expect(json(result)).toMatchObject({
        changed: true,
        request: { id: row.id, status: 'withdrawn', decidedBy: 'you' },
      });
      expect(await h.approvals.byId(row.id)).toMatchObject({
        status: 'withdrawn',
        requestedBy: row.requestedBy,
        decidedBy: sub,
      });
    }
    expect(h.store.changeRequests.get(cr.id)?.status).toBe('draft');
  });

  it.each([
    'claude_code',
  ] as const)('%s resolves work-item approval subjects before listing and withdrawing', async (client) => {
    const sub = 'auth0|work:operator';
    const foreign = foreignOrganization();
    const mcp = await connect(sub, client);
    const created = [];
    for (const [customerId, projectId] of [
      [TEST_IDS.customerId, TEST_IDS.projectId],
      [foreign.customerId, foreign.projectId],
    ] as const) {
      const result = await call(mcp, 'work_item_create', {
        kind: 'request',
        title: 'Approval subject fixture',
        description: 'Withdrawing never changes the subject.',
        customerId,
        projectIds: [projectId],
      });
      expect(result.isError, JSON.stringify(json(result))).toBeFalsy();
      created.push(String(json(result)['id']));
    }
    const owned = await approval(`via:${randomUUID()}:${sub}`, {
      kind: 'work_item',
      id: created[0] ?? '',
    });
    const inaccessible = await approval(
      `via:editor:codex:${sub}`,
      { kind: 'work_item', id: created[1] ?? '' },
      { expiresAt: new Date(Date.now() - 60_000) },
    );
    await devGrants(sub, [
      { role: 'engineer', place: { kind: 'customer', id: TEST_IDS.customerId } },
    ]);
    const subjects = structuredClone([...h.workItems.items]);
    const pending = json(await call(mcp, 'pending_approvals')) as { requests: { id: string }[] };
    expect(pending.requests.map((row) => row.id)).toEqual([owned.id]);
    const snapshot = await h.approvals.list({ limit: 200 });
    expect(codeOf(await call(mcp, 'withdraw_request', { requestId: inaccessible.id }))).toBe(
      'NOT_FOUND',
    );
    expect(await h.approvals.list({ limit: 200 })).toEqual(snapshot);
    expect(json(await call(mcp, 'withdraw_request', { requestId: owned.id }))).toMatchObject({
      changed: true,
    });
    expect(await h.approvals.byId(owned.id)).toMatchObject({ status: 'withdrawn', decidedBy: sub });
    expect([...h.workItems.items]).toEqual(subjects);
  });

  it.each([
    'claude_code',
  ] as const)('%s checks current customer grants before reading or withdrawing an owned expired request', async (client) => {
    const sub = 'auth0|scoped:editor';
    const cr = await seedChangeRequest(h);
    const foreign = foreignOrganization();
    const foreignCr = await seedChangeRequest(h, { repositoryId: foreign.repositoryId });
    const own = await approval(`via:${randomUUID()}:${sub}`, { kind: 'change_request', id: cr.id });
    const inaccessible = await approval(
      `via:editor:claude_code:${sub}`,
      { kind: 'change_request', id: foreignCr.id },
      { expiresAt: new Date(Date.now() - 60_000) },
    );
    const missing = await approval(sub, { kind: 'change_request', id: randomUUID() });
    const write = await devGrants(sub, [
      { role: 'engineer', place: { kind: 'customer', id: TEST_IDS.customerId } },
    ]);
    const mcp = await connect(sub, client);
    const snapshot = await h.approvals.list({ limit: 200 });
    const pending = json(await call(mcp, 'pending_approvals')) as { requests: { id: string }[] };
    expect(pending.requests.map((row) => row.id)).toEqual([own.id]);
    for (const requestId of [inaccessible.id, missing.id]) {
      expect(codeOf(await call(mcp, 'withdraw_request', { requestId }))).toBe('NOT_FOUND');
      expect(await h.approvals.list({ limit: 200 })).toEqual(snapshot);
    }
    // Keep the named entry: deleting it would fall through to EveryoneGrants.
    await write([]);
    await expect(listed(mcp)).rejects.toMatchObject({ code: 403 });
    await expect(call(mcp, 'withdraw_request', { requestId: own.id })).rejects.toMatchObject({
      code: 403,
    });
    expect(await h.approvals.list({ limit: 200 })).toEqual(snapshot);
    expect(h.store.changeRequests.get(cr.id)?.status).toBe('draft');
    expect(h.store.changeRequests.get(foreignCr.id)?.status).toBe('draft');
  });

  it.each([
    'claude_code',
  ] as const)('%s fills the visible approval limit beyond a whole inaccessible page and pins conversation reads', async (client) => {
    const sub = 'auth0|pages:operator';
    const cr = await seedChangeRequest(h);
    const foreign = foreignOrganization();
    const foreignCr = await seedChangeRequest(h, { repositoryId: foreign.repositoryId });
    const visible = await approval(
      `via:editor:codex:${sub}`,
      { kind: 'change_request', id: cr.id },
      { at: new Date(Date.now() - 120_000) },
    );
    const newer = new Date(Date.now() - 10_000);
    for (let index = 0; index < 55; index += 1) {
      await approval(
        `via:${randomUUID()}:${sub}`,
        { kind: 'change_request', id: foreignCr.id },
        { at: newer },
      );
    }
    await approval('auth0|other:operator', { kind: 'change_request', id: cr.id });
    const write = await devGrants(sub, [
      { role: 'viewer', place: { kind: 'customer', id: TEST_IDS.customerId } },
    ]);
    const mcp = await connect(sub, client);
    const snapshot = await h.approvals.list({ limit: 200 });
    const pending = json(await call(mcp, 'pending_approvals', { limit: 1 })) as {
      requests: { id: string }[];
    };
    expect(pending.requests.map((row) => row.id)).toEqual([visible.id]);
    await write([
      { role: 'viewer', place: { kind: 'customer', id: TEST_IDS.customerId } },
      { role: 'viewer', place: { kind: 'customer', id: foreign.customerId } },
    ]);
    const pinned = await pendingApprovals(
      {
        kind: 'person_via_model',
        way: 'conversation',
        sub,
        conversationId: randomUUID(),
        model: 'test',
        customerId: TEST_IDS.customerId,
      },
      { status: ['pending'], limit: 1 },
      Viewer.person(sub, await getGrants().read(sub)),
    );
    expect(pinned.requests.map((row) => row.id)).toEqual([visible.id]);
    expect(await h.approvals.list({ limit: 200 })).toEqual(snapshot);
  });

  it.each([
    'claude_code',
  ] as const)('%s scopes signals and effective assignments to file-backed grants and immediately honors revocation', async (client) => {
    const sub = 'auth0|signal:viewer';
    const foreign = foreignOrganization();
    const ours = await seedChangeRequest(h);
    const theirs = await seedChangeRequest(h, { repositoryId: foreign.repositoryId });
    for (const [customerId, crId] of [
      [TEST_IDS.customerId, ours.id],
      [foreign.customerId, theirs.id],
    ] as const) {
      const id = randomUUID();
      await h.signalOutbox.write({
        id,
        type: 'cr.signal.failed',
        subject: { kind: 'change_request', id: crId },
        changeRequestId: crId,
        customerId,
        causeKey: id,
        at: new Date(),
        data: {
          signalId: id,
          changeRequestId: crId,
          customerId,
          state: 'stuck',
          causeKind: null,
          causeKey: null,
          suggestedTool: 'retry_step',
          approvalRequestId: null,
          approveUrl: null,
          outcome: null,
          prUrl: null,
        },
      });
      const workId = randomUUID();
      const signalId = randomUUID();
      await h.signalOutbox.write({
        id: signalId,
        type: 'work.signal.ready_to_close',
        subject: { kind: 'work_item', id: workId },
        changeRequestId: null,
        customerId,
        causeKey: signalId,
        at: new Date(),
        data: {
          signalId,
          customerId,
          causeKey: signalId,
          workItemId: workId,
          workItemNumber: 'R-1',
          state: 'in_progress',
          approvalRequestId: null,
          approveUrl: null,
          changeRequestId: null,
          suggestedTool: 'mark_done',
          changeRequestCount: 1,
          uncoveredCount: 0,
        },
      });
    }
    const write = await devGrants(sub, [
      { role: 'viewer', place: { kind: 'customer', id: TEST_IDS.customerId } },
    ]);
    const mcp = await connect(sub, client);
    const snapshot = structuredClone(h.signalOutbox.rows);
    const requests = await h.approvals.list({ limit: 200 });
    for (const name of ['recent_signals', 'recent_work_signals']) {
      const result = await call(mcp, name, { customerId: TEST_IDS.customerId });
      expect(result.isError, JSON.stringify(json(result))).toBeFalsy();
      expect(json(result)).toMatchObject({
        signals: [expect.objectContaining({ customerId: TEST_IDS.customerId })],
      });
      expect(codeOf(await call(mcp, name, { customerId: foreign.customerId }))).toBe('NOT_FOUND');
    }
    const assignments = await call(mcp, 'assignments_effective', {
      customerId: TEST_IDS.customerId,
      repositoryId: TEST_IDS.repositoryId,
    });
    expect(assignments.isError, JSON.stringify(json(assignments))).toBeFalsy();
    expect(json(assignments)).toMatchObject({
      repositories: [expect.objectContaining({ id: TEST_IDS.repositoryId })],
    });
    expect(
      codeOf(await call(mcp, 'assignments_effective', { customerId: foreign.customerId })),
    ).toBe('NOT_FOUND');
    expect(
      codeOf(
        await call(mcp, 'assignments_effective', {
          customerId: TEST_IDS.customerId,
          repositoryId: foreign.repositoryId,
        }),
      ),
    ).toBe('NOT_FOUND');
    expect(
      codeOf(
        await call(mcp, 'recent_signals', {
          customerId: TEST_IDS.customerId,
          changeRequestId: theirs.id,
        }),
      ),
    ).toBe('NOT_FOUND');
    await write([]);
    await expect(listed(mcp)).rejects.toMatchObject({ code: 403 });
    for (const name of ['recent_signals', 'recent_work_signals', 'assignments_effective']) {
      await expect(call(mcp, name, { customerId: TEST_IDS.customerId })).rejects.toMatchObject({
        code: 403,
      });
    }
    expect(h.signalOutbox.rows).toEqual(snapshot);
    expect(await h.approvals.list({ limit: 200 })).toEqual(requests);
    expect(h.workItems.items.size).toBe(0);
  });

  it('offers the provider tools only with rogo.admin', async () => {
    const grants = new FakeGrants()
      .grant('viewer@example.com', 'engineer', TEST_IDS.customerId)
      .grant('root@example.com', 'super_admin', '*');
    registerGrants(grants);
    const engineer = await listed(await connect('viewer@example.com'));
    expect(engineer.filter((name) => PROVIDER_TOOLS.has(name))).toEqual([]);
    // Rogo-wide facts need `rogo.view`, which no customer role holds.
    expect(engineer).not.toContain('deployed');
    expect(engineer).toContain('explain_cr');
    expect(engineer).toContain('find_cr');
    const root = await listed(await connect('root@example.com'));
    expect(root).toEqual(offeredNames());
  });

  // _plans/tech-debt-from-retros/top-improvements-tool.md, 7.3 — an editor's `rogo-ops` holds the
  // improvement suggestions, the start included, with `rogo.view` Rogo-wide.
  it('offers the improvement suggestions, their start included, only with rogo.view Rogo-wide', async () => {
    registerGrants(
      new FakeGrants()
        .grant('viewer@example.com', 'engineer', TEST_IDS.customerId)
        .grant('root@example.com', 'super_admin', '*'),
    );
    const names = ['improvements_suggest', 'improvements_read', 'improvements_history'];
    const root = await listed(await connect('root@example.com'));
    expect(names.filter((name) => root.includes(name))).toEqual(names);
    const engineer = await listed(await connect('viewer@example.com'));
    expect(names.filter((name) => engineer.includes(name))).toEqual([]);
  });

  it.each([
    'claude_code',
  ] as const)('%s creates a Request as the person in the named customer and project', async (client) => {
    const created = await call(await connect(ADA, client), 'work_item_create', {
      kind: 'request',
      title: 'A Request from my editor',
      description: 'Keep the person as its author.',
      customerId: TEST_IDS.customerId,
      projectIds: [TEST_IDS.projectId],
    });
    expect(created.isError, JSON.stringify(json(created))).toBeFalsy();
    const item = json(created);
    expect(item).toMatchObject({
      kind: 'request',
      displayNumber: expect.stringMatching(/^RQ-\d+$/),
    });
    expect(h.workItems.items.get(String(item['id']))).toMatchObject({
      customerId: TEST_IDS.customerId,
      projectIds: [TEST_IDS.projectId],
      createdBy: { kind: 'person', sub: ADA },
    });
    const listed = await request(h.app)
      .get('/api/work-items')
      .set({ 'x-test-user': ADA })
      .query({ customerId: TEST_IDS.customerId });
    expect(listed.status).toBe(200);
    expect(listed.body.data).toEqual([
      expect.objectContaining({
        id: item['id'],
        displayNumber: item['displayNumber'],
        kind: 'request',
        createdBy: { kind: 'person', name: ADA },
      }),
    ]);
  });

  // Phase 1.3 (_plans/work-item-kind-fields.md): through the editor's MCP and the act it runs, a
  // field the kind does not take is kept in the description under "Other fields".
  it.each([
    { kind: 'bug', fields: { expected: 'It loads.' }, other: { foundIn: 'CR-7' } },
    { kind: 'request', fields: {}, other: { severity: 'high' } },
    { kind: 'tech_debt', fields: { cost: 'Slow builds' }, other: { expected: 'Fast builds' } },
    { kind: 'request', fields: {}, other: { reporter: 'someone@example.com' } },
  ])('keeps a $kind’s $other under "Other fields" through the editor', async (c) => {
    const [[field, value]] = Object.entries(c.other) as [[string, string]];
    const description = 'Filed from my editor.';
    const created = await call(await connect(ADA), 'work_item_create', {
      kind: c.kind,
      title: `A ${c.kind} from my editor`,
      description,
      customerId: TEST_IDS.customerId,
      projectIds: [TEST_IDS.projectId],
      ...c.fields,
      ...c.other,
    });
    expect(created.isError, JSON.stringify(json(created))).toBeFalsy();
    const stored = h.workItems.items.get(String(json(created)['id'])) as unknown as Record<
      string,
      unknown
    >;
    expect(stored).toMatchObject({
      description: `${description}\n\n## Other fields\n\n${field}: ${value}`,
      createdBy: { kind: 'person', sub: ADA },
      ...c.fields,
    });
    // `reporter` is the work item's own record of who filed it, never the caller's word.
    expect(new Map(Object.entries(stored)).get(field) ?? null).not.toBe(value);
  });

  // The guard hands an editor a refusal's code and message only (`ToolErrorForModel`), so the
  // problem's `description` field, which the System's MCP answer carries, is not shown here.
  it('refuses an editor create its other fields take over the limit; nothing filed', async () => {
    const refused = await call(await connect(ADA), 'work_item_create', {
      kind: 'request',
      title: 'Too much',
      description: 'x'.repeat(19_990),
      customerId: TEST_IDS.customerId,
      projectIds: [TEST_IDS.projectId],
      reporter: 'someone@example.com',
    });
    expect(codeOf(refused)).toBe('VALIDATION_FAILED');
    expect(h.workItems.items.size).toBe(0);
  });

  it('keeps a proposal’s other fields in its draft’s description through the editor', async () => {
    const proposed = await call(await connect(ADA), 'work_item_propose', {
      kind: 'request',
      title: 'A proposal with more',
      description: 'From my editor.',
      severity: 'high',
      reporter: 'someone@example.com',
      rationale: 'A person should choose this work.',
      key: 'editor/other-fields',
      customerId: TEST_IDS.customerId,
    });
    expect(proposed.isError, JSON.stringify(json(proposed))).toBeFalsy();
    expect(h.proposals.proposals.get(String(json(proposed)['id']))?.draft).toEqual({
      title: 'A proposal with more',
      description:
        'From my editor.\n\n## Other fields\n\nseverity: high\nreporter: someone@example.com',
    });
  });

  it.each([
    'claude_code',
  ] as const)('%s derives the customer and project from the change request under unrestricted grants', async (client) => {
    const cr = await seedChangeRequest(h);
    const created = await call(await connect(ADA, client), 'work_item_create', {
      kind: 'request',
      title: 'Follow up on this change request',
      description: 'Its customer and repository choose the project.',
      changeRequestId: cr.id,
    });
    expect(created.isError, JSON.stringify(json(created))).toBeFalsy();
    expect(h.workItems.items.get(String(json(created)['id']))).toMatchObject({
      customerId: TEST_IDS.customerId,
      projectIds: [TEST_IDS.projectId],
      createdBy: { kind: 'person', sub: ADA },
    });
  });

  it.each([
    'claude_code',
  ] as const)('%s refuses creation without a customer or change request', async (client) => {
    const created = await call(await connect(ADA, client), 'work_item_create', {
      kind: 'request',
      title: 'A customer is required',
      description: 'A project alone does not select the customer.',
      projectIds: [TEST_IDS.projectId],
    });
    expect(codeOf(created)).toBe('NO_CUSTOMER');
    expect(h.workItems.items.size).toBe(0);
  });

  it.each([
    'claude_code',
  ] as const)('%s requires exactly one project for a Request when no change request supplies it', async (client) => {
    const mcp = await connect(ADA, client);
    for (const projectIds of [undefined, [], [TEST_IDS.projectId, TEST_IDS.projectId]]) {
      const created = await call(mcp, 'work_item_create', {
        kind: 'request',
        title: 'A Request needs one project',
        description: 'Never default the project.',
        customerId: TEST_IDS.customerId,
        ...(projectIds !== undefined && { projectIds }),
      });
      expect(codeOf(created)).toBe('VALIDATION_FAILED');
      expect(h.workItems.items.size).toBe(0);
    }
  });

  it.each([
    'claude_code',
  ] as const)('%s refuses foreign customers, change requests and projects without creating work', async (client) => {
    const customer = h.store.customers.get(TEST_IDS.customerId);
    const product = h.store.products.get(TEST_IDS.productId);
    const project = h.store.projects.get(TEST_IDS.projectId);
    const repository = h.store.repositories.get(TEST_IDS.repositoryId);
    if (
      customer === undefined ||
      product === undefined ||
      project === undefined ||
      repository === undefined
    ) {
      throw new Error('missing seeded organization');
    }
    const foreignCustomer = randomUUID();
    const foreignProduct = randomUUID();
    const foreignProject = randomUUID();
    const foreignRepository = randomUUID();
    h.store.customers.set(foreignCustomer, { ...customer, id: foreignCustomer });
    h.store.products.set(foreignProduct, {
      ...product,
      id: foreignProduct,
      customerId: foreignCustomer,
    });
    h.store.projects.set(foreignProject, {
      ...project,
      id: foreignProject,
      productId: foreignProduct,
    });
    h.store.repositories.set(foreignRepository, {
      ...repository,
      id: foreignRepository,
      projectId: foreignProject,
    });
    const cr = await seedChangeRequest(h, { repositoryId: foreignRepository });
    registerGrants(new FakeGrants().grant(ADA, 'engineer', TEST_IDS.customerId));
    const mcp = await connect(ADA, client);
    const cases = [
      { input: { customerId: foreignCustomer, projectIds: [foreignProject] }, code: 'NOT_FOUND' },
      { input: { changeRequestId: cr.id }, code: 'NOT_FOUND' },
      {
        input: { customerId: TEST_IDS.customerId, projectIds: [foreignProject] },
        code: 'NOT_FOUND',
      },
    ];
    for (const { input, code } of cases) {
      const refused = await call(mcp, 'work_item_create', {
        kind: 'request',
        title: 'Outside my customer',
        description: 'This must write nothing.',
        ...input,
      });
      expect(codeOf(refused), JSON.stringify(json(refused))).toBe(code);
      expect(h.workItems.items.size).toBe(0);
    }
  });

  it.each([
    'claude_code',
  ] as const)('%s asks about a run as the person and reads its answer', async (client) => {
    const { rig, crId } = await recordedRun();
    const mcp = await connect(ADA, client);
    const asked = await call(mcp, 'run_ask', {
      changeRequestId: crId,
      question: 'Why did the attempt stop?',
    });
    expect(asked.isError, JSON.stringify(json(asked))).toBeFalsy();
    const analysisId = String(json(asked)['id']);
    expect(await rig.analyses.get(analysisId)).toMatchObject({
      asker: { kind: 'person', sub: ADA, customerId: TEST_IDS.customerId },
    });
    await rig.analyses.end(analysisId, {
      state: 'answered',
      answerText: 'It reached its cap.',
      answer: null,
      evidence: [],
    });
    const answer = await call(mcp, 'run_answer', { analysisId });
    expect(answer.isError, JSON.stringify(json(answer))).toBeFalsy();
    expect(json(answer)).toMatchObject({
      id: analysisId,
      state: 'answered',
      answerText: 'It reached its cap.',
    });
  });

  it.each(['claude_code'] as const)('%s requests a retrospective as the person', async (client) => {
    const { rig, crId } = await recordedRun();
    const ran = await call(await connect(ADA, client), 'retro_run', {
      changeRequestId: crId,
      typeId: COST,
    });
    expect(ran.isError, JSON.stringify(json(ran))).toBeFalsy();
    const retrospective = json(ran)['retrospective'] as Record<string, unknown>;
    expect(json(ran)).toMatchObject({
      created: true,
      retrospective: { requestedBy: { kind: 'person', name: 'you' }, trigger: 'manual' },
    });
    expect(await rig.store.get(String(retrospective['id']))).toMatchObject({
      requestedBy: { kind: 'person', id: ADA },
    });
  });

  it.each([
    'claude_code',
  ] as const)('%s asks a retrospective follow-up in its conversation and reads the answer', async (client) => {
    const { rig, retrospectiveId } = await finishedFinding();
    const mcp = await connect(ADA, client);
    const asked = await call(mcp, 'retro_follow_up', {
      retrospectiveId,
      question: 'What should we change?',
    });
    expect(asked.isError, JSON.stringify(json(asked))).toBeFalsy();
    const ref = json(asked);
    const analysisId = String(ref['analysisId']);
    expect(ref).toMatchObject({ retrospectiveId, seq: 1, conversationId: expect.any(String) });
    expect(await rig.analyses.get(analysisId)).toMatchObject({
      asker: { kind: 'person', sub: ADA, customerId: TEST_IDS.customerId },
      conversationId: ref['conversationId'],
    });
    const opened = h.intake.sessions.lastOpen(String(ref['sessionKey']));
    if (opened.onTurnEnd === undefined) throw new Error('the conversation must record its answers');
    await opened.onTurnEnd({ status: 'idle', text: 'Ready for your question.' });
    expect(h.intake.sessions.sent).toEqual([
      expect.objectContaining({ text: 'What should we change?' }),
    ]);
    await opened.onTurnEnd({ status: 'idle', text: 'Raise the turn cap.' });
    const answer = await call(mcp, 'run_answer', { analysisId });
    expect(answer.isError, JSON.stringify(json(answer))).toBeFalsy();
    expect(json(answer)).toMatchObject({
      id: analysisId,
      state: 'answered',
      answerText: 'Raise the turn cap.',
    });
    expect(await rig.store.followUps(retrospectiveId)).toMatchObject([
      { askedBy: { kind: 'person', id: ADA }, analysisId },
    ]);
  });

  it.each([
    'claude_code',
  ] as const)('%s accepts a finding as the person and files its work item', async (client) => {
    const { rig, findingId } = await finishedFinding();
    const decided = await call(await connect(ADA, client), 'finding_decide', {
      findingId,
      decision: 'accepted',
      note: 'Fix this next.',
    });
    expect(decided.isError, JSON.stringify(json(decided))).toBeFalsy();
    const result = json(decided);
    expect(result).toMatchObject({
      decision: 'accepted',
      decidedBy: 'you',
      filed: true,
      workItemRef: expect.stringMatching(/^TD-\d+$/),
    });
    expect(h.workItems.items.get(String(result['workItemId']))).toMatchObject({
      kind: 'tech_debt',
      createdBy: { kind: 'person', sub: ADA },
      customerId: TEST_IDS.customerId,
    });
    expect(await rig.store.decisionsOf(findingId)).toMatchObject([
      { decision: 'accepted', decidedBy: ADA, note: 'Fix this next.' },
    ]);
  });

  it.each([
    'claude_code',
  ] as const)('%s records not_now as the person without filing work', async (client) => {
    const { rig, findingId } = await finishedFinding();
    const decided = await call(await connect(ADA, client), 'finding_decide', {
      findingId,
      decision: 'not_now',
      note: 'Not this quarter.',
    });
    expect(decided.isError, JSON.stringify(json(decided))).toBeFalsy();
    expect(json(decided)).toMatchObject({
      decision: 'not_now',
      decidedBy: 'you',
      workItemId: null,
    });
    expect(await rig.store.decisionsOf(findingId)).toMatchObject([
      { decision: 'not_now', decidedBy: ADA },
    ]);
    expect(h.workItems.items.size).toBe(0);
  });

  it.each([
    'claude_code',
  ] as const)('%s refuses System-only decision arguments without changing a finding or work items', async (client) => {
    const { rig, findingId } = await finishedFinding();
    const mcp = await connect(ADA, client);
    for (const input of [{ approvedBy: 'someone-else' }, { workItemId: randomUUID() }]) {
      const refused = await call(mcp, 'finding_decide', {
        findingId,
        decision: 'accepted',
        ...input,
      });
      expect(codeOf(refused)).toBe('VALIDATION_FAILED');
      expect(await rig.store.decisionsOf(findingId)).toEqual([]);
      expect(h.workItems.items.size).toBe(0);
    }
  });

  it.each([
    'claude_code',
  ] as const)('%s reads a work item by its subject customer with multiple restricted grants', async (client) => {
    const mcp = await connect(ADA, client);
    const created = await call(mcp, 'work_item_create', {
      kind: 'request',
      title: 'Read this by its own customer',
      description: 'No customer argument is needed to read one item.',
      customerId: TEST_IDS.customerId,
      projectIds: [TEST_IDS.projectId],
    });
    expect(created.isError, JSON.stringify(json(created))).toBeFalsy();
    const workItemId = String(json(created)['id']);
    const grants = new FakeGrants()
      .grant(ADA, 'viewer', TEST_IDS.customerId)
      .grant(ADA, 'viewer', randomUUID());
    registerGrants(grants);
    const read = await call(mcp, 'work_item_read', { workItemId });
    expect(read.isError, JSON.stringify(json(read))).toBeFalsy();
    expect(json(read)).toMatchObject({ id: workItemId, title: 'Read this by its own customer' });
    grants.revokeAll(ADA);
    grants.grant(ADA, 'viewer', randomUUID());
    expect(codeOf(await call(mcp, 'work_item_read', { workItemId }))).toBe('NOT_FOUND');
  });

  it.each([
    'claude_code',
  ] as const)('%s proposes work as a person, and lists the result after a person accepts or declines through HTTP', async (client) => {
    const mcp = await connect(ADA, client);
    const draft = {
      kind: 'request',
      title: 'A proposal from my editor',
      description: 'Keep the proposer and the accepting person distinct.',
      rationale: 'A person should choose this work.',
      customerId: TEST_IDS.customerId,
    };
    const proposed = await call(mcp, 'work_item_propose', { ...draft, key: 'editor/accept' });
    expect(proposed.isError, JSON.stringify(json(proposed))).toBeFalsy();
    const proposalId = String(json(proposed)['id']);
    expect(json(proposed)).toMatchObject({
      key: 'editor/accept',
      status: 'pending',
      workItemRef: null,
      link: expect.stringContaining(proposalId),
    });
    expect(h.proposals.proposals.get(proposalId)).toMatchObject({
      customerId: TEST_IDS.customerId,
      proposer: { kind: 'person', sub: ADA },
    });
    const page = await request(h.app)
      .get(`/api/work-item-proposals/${proposalId}`)
      .set({ 'x-test-user': ADA })
      .query({ customerId: TEST_IDS.customerId });
    expect(page.status).toBe(200);
    expect(page.body.data).toMatchObject({ proposer: { kind: 'person', sub: ADA } });
    expect(h.workItems.items.size).toBe(0);

    // The catalog has proposal/list tools; accepts and declines use the person's existing route.
    const accepted = await request(h.app)
      .post(`/api/work-item-proposals/${proposalId}/accept`)
      .set({ 'x-test-user': 'bob@example.com' })
      .send({ customerId: TEST_IDS.customerId, projectId: TEST_IDS.projectId });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    const workItem = accepted.body.data.workItem as { id: string; displayNumber: string };
    expect(workItem.displayNumber).toMatch(/^RQ-\d+$/);
    expect(h.workItems.items.get(workItem.id)).toMatchObject({
      createdBy: { kind: 'person', sub: 'bob@example.com' },
      reporter: ADA,
    });
    const explained = await call(mcp, 'explain_work_item', {
      customerId: TEST_IDS.customerId,
      id: workItem.id,
    });
    expect(explained.isError, JSON.stringify(json(explained))).toBeFalsy();
    expect(json(explained)).toMatchObject({
      proposal: { proposer: { kind: 'person', name: 'you' } },
    });
    expect(JSON.stringify(json(explained))).not.toContain(ADA);
    expect(JSON.stringify(json(explained))).not.toContain('bob@example.com');
    expect(
      h.signalOutbox.rows.filter((row) => row.type === 'work.signal.proposal_decided'),
    ).toEqual([]);
    const listed = await call(mcp, 'work_item_proposals', {
      customerId: TEST_IDS.customerId,
      status: 'accepted',
    });
    expect(listed.isError, JSON.stringify(json(listed))).toBeFalsy();
    expect(json(listed)['proposals']).toEqual([
      expect.objectContaining({
        id: proposalId,
        status: 'accepted',
        workItemRef: workItem.displayNumber,
      }),
    ]);

    const toDecline = await call(mcp, 'work_item_propose', { ...draft, key: 'editor/decline' });
    expect(toDecline.isError, JSON.stringify(json(toDecline))).toBeFalsy();
    const declinedId = String(json(toDecline)['id']);
    const declined = await request(h.app)
      .post(`/api/work-item-proposals/${declinedId}/decline`)
      .set({ 'x-test-user': 'bob@example.com' })
      .send({ customerId: TEST_IDS.customerId, note: 'Not this quarter.' });
    expect(declined.status, JSON.stringify(declined.body)).toBe(200);
    const declinedList = await call(mcp, 'work_item_proposals', {
      customerId: TEST_IDS.customerId,
      status: 'declined',
    });
    expect(declinedList.isError, JSON.stringify(json(declinedList))).toBeFalsy();
    expect(json(declinedList)['proposals']).toEqual([
      expect.objectContaining({ id: declinedId, status: 'declined', workItemRef: null }),
    ]);
    expect(h.workItems.items.size).toBe(1);
    expect(
      h.signalOutbox.rows.filter((row) => row.type === 'work.signal.proposal_decided'),
    ).toEqual([]);
  });

  it.each([
    'claude_code',
  ] as const)('%s keeps a person’s proposal keys and lists separate by customer and person', async (client) => {
    const customer = h.store.customers.get(TEST_IDS.customerId);
    if (customer === undefined) throw new Error('missing seeded customer');
    const otherCustomer = randomUUID();
    h.store.customers.set(otherCustomer, {
      ...customer,
      id: otherCustomer,
      name: 'Other Customer',
    });
    const mcp = await connect(ADA, client);
    const bob = await connect('bob@example.com', client);
    const draft = {
      kind: 'request',
      title: 'The same key in two customers',
      description: 'Each customer and person has a separate proposal.',
      rationale: 'Never return another customer’s or person’s proposal for a repeated key.',
      key: 'editor/shared-key',
    };
    const first = await call(mcp, 'work_item_propose', {
      ...draft,
      customerId: TEST_IDS.customerId,
    });
    const second = await call(mcp, 'work_item_propose', { ...draft, customerId: otherCustomer });
    const someoneElses = await call(bob, 'work_item_propose', {
      ...draft,
      customerId: TEST_IDS.customerId,
    });
    for (const result of [first, second, someoneElses]) {
      expect(result.isError, JSON.stringify(json(result))).toBeFalsy();
    }
    const ids = [first, second, someoneElses].map((result) => String(json(result)['id']));
    expect(new Set(ids).size).toBe(3);
    const repeated = await call(mcp, 'work_item_propose', {
      ...draft,
      customerId: TEST_IDS.customerId,
    });
    expect(repeated.isError, JSON.stringify(json(repeated))).toBeFalsy();
    expect(json(repeated)['id']).toBe(ids[0]);
    const own = await call(mcp, 'work_item_proposals', { customerId: TEST_IDS.customerId });
    const elsewhere = await call(mcp, 'work_item_proposals', { customerId: otherCustomer });
    const bobsOwn = await call(bob, 'work_item_proposals', { customerId: TEST_IDS.customerId });
    for (const result of [own, elsewhere, bobsOwn]) {
      expect(result.isError, JSON.stringify(json(result))).toBeFalsy();
    }
    expect((json(own)['proposals'] as { id: string }[]).map((row) => row.id)).toEqual([ids[0]]);
    expect((json(elsewhere)['proposals'] as { id: string }[]).map((row) => row.id)).toEqual([
      ids[1],
    ]);
    expect((json(bobsOwn)['proposals'] as { id: string }[]).map((row) => row.id)).toEqual([ids[2]]);
    expect(h.workItems.items.size).toBe(0);
    expect(h.signalOutbox.rows).toEqual([]);
  });

  it.each([
    'claude_code',
  ] as const)('%s proposes on a finding as the person, redacts the proposer, and accepts the draft', async (client) => {
    const { rig, retrospectiveId, findingId } = await finishedFinding();
    const mcp = await connect(ADA, client);
    const proposed = await call(mcp, 'finding_propose', {
      findingId,
      rationale: 'The failed attempt justifies this change.',
      draft: { title: 'Use the person’s proposed title', cost: 'One failed attempt per run.' },
    });
    expect(proposed.isError, JSON.stringify(json(proposed))).toBeFalsy();
    expect(json(proposed)).toMatchObject({ findingId, proposer: { kind: 'person', name: 'you' } });
    expect(JSON.stringify(json(proposed))).not.toContain(ADA);
    expect(await rig.store.proposalsOf(retrospectiveId)).toMatchObject([
      { findingId, proposer: { kind: 'person', sub: ADA } },
    ]);
    const read = await call(mcp, 'retro_read', { retrospectiveId });
    expect(read.isError, JSON.stringify(json(read))).toBeFalsy();
    expect(json(read)).toMatchObject({
      findings: [{ id: findingId, proposals: [{ proposer: { kind: 'person', name: 'you' } }] }],
    });
    expect(JSON.stringify(json(read))).not.toContain(ADA);
    const decided = await call(mcp, 'finding_decide', { findingId, decision: 'accepted' });
    expect(decided.isError, JSON.stringify(json(decided))).toBeFalsy();
    expect(json(decided)).toMatchObject({ decision: 'accepted', decidedBy: 'you', filed: true });
    expect(h.workItems.items.get(String(json(decided)['workItemId']))).toMatchObject({
      title: 'Use the person’s proposed title',
      createdBy: { kind: 'person', sub: ADA },
    });
  });

  it.each([
    'claude_code',
  ] as const)('%s decides not_now on a person’s finding proposal and refuses a further proposal', async (client) => {
    const { rig, retrospectiveId, findingId } = await finishedFinding();
    const mcp = await connect(ADA, client);
    const input = {
      findingId,
      rationale: 'Raise this as a candidate.',
      draft: { title: 'A candidate change' },
    };
    const proposed = await call(mcp, 'finding_propose', input);
    expect(proposed.isError, JSON.stringify(json(proposed))).toBeFalsy();
    const decided = await call(mcp, 'finding_decide', { findingId, decision: 'not_now' });
    expect(decided.isError, JSON.stringify(json(decided))).toBeFalsy();
    expect(json(decided)).toMatchObject({
      decision: 'not_now',
      decidedBy: 'you',
      workItemId: null,
    });
    const refused = await call(mcp, 'finding_propose', input);
    expect(codeOf(refused)).toBe('DECIDED_NOT_NOW');
    expect(await rig.store.proposalsOf(retrospectiveId)).toHaveLength(1);
    expect(h.workItems.items.size).toBe(0);
  });

  it('provider_history: what a change was, when and who — never the values', async () => {
    const SPLASH = { id: 'splash', kind: 'openai_compatible', baseUrl: 'https://splash.test/v1' };
    const QWEN = { servedName: 'incoai/Qwen3.8-27B-Splash', label: 'Qwen 27B', family: 'qwen' };
    const person = { 'x-test-user': ADA };
    expect((await request(h.app).post('/api/providers').set(person).send(SPLASH)).status).toBe(201);
    const entry = await request(h.app).post('/api/providers/splash/entries').set(person).send(QWEN);
    expect(entry.status).toBe(201);
    const mcp = await connect(ADA);
    const history = await call(mcp, 'provider_history', { providerId: 'splash' });
    expect(history.isError, JSON.stringify(json(history))).toBeFalsy();
    const changes = json(history)['changes'] as Record<string, unknown>[];
    expect(changes.length).toBeGreaterThan(0);
    const kept = new Set(['eventType', 'at', 'userId']);
    for (const change of changes) {
      expect(Object.keys(change).filter((key) => !kept.has(key))).toEqual([]);
    }
    expect(changes.map((c) => c['eventType'])).toContain('model_entry.created');
    expect(JSON.stringify(json(history))).not.toContain('splash.test');
  });

  it('refuses a System, a missing client and an unknown one', async () => {
    const system = await post({ 'x-test-user': 'ops-client@clients', 'x-rogo-client': 'codex' });
    expect(system.status).toBe(403);
    expect(system.body.error.code).toBe('SYSTEM_NOT_ALLOWED');

    const missing = await post({ 'x-test-user': ADA });
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('VALIDATION_FAILED');

    const unknown = await post({ 'x-test-user': ADA, 'x-rogo-client': 'dsh' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe('VALIDATION_FAILED');

    const codex = await post({ 'x-test-user': ADA, 'x-rogo-client': 'codex' });
    expect(codex.status).toBe(200);
  });

  it.each([
    'claude_code',
    'codex',
  ] as const)('%s runs cancel immediately with the same person as approver', async (client) => {
    const DEV = { 'x-test-user': 'tester' };
    const created = await request(h.app).post('/api/dev/change-requests').set(DEV).send({
      repositoryId: TEST_IDS.repositoryId,
      title: 'act from the editor',
      requirements: 'r',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const crId = created.body.data.id as string;
    expect((await request(h.app).post(`/api/change-requests/${crId}/start`).set(DEV)).status).toBe(
      202,
    );
    const row = h.store.changeRequests.get(crId);
    if (row === undefined) throw new Error('no CR');
    h.store.changeRequests.set(crId, { ...row, status: 'design' });
    installProjectedScenario(h.store, crId);
    h.store.workflowQueryResults.set(`cr-${crId}:getStatus`, {
      status: 'design',
      definitionHash: h.store.crDefinitions.get(crId)?.hash,
    });

    const mcp = await connect(ADA, client);
    const acted = await call(mcp, 'cancel_cr', { changeRequestId: crId, reason: 'not needed' });
    expect(acted.isError, JSON.stringify(json(acted))).toBeFalsy();
    const done = json(acted);
    expect(done).toMatchObject({
      status: 'approved',
      decision: 'approval',
      result: { code: 'done' },
    });
    expect(await h.approvals.byId(String(done['requestId']))).toMatchObject({
      status: 'approved',
      requestedBy: `via:editor:${client}:${ADA}`,
      decidedBy: ADA,
      via: { editor: client },
    });
    expect(
      projectedInputsOf(h.store, 'cancel').some((input) => input.workflowId === `cr-${crId}`),
    ).toBe(true);
    expect(h.audit.ofType('cr.control_requested').map((event) => event.payload.agent)).toEqual([
      expect.objectContaining({
        decision: 'approval',
        requestedBy: `via:editor:${client}:${ADA}`,
        approvedBy: ADA,
        requestId: done['requestId'],
        via: { editor: client },
      }),
    ]);
  });

  it.each([
    'claude_code',
  ] as const)('%s marks an item Done immediately even when it is not ready to close', async (client) => {
    const person = { 'x-test-user': ADA };
    const created = await request(h.app)
      .post('/api/work-items')
      .set(person)
      .send({
        clientId: TEST_IDS.clientId,
        customerId: TEST_IDS.customerId,
        projectIds: [TEST_IDS.projectId],
        kind: 'request',
        title: 'Close this from my editor',
        description: 'An explicit person decision',
        acceptanceCriteria: 'This criterion is not covered by a change request',
      });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const workItemId = created.body.data.id as string;
    const path = `/api/work-items/${workItemId}?customerId=${TEST_IDS.customerId}`;
    const before = await request(h.app)
      .get(`/api/work-items/${workItemId}/change-requests?customerId=${TEST_IDS.customerId}`)
      .set(person);
    expect(before.status).toBe(200);
    expect(before.body.data.readyToClose).toBe(false);

    const acted = await call(await connect(ADA, client), 'mark_done', {
      customerId: TEST_IDS.customerId,
      workItemId,
      reason: 'I want to close it now',
    });
    expect(acted.isError, JSON.stringify(json(acted))).toBeFalsy();
    const done = json(acted);
    expect(done).toMatchObject({
      status: 'approved',
      decision: 'approval',
      result: {
        code: 'done',
        output: { status: 'done', output: { workItem: { status: 'done' } } },
      },
    });
    expect(await h.approvals.byId(String(done['requestId']))).toMatchObject({
      status: 'approved',
      requestedBy: `via:editor:${client}:${ADA}`,
      decidedBy: ADA,
      via: { editor: client },
    });
    const after = await request(h.app).get(path).set(person);
    expect(after.status).toBe(200);
    expect(after.body.data.status).toBe('done');
    expect(h.audit.ofType('agent.action_taken').map((event) => event.payload)).toEqual([
      expect.objectContaining({
        tool: 'mark_done',
        agent: expect.objectContaining({
          decision: 'approval',
          requestedBy: `via:editor:${client}:${ADA}`,
          approvedBy: ADA,
          requestId: done['requestId'],
          via: { editor: client },
          outcome: 'done',
        }),
      }),
    ]);
  });

  it('runs a read as the person through their editor, and logs the call', async () => {
    const cr = await seedChangeRequest(h);
    const mcp = await connect(ADA, 'codex');
    const events = await call(mcp, 'cr_events', { changeRequestId: cr.id, turns: true });
    expect(events.isError, JSON.stringify(json(events))).toBeFalsy();
    const access = logged().filter((line) => line.message === 'agent_trace.access');
    expect(access).toEqual([
      {
        message: 'agent_trace.access',
        fields: expect.objectContaining({
          changeRequestId: cr.id,
          caller: `via:editor:codex:${ADA}`,
          allowed: true,
        }) as Record<string, unknown>,
      },
    ]);
    const calls = logged().filter((line) => line.message === 'editor_tools.call');
    expect(calls).toEqual([
      {
        message: 'editor_tools.call',
        fields: expect.objectContaining({
          tool: 'cr_events',
          personId: ADA,
          actor: `via:editor:codex:${ADA}`,
          ok: true,
        }) as Record<string, unknown>,
      },
    ]);
  });

  it('a subject of a customer the person holds no grant on answers NOT_FOUND', async () => {
    const cr = await seedChangeRequest(h);
    const otherCustomer = randomUUID();
    registerGrants(new FakeGrants().grant('elsewhere@example.com', 'engineer', otherCustomer));
    const mcp = await connect('elsewhere@example.com');
    expect(codeOf(await call(mcp, 'explain_cr', { changeRequestId: cr.id }))).toBe('NOT_FOUND');
    const refused = logged().filter(
      (line) => line.message === 'editor_tools.call' && line.fields['ok'] === false,
    );
    expect(refused).toEqual([
      {
        message: 'editor_tools.call',
        fields: expect.objectContaining({ tool: 'explain_cr', code: 'NOT_FOUND' }) as Record<
          string,
          unknown
        >,
      },
    ]);
  });

  it('limits both matches and newest numbers to repositories in the granted project', async () => {
    const project = h.store.projects.get(TEST_IDS.projectId);
    const repository = h.store.repositories.get(TEST_IDS.repositoryId);
    if (!project || !repository) throw new Error('missing seeded organization');
    const sibling = randomUUID();
    const otherRepository = randomUUID();
    h.store.projects.set(sibling, { ...project, id: sibling });
    h.store.repositories.set(otherRepository, {
      ...repository,
      id: otherRepository,
      name: 'Sibling',
      projectId: sibling,
    });
    const timing = getCrTiming() as FakeCrTiming;
    for (const repositoryId of [otherRepository, TEST_IDS.repositoryId]) {
      timing.putCr({
        changeRequestId: randomUUID(),
        repositoryId,
        crNumber: 4,
        title: repositoryId,
        status: 'design',
      });
    }
    registerGrants(
      new FakeGrants().grant(ADA, 'viewer', { kind: 'project', id: TEST_IDS.projectId }),
    );
    const mcp = await connect(ADA);
    const match = await call(mcp, 'find_cr', { number: 4 });
    expect(json(match)['matches']).toMatchObject([{ repositoryId: TEST_IDS.repositoryId }]);
    const missing = await call(mcp, 'find_cr', { number: 5 });
    expect(json(missing)['newest']).toEqual([{ repositoryName: repository.name, crNumber: 4 }]);
    expect(JSON.stringify(json(match))).not.toContain('Sibling');
    expect(json(await call(mcp, 'find_cr', { number: 4, repository: 'Sibling' }))).toMatchObject({
      matches: [],
      newest: [],
    });
  });

  it('find_cr drops what lies outside the person’s customers', async () => {
    const timing = getCrTiming() as FakeCrTiming;
    const id = randomUUID();
    timing.putCr({
      changeRequestId: id,
      repositoryId: TEST_IDS.repositoryId,
      crNumber: 4,
      title: 'Ours',
      status: 'design',
    });
    registerGrants(
      new FakeGrants()
        .grant('inside@example.com', 'viewer', TEST_IDS.customerId)
        .grant('inside@example.com', 'viewer', randomUUID())
        .grant('outside@example.com', 'viewer', randomUUID()),
    );
    // Two customers, no `customerId` to name: not refused, the matches are theirs.
    const inside = await call(await connect('inside@example.com'), 'find_cr', { number: 4 });
    expect(inside.isError, JSON.stringify(json(inside))).toBeFalsy();
    expect(json(inside)['matches']).toMatchObject([{ changeRequestId: id }]);
    const outside = await call(await connect('outside@example.com'), 'find_cr', { number: 4 });
    expect(json(outside)).toMatchObject({ matches: [], newest: [] });
  });
});

describe('the editor’s tools', () => {
  afterEach(() => {
    resetAllPorts();
  });

  it('are served by the registered catalog, one name one tool', () => {
    buildTestApp();
    expect(() => {
      checkEditorTools();
    }).not.toThrow();
    // The proposal names appear in two full toolsets, but only the rogo copies serve a person.
    const names = editorCandidates(toolsets()).map(({ tool }) => tool.name);
    expect(names.filter((name) => name === 'work_item_propose')).toHaveLength(1);
    expect(names.filter((name) => name === 'work_item_proposals')).toHaveLength(1);
    expect(new Set(names).size).toBe(names.length);
  });

  it('offer no tool without an access entry, and no System’s tool', () => {
    const cr = fakeToolset('rogo-cr', ['explain_cr', 'no_such_entry', 'pending_approvals']);
    const systems: Toolset = {
      ...fakeToolset('rogo-work', []),
      tools: [{ ...fakeTool('list_work_items'), callers: 'systems' }],
    };
    expect(
      editorCandidates([cr, systems]).map(({ toolset, tool }) => `${toolset}.${tool.name}`),
    ).toEqual(['rogo-cr.explain_cr', 'rogo-cr.pending_approvals']);
  });
});
