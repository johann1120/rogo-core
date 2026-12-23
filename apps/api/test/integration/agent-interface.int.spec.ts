import { CR_ANSWER_TOOL_INPUTS, CR_CHECKS_TOOL_INPUTS } from '@rogo/api-schemas';
import { getCrDocumentRetention } from '../../src/change-requests/core/ports/CrDocumentRetention.port.js';
import { getCrSnapshotService } from '../../src/change-requests/core/ports/CrSnapshotService.port.js';
import { getCrStore } from '../../src/change-requests/core/ports/CrStore.port.js';
import { getProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import {
  installProjectedInputUpdates,
  installProjectedScenario,
} from '../_helpers/cr-state-controls.js';
import { installTicketWaitFixture } from '../_helpers/ticket-wait-fixture.js';

// The change request agent interface over MCP, against the fakes
// (_plans/change-request-agent-interface.md, 1.7): only the operations System is served — a person
// is refused `SYSTEMS_ONLY`, a customer's System `OPERATIONS_ONLY`; the tool list is exactly the
// read tools; and each read tool answers on a seeded change request, `cr_logs` with the api's and
// the worker's lines found by the CR's correlation ids.

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  CR_ACT_TOOL_INPUTS,
  CR_APPROVAL_TOOL_INPUTS,
  CR_ASSIST_WORKSPACE_TOOL_INPUTS,
  CR_DISPATCH_TOOL_INPUTS,
  CR_DRAFT_TOOL_INPUTS,
  CR_INTAKE_READ_TOOL_INPUTS,
  CR_INTAKE_TOOL_INPUTS,
  CR_NEXT_ACTION_TOOL_INPUTS,
  CR_READ_TOOL_INPUTS,
  CR_READ_TOOL_RESULTS,
  CR_RECOVERY_TOOL_INPUTS,
  CR_SIGNAL_TOOL_INPUTS,
  CR_TICKET_TOOL_INPUTS,
  type CrReadToolName,
  planFileSchema,
} from '@rogo/api-schemas';
import pino from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import { activityTypeDefinition } from '../../src/change-requests/core/activities/activity-types.js';
import { nullDesignTriagePayload } from '../../src/change-requests/core/activities/design-triage/null-payload.js';
import type { FakeCrLogSource } from '../../src/change-requests/core/agent-interface/__fakes__/FakeCrLogSource.js';
import { getCrLogSource } from '../../src/change-requests/core/agent-interface/CrLogSource.port.js';
import {
  crDocsDirRel,
  crDocumentsProfileRel,
  stepFileRel,
} from '../../src/change-requests/core/deliverables/layout.js';
import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import { getPlanFileStore } from '../../src/change-requests/core/ports/PlanFileStore.port.js';
import { runReadsPorts } from '../../src/change-requests/core/scope/run-reads.js';
import type { FakeCrTiming } from '../../src/change-requests/core/timing/__fakes__/FakeCrTiming.js';
import { getCrTiming } from '../../src/change-requests/core/timing/CrTiming.port.js';
import { buildIntakeTiming } from '../../src/change-requests/core/timing/intake-timing.js';
import { buildTimingReport } from '../../src/change-requests/core/timing/timing-report.js';
import { getLogger } from '../../src/logger.js';
import { InMemoryRunAuditStore } from '../../src/run-insights/core/run-audit/ports/__fakes__/InMemoryRunAuditStore.js';
import {
  RunAuditService,
  registerRunAuditService,
  resetRunAuditService,
} from '../../src/run-insights/core/run-audit/RunAuditService.js';
import type { ChangeRequest } from '../../src/shared/core/domain/types.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { parkedMergeConflict } from '../_helpers/base-conflicts.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { currentRunId, finishStepsBefore } from '../_helpers/redo.js';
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

const PATH = '/api/change-requests/agent-interface/mcp';
const PERSON = { 'x-test-user': 'ops@example.com' };
const MISSING = '00000000-0000-4000-8000-000000000999';
const RESULTS = new Map<string, { parse(value: unknown): unknown }>(
  Object.entries(CR_READ_TOOL_RESULTS),
);

const at = (iso: string): Date => new Date(`2026-10-01T${iso}Z`);

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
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

function crRow(h: TestHarness, id: string): ChangeRequest {
  const cr = h.store.changeRequests.get(id);
  if (cr === undefined) throw new Error(`no CR ${id}`);
  return cr;
}

function pendingTicket(cr: ChangeRequest): InteractiveTicketRow {
  return {
    id: randomUUID(),
    changeRequestId: cr.id,
    phaseId: null,
    activityType: 'design_review_l3',
    activityRecordId: 'rec-1',
    kind: 'human',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: cr.crNumber,
    crSlug: cr.slug,
    repositoryId: cr.repositoryId,
    worktreePath: '/fake/wt',
    branch: 'feature/x',
    promptSeed: null,
    priorComments: [],
    stepKey: 'default-cr-3--design_review_l3/cycle-1',
    assigneeUserId: null,
    correlationId: 'corr-1',
    createdAt: new Date(),
    resolvedAt: null,
    resolvedByUserId: null,
  };
}

function activityRecord(
  changeRequestId: string,
  overrides: Partial<ActivityRecordRow> = {},
): ActivityRecordRow {
  const now = new Date();
  return {
    id: randomUUID(),
    changeRequestId,
    phaseId: null,
    activityType: 'solution_architect',
    agentId: null,
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: null,
    startedAt: now,
    completedAt: now,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function event(h: TestHarness, changeRequestId: string, correlationId: string): void {
  const now = new Date();
  h.store.eventLog.push({
    id: randomUUID(),
    eventType: 'cr.state.changed',
    changeRequestId,
    correlationId,
    occurredAt: now,
    entityType: 'change_request',
    entityId: changeRequestId,
    eventData: { from: 'draft', to: 'design' },
    createdAt: now,
  });
}

// Every `agent_trace.access` line the api logs, as it logs it: `cr_events` with `turns` writes
// one, as the agent trace's own route does. Read off a spy on the one base logger `getLogger()`
// returns — no module mock, so the file shares the `default` project's imports.
const spyOnInfo = () => vi.spyOn(getLogger(), 'info');
let infoSpy: ReturnType<typeof spyOnInfo>;
const traceAccess = (): Record<string, unknown>[] =>
  infoSpy.mock.calls.flatMap((args) => {
    const [fields, message] = args as unknown as [Record<string, unknown>, string | undefined];
    return message === 'agent_trace.access' ? [fields] : [];
  });

const day = (d: number): Date => new Date(Date.UTC(2026, 9, d));

// The change requests `find_cr` answered, by id.
const matched = (body: Record<string, unknown>): string[] =>
  (body['matches'] as { changeRequestId: string }[]).map((m) => m.changeRequestId);

// A repository named `name` — in the seeded customer's project, or in a new customer of its own.
function repositoryNamed(h: TestHarness, name: string, ownCustomer: boolean): string {
  const now = new Date();
  const base = { description: null, settings: {}, isActive: true, createdAt: now, updatedAt: now };
  let projectId: string = TEST_IDS.projectId;
  if (ownCustomer) {
    const customerId = randomUUID();
    const productId = randomUUID();
    projectId = randomUUID();
    h.store.customers.set(customerId, {
      id: customerId,
      clientId: TEST_IDS.clientId,
      name: `Customer of ${name}`,
      ...base,
    });
    h.store.products.set(productId, { id: productId, customerId, name: 'Product', ...base });
    h.store.projects.set(projectId, { id: projectId, productId, name: 'Project', ...base });
  }
  const repositoryId = randomUUID();
  h.store.repositories.set(repositoryId, {
    id: repositoryId,
    projectId,
    name,
    repoUrl: 'https://example.com/r.git',
    defaultBranch: 'main',
    clonePath: null,
    ...base,
  });
  return repositoryId;
}

describe('the change request agent interface', () => {
  let h: TestHarness;
  let rig: RetrospectivesRig;
  let audits: InMemoryRunAuditStore;
  let customerId: string;
  let ops: Client;
  const clients: Client[] = [];

  async function connect(user: string): Promise<Client> {
    if (!h.app.listening) await once(h.app, 'listening');
    const { port } = h.app.address() as AddressInfo;
    const client = new Client({ name: 'spec', version: '0' });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(port)}${PATH}`),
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

  // A tool's answer, held to its result schema.
  async function read(
    name: CrReadToolName,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const result = await call(name, args);
    expect(result.isError, JSON.stringify(json(result))).toBeFalsy();
    const body = json(result);
    RESULTS.get(name)?.parse(body);
    expect(typeof body['says']).toBe('string');
    return body;
  }

  const post = (user: Record<string, string>) =>
    request(h.app)
      .post(PATH)
      .set({ ...user, accept: 'application/json, text/event-stream' })
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });

  beforeEach(async () => {
    h = buildTestApp();
    installProjectedInputUpdates(h.store);
    installProjectedInputUpdates(h.store);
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
    infoSpy = spyOnInfo();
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
    infoSpy.mockRestore();
    resetRunAuditService();
    resetRetrospectivesRig();
    resetAllPorts();
  });

  it('serves the operations System only', async () => {
    const person = await post(PERSON);
    expect(person.status).toBe(403);
    expect(person.body.error.code).toBe('SYSTEMS_ONLY');

    const customers = await post({ 'x-test-user': 'analyst-client@clients' });
    expect(customers.status).toBe(403);
    expect(customers.body.error.code).toBe('OPERATIONS_ONLY');
  });

  it('lists exactly the read tools, the approval tools and the act tools', async () => {
    const listed = await ops.listTools();
    expect(listed.tools.map((t) => t.name).toSorted((a, b) => a.localeCompare(b))).toEqual(
      [
        ...Object.keys(CR_READ_TOOL_INPUTS),
        ...Object.keys(CR_ASSIST_WORKSPACE_TOOL_INPUTS),
        ...Object.keys(CR_APPROVAL_TOOL_INPUTS),
        ...Object.keys(CR_ACT_TOOL_INPUTS),
        ...Object.keys(CR_SIGNAL_TOOL_INPUTS),
        ...Object.keys(CR_DISPATCH_TOOL_INPUTS),
        ...Object.keys(CR_DRAFT_TOOL_INPUTS),
        ...Object.keys(CR_INTAKE_TOOL_INPUTS),
        ...Object.keys(CR_INTAKE_READ_TOOL_INPUTS),
        ...Object.keys(CR_TICKET_TOOL_INPUTS),
        ...Object.keys(CR_RECOVERY_TOOL_INPUTS),
        ...Object.keys(CR_NEXT_ACTION_TOOL_INPUTS),
        // The `answer_*` composers and `cr_checks` (model-step-tools 10.1, 10.2).
        ...Object.keys(CR_ANSWER_TOOL_INPUTS),
        ...Object.keys(CR_CHECKS_TOOL_INPUTS),
      ].toSorted((a, b) => a.localeCompare(b)),
    );
  });

  // Every act and every gated tool says why it acts: `reason` is required on each, and a call
  // without one is refused before anything is looked up.
  it('each act, dispatch, draft, intake, ticket and recovery tool takes a reason', async () => {
    const listed = await ops.listTools();
    const acting = new Set([
      ...Object.keys(CR_ACT_TOOL_INPUTS),
      ...Object.keys(CR_DISPATCH_TOOL_INPUTS),
      ...Object.keys(CR_DRAFT_TOOL_INPUTS),
      ...Object.keys(CR_INTAKE_TOOL_INPUTS),
      ...Object.keys(CR_TICKET_TOOL_INPUTS),
      ...Object.keys(CR_RECOVERY_TOOL_INPUTS),
      'act',
    ]);
    const tools = listed.tools.filter((t) => acting.has(t.name));
    expect(tools.map((t) => t.name).toSorted((a, b) => a.localeCompare(b))).toEqual(
      [...acting].toSorted((a, b) => a.localeCompare(b)),
    );
    for (const tool of tools) expect(tool.inputSchema.required, tool.name).toContain('reason');
    const noReason = await call('reconcile_cr', { changeRequestId: randomUUID() });
    expect(noReason.isError).toBe(true);
  });

  it('whats_waiting and list_crs: the waiting change request with its cause and next action', async () => {
    const moving = await seedChangeRequest(h, { title: 'Moving', status: 'design' });
    const yours = await seedChangeRequest(h, { title: 'Yours', status: 'blocked' });
    h.store.interactiveTickets.set('t-yours', pendingTicket(crRow(h, yours.id)));
    installTicketWaitFixture(h.store, pendingTicket(crRow(h, yours.id)));

    const waiting = await read('whats_waiting', {});
    const listed = waiting['changeRequests'] as { id: string; cause: { kind: string } }[];
    expect(listed.map((cr) => cr.id)).toEqual([yours.id]);
    expect(listed[0]).toMatchObject({
      customerId,
      state: 'yours',
      cause: { kind: 'ticket_review' },
      nextAction: { says: expect.any(String) },
    });
    expect(await read('whats_waiting', { customerId })).toMatchObject({
      changeRequests: [{ id: yours.id }],
    });

    const all = await read('list_crs', {});
    expect(all['total']).toBe(2);
    const ids = (all['changeRequests'] as { id: string }[]).map((cr) => cr.id);
    expect(ids).toHaveLength(2);
    expect(ids).toEqual(expect.arrayContaining([moving.id, yours.id]));
    expect(await read('list_crs', { state: ['moving'] })).toMatchObject({
      total: 1,
      changeRequests: [{ id: moving.id, state: 'moving', cause: null }],
    });
    expect(await read('list_crs', { cause: ['ticket_review'] })).toMatchObject({
      total: 1,
      changeRequests: [{ id: yours.id }],
    });
    expect(await read('list_crs', { limit: 1 })).toMatchObject({ total: 2, truncated: true });

    const bad = await call('list_crs', { state: ['nowhere'] });
    expect(bad.isError).toBe(true);
  });

  it('list_crs and explain_cr key a stranded step by its run, as the signal watch does', async () => {
    const cr = await seedChangeRequest(h, { title: 'Stranded', status: 'design' });
    const workflowId = `cr-${cr.id}`;
    h.store.workflowRuns = new Map([
      [workflowId, { runId: 'run-a', status: 'running', generation: null, restartOf: null }],
    ]);
    // A step scheduled ten minutes ago that no worker started.
    h.store.pendingActivities = new Map([
      [
        workflowId,
        {
          state: 'scheduled',
          scheduledAt: new Date(Date.now() - 10 * 60_000).toISOString(),
          attempt: 1,
          lastHeartbeatAt: null,
        },
      ],
    ]);
    const keyOf = async () => {
      const listed = await read('list_crs', { cause: ['not_picked_up'] });
      const [item] = listed['changeRequests'] as { cause: { key: string } }[];
      const explained = await read('explain_cr', { changeRequestId: cr.id });
      const facts = explained['facts'] as { cause: { key: string } };
      expect(facts.cause.key).toBe(item?.cause.key);
      return facts.cause.key;
    };
    const first = await keyOf();
    expect(first).toContain('workflowRunId=run-a');
    // A new run (`recover_cr`'s restart) stranded on the same step is another cause.
    h.store.workflowRuns.set(workflowId, {
      runId: 'run-b',
      status: 'running',
      generation: 1,
      restartOf: 'run-a',
    });
    const second = await keyOf();
    expect(second).toContain('workflowRunId=run-b');
    expect(second).not.toBe(first);
  });

  it('shows the same canonical merge priority on the CR snapshot and explain_cr', async () => {
    const left = await seedChangeRequest(h, { title: 'First merge', status: 'design' });
    const right = await seedChangeRequest(h, { title: 'Second merge', status: 'design' });
    const order = {
      pairKey: `${left.id}:${right.id}`,
      leftChangeRequestId: left.id,
      leftRef: `CR-${String(left.number)}`,
      rightChangeRequestId: right.id,
      rightRef: `CR-${String(right.number)}`,
      degree: 3,
      reason: 'shared dependency',
      evidenceDigest: 'current',
      scoredAt: '2026-11-10T12:00:00.000Z',
      recordedAt: '2026-11-10T12:01:00.000Z',
      firstChangeRequestId: left.id,
      decidedAt: '2026-11-10T12:02:00.000Z',
    };
    for (const id of [left.id, right.id]) {
      const read = await getCrStore().read(id);
      if (read === null) throw new Error('missing CR');
      await getCrStore().apply(
        id,
        { generation: read.generation, version: read.version, opId: 'merge-priority' },
        { kind: 'mergeOrderRecorded', order },
      );
    }
    const snapshot = await getCrSnapshotService().getSnapshot(left.id, null);
    expect(snapshot?.mergeOrders).toEqual([order]);
    const explained = await read('explain_cr', { changeRequestId: left.id });
    expect(explained).toMatchObject({ mergeOrders: [order], facts: { mergeOrders: [order] } });
  });

  it('explain_cr: facts, problem, workflow, suggestion, redo and pull request together', async () => {
    const yours = await seedChangeRequest(h, {
      title: 'Yours',
      status: 'blocked',
      prUrl: 'https://example.com/pr/7',
    });
    h.store.interactiveTickets.set('t-yours', pendingTicket(crRow(h, yours.id)));
    installTicketWaitFixture(h.store, pendingTicket(crRow(h, yours.id)));

    const explained = await read('explain_cr', { changeRequestId: yours.id });
    expect(explained).toMatchObject({
      changeRequestId: yours.id,
      displayNumber: `CR-${String(yours.number)}`,
      title: 'Yours',
      status: 'blocked',
      changeRequest: { id: yours.id, state: 'yours', cause: { kind: 'ticket_review' } },
      facts: { changeRequestId: yours.id, state: 'yours' },
      redoRequests: [],
      prUrl: 'https://example.com/pr/7',
    });
    expect(explained['says']).toContain('https://example.com/pr/7');
    expect(await read('cr_why', { changeRequestId: yours.id })).toMatchObject({
      changeRequestId: yours.id,
      cause: { kind: 'ticket_review' },
      since: expect.any(String),
    });

    const draft = await seedChangeRequest(h, { title: 'Draft' });
    expect(await read('explain_cr', { changeRequestId: draft.id })).toMatchObject({
      status: 'draft',
      workflow: null,
      problem: null,
      redo: null,
    });

    expect(codeOf(await call('explain_cr', { changeRequestId: MISSING }))).toBe('NOT_FOUND');
  });

  it('cr_changes: every phase merged, and a file needs its phase', async () => {
    const cr = await seedChangeRequest(h);
    expect(await read('cr_changes', { changeRequestId: cr.id })).toMatchObject({
      changeRequestId: cr.id,
      phaseId: null,
      files: [],
      diff: null,
    });
    expect(codeOf(await call('cr_changes', { changeRequestId: cr.id, path: 'a.ts' }))).toBe(
      'PHASE_REQUIRED',
    );
    expect(codeOf(await call('cr_changes', { changeRequestId: MISSING }))).toBe('NOT_FOUND');
  });

  // model-step-tools 0.5: the operator's record read and dry run, pinned on a fixed record before
  // 5.1 routes `cr_record` through `readCrPart` and 3.1 extracts the diagnostic `cr_try_submit` calls.
  it('cr_record and cr_try_submit: a design triage record read whole, a candidate judged, nothing saved', async () => {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Record', requirements: 'x' },
      'tester',
    );
    const stepKey = 'default-cr--design_triage/cycle-1';
    const record = activityRecord(cr.id, {
      activityType: 'design_triage',
      status: 'running',
      completedAt: null,
      inputData: { stepKey },
    });
    h.store.activityRecords.set(record.id, record);
    // The harness seeds its activities as documents; this one as production seeds it.
    const triage = h.store.activities.get('design_triage');
    if (triage === undefined) throw new Error('the harness seeds design_triage');
    h.store.activities.set('design_triage', {
      ...triage,
      structuredContract: 'design_triage@1',
      outputShape: 'structured',
      role: activityTypeDefinition('design_triage')?.role ?? triage.role,
    });

    const whole = await read('cr_record', { changeRequestId: cr.id, activityRecordId: record.id });
    expect(whole).toMatchObject({
      changeRequestId: cr.id,
      activityRecordId: record.id,
      record: { offset: 0, nextOffset: null },
    });
    expect(whole['says']).toContain('design_triage: its whole record');
    const body = JSON.parse((whole['record'] as { text: string }).text) as Record<string, unknown>;
    expect(body).toMatchObject({ id: record.id, activityType: 'design_triage', unavailable: null });
    expect(body['lastRefusal']).toMatchObject({ codes: [], checkIds: [], lastSavedSubmit: null });

    const refused = await read('cr_try_submit', {
      changeRequestId: cr.id,
      activityRecordId: record.id,
      candidate: { nothing: 'a triage verdict holds' },
    });
    expect(refused).toMatchObject({ verdict: { kind: 'schema' } });
    expect(refused['says']).toBe(
      'The real submit checks refuse this candidate. Nothing was saved.',
    );
    // The canned minimal triage: the server fills its rigor (`normalise`), so it is accepted.
    const accepted = await read('cr_try_submit', {
      changeRequestId: cr.id,
      activityRecordId: record.id,
      candidate: nullDesignTriagePayload('minimal'),
    });
    expect(accepted).toMatchObject({ verdict: { kind: 'accepted' } });
    expect(accepted['says']).toBe(
      'The real submit checks accept this candidate. Nothing was saved.',
    );
    expect(h.store.activityRecords.get(record.id)?.outputData).toBeNull();

    expect(
      codeOf(await call('cr_record', { changeRequestId: cr.id, activityRecordId: MISSING })),
    ).toBe('NOT_FOUND');
  });

  // model-step-tools 5.1: `cr_record` reads one part of the record by its owner; today's call
  // (`activityRecordId` alone) keeps its whole-record answer.
  it('cr_record parts: the intake, a record, a refusal naming the parts there are', async () => {
    const cr = await seedChangeRequest(h, { title: 'Parts' });
    const intake = await read('cr_record', { changeRequestId: cr.id, part: 'intake' });
    expect(intake).toMatchObject({ part: 'intake', activityRecordId: null });
    expect(JSON.parse((intake['record'] as { text: string }).text)).toMatchObject({
      changeRequestId: cr.id,
      title: 'Parts',
    });
    const record = activityRecord(cr.id, {
      activityType: 'design_triage',
      inputData: { stepKey: 's/cycle-1' },
    });
    h.store.activityRecords.set(record.id, record);
    expect(
      await read('cr_record', { changeRequestId: cr.id, part: 'record', id: record.id }),
    ).toMatchObject({ part: 'record', activityRecordId: record.id });
    expect(codeOf(await call('cr_record', { changeRequestId: cr.id, part: 'plan' }))).toBe(
      'PART_UNAVAILABLE',
    );
    expect(codeOf(await call('cr_record', { changeRequestId: cr.id }))).toBe('RECORD_REQUIRED');
  });

  it("a run's cr_record reads its upstream and its own attempts, and nothing else", async () => {
    const cr = await seedChangeRequest(h, { title: 'Allowance' });
    const own = activityRecord(cr.id, { activityType: 'design_triage', status: 'running' });
    const earlier = activityRecord(cr.id, { activityType: 'design_triage', status: 'failed' });
    const other = activityRecord(cr.id, { activityType: 'solution_architect' });
    for (const row of [own, earlier, other]) h.store.activityRecords.set(row.id, row);
    const reads = runReadsPorts().runReads({
      changeRequestId: cr.id,
      activityRecordId: own.id,
      activityType: 'design_triage',
      worktreePath: '/nonexistent',
      phaseId: null,
      gateContext: {},
    });
    await expect(reads.crPart('record', earlier.id)).resolves.toMatchObject({ id: earlier.id });
    await expect(reads.crPart('record', other.id)).rejects.toThrow(
      /not one of this run's upstream deliveries or its own attempts/u,
    );
    await expect(reads.crPart('design')).rejects.toThrow(/upstream holds no solution_architect/u);
  });

  it('document (5.2): the run reads the pinned superset from Rogo’s store, null before pinning', async () => {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Pinned', requirements: 'x' },
      'tester',
    );
    if (cr.worktreePath === null) throw new Error('no worktree');
    const reads = runReadsPorts().runReads({
      changeRequestId: cr.id,
      activityRecordId: 'record-x',
      activityType: 'solution_architect',
      worktreePath: cr.worktreePath,
      phaseId: null,
      gateContext: {},
    });
    await expect(reads.pinnedDocuments()).resolves.toBeNull();
    const pinned = { schemaVersion: 1, profileDigest: 'd1', warnings: [], entries: [] };
    const git = getGitService();
    const rel = crDocumentsProfileRel(cr.crNumber, cr.slug);
    // Only in the worktree, never in the store: not pinned, so not what the run reads (the CR
    // folder is never in git; _plans/cr-lands-as-one-commit.md 1.3).
    await git.writeFile(cr.worktreePath, rel, JSON.stringify(pinned));
    await expect(reads.pinnedDocuments()).resolves.toBeNull();
    const retention = getCrDocumentRetention();
    const worktreePath = cr.worktreePath;
    await retention.write({
      changeRequestId: cr.id,
      activityRecordId: null,
      worktreePath,
      path: rel,
      content: JSON.stringify(pinned),
    });
    await expect(reads.pinnedDocuments()).resolves.toMatchObject({ profileDigest: 'd1' });
    // Bytes that do not parse read as not pinned: the run reads its own documents alone.
    await retention.write({
      changeRequestId: cr.id,
      activityRecordId: null,
      worktreePath,
      path: rel,
      content: '{ not json',
    });
    await expect(reads.pinnedDocuments()).resolves.toBeNull();
  });

  it('cr_record part documents (5.9): the step documents, and one file by its path', async () => {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Documents part', requirements: 'x' },
      'tester',
    );
    if (cr.worktreePath === null) throw new Error('no worktree');
    const stepKey = 'default-cr--solution_architect/cycle-1';
    const design = stepFileRel(cr.crNumber, cr.slug, stepKey, 'design.md');
    const record = activityRecord(cr.id, { inputData: { stepKey } });
    h.store.activityRecords.set(record.id, record);
    await getProducedDocumentRepository().save(cr.id, record.id, design, '# The design');
    const index = await read('cr_record', { changeRequestId: cr.id, part: 'documents' });
    expect(index).toMatchObject({ part: 'documents', activityRecordId: null });
    expect(JSON.stringify(index['record'])).toContain(design);
    const one = await read('cr_record', { changeRequestId: cr.id, part: 'documents', id: design });
    expect(JSON.stringify(one['record'])).toContain('# The design');
    // A run lists only its upstream's and its own documents.
    const reads = runReadsPorts().runReads({
      changeRequestId: cr.id,
      activityRecordId: 'another-record',
      activityType: 'release_planner',
      worktreePath: cr.worktreePath,
      phaseId: null,
      gateContext: {},
    });
    await expect(reads.crPart('documents')).resolves.toMatchObject({ documents: [] });
  });

  it('phase_steps (8.4): the plan phase as the plan file holds it, with earlier attempts', async () => {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Phase steps', requirements: 'x' },
      'tester',
    );
    if (cr.worktreePath === null) throw new Error('no worktree');
    const docs = `${cr.worktreePath}/${crDocsDirRel(cr.crNumber, cr.slug)}`;
    await getPlanFileStore().write(
      cr.worktreePath,
      docs,
      planFileSchema.parse({
        version: 1,
        cr: 'CR-1',
        summary: 'Work',
        status: 'in_progress',
        phases: [
          {
            id: 'P1',
            title: 'Work',
            status: 'in_progress',
            satisfies: [],
            files: ['src/a.ts'],
            beyondCode: [],
            steps: [
              {
                id: 'S1',
                title: 'Do it',
                does: ['Do it.'],
                files: ['src/a.ts'],
                doneMeans: ['It is done.'],
                status: 'blocked',
                note: 'needs a key',
              },
            ],
          },
        ],
      }),
      cr.id,
    );
    const earlier = activityRecord(cr.id, {
      activityType: 'developer',
      phaseId: 'phase-1',
      status: 'failed',
      outputData: {
        contractId: 'developer@1',
        payload: { steps: [{ step: 'S1', status: 'blocked', note: 'needs a key' }] },
      },
    });
    h.store.activityRecords.set(earlier.id, earlier);
    const reads = runReadsPorts().runReads({
      changeRequestId: cr.id,
      activityRecordId: 'this-run',
      activityType: 'developer',
      worktreePath: cr.worktreePath,
      crDocsDir: docs,
      phaseId: 'phase-1',
      planPhaseId: 'P1',
      gateContext: {},
    });
    await expect(reads.phaseSteps()).resolves.toMatchObject({
      phase: { id: 'P1' },
      steps: [
        {
          id: 'S1',
          status: 'blocked',
          note: 'needs a key',
          doneMeans: ['It is done.'],
          earlier: [{ attempt: earlier.id, status: 'blocked', note: 'needs a key' }],
        },
      ],
    });
    const none = runReadsPorts().runReads({
      changeRequestId: cr.id,
      activityRecordId: 'this-run',
      activityType: 'developer',
      worktreePath: cr.worktreePath,
      crDocsDir: docs,
      phaseId: null,
      gateContext: {},
    });
    await expect(none.phaseSteps()).rejects.toThrow(/No plan phase is running/u);
  });

  it('cr_documents: the committed documents of each step, and one read by path', async () => {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Documents', requirements: 'x' },
      'tester',
    );
    if (cr.worktreePath === null) throw new Error('no worktree');
    const stepKey = 'default-cr--solution_architect/cycle-1';
    const design = stepFileRel(cr.crNumber, cr.slug, stepKey, 'design.md');
    const git = getGitService();
    await git.writeFile(cr.worktreePath, design, '# The design');
    await git.commitAll(cr.worktreePath, 'design');
    const record = activityRecord(cr.id, { inputData: { stepKey } });
    h.store.activityRecords.set(record.id, record);
    await getProducedDocumentRepository().save(cr.id, record.id, design, '# The design');

    expect(await read('cr_why', { changeRequestId: cr.id })).toMatchObject({
      documents: [{ stepKey, activityRecordId: record.id, path: design }],
    });
    expect(await read('cr_documents', { changeRequestId: cr.id })).toMatchObject({
      documents: [{ stepKey, activityType: 'solution_architect', path: design }],
      file: null,
    });
    expect(
      await read('cr_documents', { changeRequestId: cr.id, stepKey, path: design }),
    ).toMatchObject({
      // cr-assist-tool-limits 2.1: with `path`, the file alone (no index), its page said.
      documents: [],
      file: { path: design, content: '# The design', truncated: false, nextOffset: null },
    });
    expect(
      await read('cr_documents', { changeRequestId: cr.id, path: 'nowhere.md' }),
    ).toMatchObject({ file: { path: 'nowhere.md', content: null } });
    await getProducedDocumentRepository().save(cr.id, randomUUID(), design, '# A later generation');
    await git.writeFile(cr.worktreePath, design, '# A later generation');
    expect(
      await read('cr_documents', {
        changeRequestId: cr.id,
        activityRecordId: record.id,
        path: design,
      }),
    ).toMatchObject({
      documents: [],
      file: { path: design, content: '# The design', truncated: false, nextOffset: null },
    });
  });

  it('cr_events: its events, and with turns the agent trace, the read audited', async () => {
    const cr = await seedChangeRequest(h);
    event(h, cr.id, 'corr-api');
    const record = activityRecord(cr.id, { correlationId: 'corr-worker' });
    h.store.activityRecords.set(record.id, record);
    const now = new Date().toISOString();
    h.agentTraces.rows.push({
      id: randomUUID(),
      agentSessionId: 'session-1',
      activityRecordId: record.id,
      changeRequestId: cr.id,
      correlationId: 'corr-worker',
      turnIndex: 0,
      role: 'assistant',
      text: 'Reading the brief.',
      textBytes: 18,
      toolCalls: [
        { toolUseId: 'u1', name: 'Read', input: {} },
        { toolUseId: 'u2', name: 'submit_design', input: {}, isError: true },
      ],
      tokensInput: 10,
      tokensOutput: 5,
      flags: [],
      startedAt: now,
      endedAt: now,
      createdAt: new Date(),
    });

    expect(await read('cr_events', { changeRequestId: cr.id })).toMatchObject({
      events: [{ type: 'cr.state.changed', correlationId: 'corr-api' }],
      turns: null,
      truncated: false,
    });
    expect(traceAccess()).toEqual([]);
    expect(await read('cr_events', { changeRequestId: cr.id, turns: true })).toMatchObject({
      turns: [
        {
          activityRecordId: record.id,
          activityType: 'solution_architect',
          turnIndex: 0,
          toolCalls: [
            { name: 'Read', isError: false },
            { name: 'submit_design', isError: true },
          ],
          text: 'Reading the brief.',
        },
      ],
    });
    expect(traceAccess()).toEqual([
      {
        changeRequestId: cr.id,
        action: 'list_cr_turns',
        clientId: TEST_IDS.clientId,
        customerId,
        repositoryId: TEST_IDS.repositoryId,
        caller: expect.stringMatching(/^system:/),
        allowed: true,
      },
    ]);
    expect(codeOf(await call('cr_events', { changeRequestId: MISSING }))).toBe('NOT_FOUND');
  });

  it('cr_logs: the api and worker lines of its correlation ids', async () => {
    const cr = await seedChangeRequest(h);
    event(h, cr.id, 'corr-api');
    const record = activityRecord(cr.id, { correlationId: 'corr-worker' });
    h.store.activityRecords.set(record.id, record);
    const apiLine = '{"service":"api","level":"warn","correlationId":"corr-api","msg":"slow"}';
    const workerLine =
      '{"service":"worker","level":"error","correlationId":"corr-worker","msg":"failed"}';
    const logs = getCrLogSource() as FakeCrLogSource;
    logs.add('corr-api', apiLine).add('corr-worker', workerLine).add('corr-other', 'not ours');

    const read1 = await read('cr_logs', { changeRequestId: cr.id });
    expect(read1).toMatchObject({ status: 'ok', reason: null, windowCappedBy: null });
    expect(read1['correlationIds']).toHaveLength(2);
    expect(read1['correlationIds']).toEqual(expect.arrayContaining(['corr-api', 'corr-worker']));
    expect(read1['lines']).toHaveLength(2);
    expect(read1['lines']).toEqual(expect.arrayContaining([apiLine, workerLine]));

    expect(await read('cr_logs', { changeRequestId: cr.id, limit: 1 })).toMatchObject({
      status: 'truncated',
      lines: [expect.any(String)],
    });

    logs.unavailable('Loki did not answer');
    expect(await read('cr_logs', { changeRequestId: cr.id })).toMatchObject({
      status: 'unavailable',
      reason: 'Loki did not answer',
      lines: [],
    });
    expect(codeOf(await call('cr_logs', { changeRequestId: MISSING }))).toBe('NOT_FOUND');
  });

  it('cr_audit: no final record yet, then sealed, then audited', async () => {
    const cr = await seedChangeRequest(h);
    expect(await read('cr_audit', { changeRequestId: cr.id })).toMatchObject({
      changeRequestId: cr.id,
      audit: { state: 'not_recorded' },
    });

    const { recordId } = await writeFixtureRecord(rig.records, {
      crId: cr.id,
      customerId,
      repositoryId: TEST_IDS.repositoryId,
      attempts: [{ id: 'a1', activityType: 'developer' }],
    });
    expect(await read('cr_audit', { changeRequestId: cr.id })).toMatchObject({
      audit: { state: 'pending', recordId },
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
        changeRequestId: cr.id,
        crNumber: cr.number,
        customerId,
        repositoryId: TEST_IDS.repositoryId,
        crStatus: 'completed',
        sealedAt: new Date(),
        complete: true,
        blockingFailed: 1,
        advisoryFailed: 0,
        errored: 0,
        passed: 1,
        checks: [],
        numbers: [{ scope: 'run', key: 'run', metric: 'cost_usd', value: 1.25 }],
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
    const audited = await read('cr_audit', { changeRequestId: cr.id });
    expect(audited).toMatchObject({
      audit: {
        state: 'audited',
        audit: { recordId, changeRequestId: cr.id, blockingFailed: 1, cost: { costUsd: 1.25 } },
      },
    });
    expect(audited['says']).toContain('1 blocking check');
  });

  it('cr_timing: per activity, and the intake that made it', async () => {
    const cr = await seedChangeRequest(h, { title: 'Timed' });
    const timing = getCrTiming() as FakeCrTiming;
    timing.put(
      buildTimingReport({
        cr: { id: cr.id, crNumber: cr.number, title: 'Timed', status: 'completed' },
        records: [
          {
            id: 'rec-1',
            activityType: 'developer',
            phaseId: null,
            status: 'success',
            attemptNumber: 1,
            inputData: { stepKey: 'dev--developer/cycle-2' },
            outputData: null,
            errorMessage: null,
            submitAttempts: null,
            lastRejection: null,
            submitRejections: null,
            sessionPath: null,
            timing: null,
            trigger: null,
            deploySha: null,
            captureReadyAt: null,
            startedAt: at('10:00:00'),
            completedAt: at('10:05:00'),
            agentId: null,
            agent: { taskBudgetTokens: null, maxBudgetUsd: null },
          },
        ],
        phases: [],
        turns: [],
        sessions: [
          {
            id: 's-1',
            activityRecordId: 'rec-1',
            metadata: {},
            apiCostUsd: 0.01,
            model: 'm',
            tokensInput: 0,
            tokensOutput: 0,
          },
        ],
        ownRequests: [],
        routeRequests: [],
        panelAgents: new Map(),
        toolStats: new Map([['rec-1', { calls: 4, submits: 2, rejected: 1 }]]),
        lastRejections: new Map(),
      }),
    );
    timing.putIntake(
      buildIntakeTiming({
        intakeId: 'in-1',
        intake: { number: 3, workItemRef: 'RQ-22', status: 'approved' },
        changeRequests: [{ key: 'a', changeRequestId: cr.id }],
        sessions: [{ startedAt: at('09:00:00'), endedAt: at('09:01:30'), apiCostUsd: 0.5 }],
        turns: 4,
        requests: [],
      }),
    );

    const timed = await read('cr_timing', { changeRequestId: cr.id });
    expect(timed).toMatchObject({
      totals: { criticalPathMs: 300_000 },
      activities: [
        { activityType: 'developer', cycle: 2, submits: 2, rejectedSubmits: 1, seeded: false },
      ],
      intake: { intakeId: 'in-1', number: 3, sessions: 1 },
    });
    expect(timed['text']).toContain(`CR-${String(cr.number)} Timed`);
    expect(timed['text']).toContain('developer');
    expect(codeOf(await call('cr_timing', { changeRequestId: MISSING }))).toBe('NOT_FOUND');
  });

  it('find_cr: the change requests a number names, across repositories and customers', async () => {
    const timing = getCrTiming() as FakeCrTiming;
    const test = TEST_IDS.repositoryId;
    const second = repositoryNamed(h, 'Second Repository', false);
    const elsewhere = repositoryNamed(h, 'Test Repository', true);
    const otherCustomer = [...h.store.customers.values()].at(-1)?.id;
    const cr = (id: string, repositoryId: string, crNumber: number, status: string, d: number) => {
      timing.putCr({
        changeRequestId: id,
        repositoryId,
        crNumber,
        title: `T ${id.slice(-1)}`,
        status,
        createdAt: day(d),
      });
    };
    const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const [inTest, finished, inElsewhere, nine] = ids as [string, string, string, string];
    cr(inTest, test, 4, 'implementation', 3);
    cr(finished, second, 4, 'completed', 1);
    cr(inElsewhere, elsewhere, 4, 'draft', 2);
    cr(nine, test, 9, 'design', 4);

    // One match: its id, which every other tool takes.
    const one = await read('find_cr', { number: 9 });
    expect(one['matches']).toEqual([
      {
        changeRequestId: nine,
        displayNumber: 'CR-9',
        title: `T ${nine.slice(-1)}`,
        repositoryId: test,
        repositoryName: 'Test Repository',
        customerId,
        status: 'design',
      },
    ]);
    expect(one['newest']).toEqual([]);
    expect(one['says']).toContain('CR-9 in Test Repository (design)');

    // The same number in three repositories, newest first; the finished one too.
    const many = await read('find_cr', { number: 4 });
    expect(matched(many)).toEqual([inTest, inElsewhere, finished]);
    expect(many['says']).toContain('Name the repository');

    // A repository name two customers hold: both, each with its customer.
    const named = await read('find_cr', { number: 4, repository: 'test repository' });
    expect(named['matches']).toMatchObject([
      { changeRequestId: inTest, customerId },
      { changeRequestId: inElsewhere, customerId: otherCustomer },
    ]);
    // By id, and a finished change request.
    const byId = await read('find_cr', { number: 4, repository: second });
    expect(byId['matches']).toMatchObject([{ changeRequestId: finished, status: 'completed' }]);

    // None: each repository's newest number instead.
    const none = await read('find_cr', { number: 99 });
    expect(none['matches']).toEqual([]);
    expect(none['newest']).toEqual([
      { repositoryName: 'Second Repository', crNumber: 4 },
      { repositoryName: 'Test Repository', crNumber: 4 },
      { repositoryName: 'Test Repository', crNumber: 9 },
    ]);
    expect(none['says']).toContain('No change request is numbered 99');
    const noneHere = await read('find_cr', { number: 9, repository: 'Second Repository' });
    expect(noneHere['newest']).toEqual([{ repositoryName: 'Second Repository', crNumber: 4 }]);
  });

  it('dispatch_report, dispatch_check and list_permissions: the Dispatcher’s reads', async () => {
    const cr = await seedChangeRequest(h);
    expect(await read('dispatch_report', { customerId })).toMatchObject({
      report: { customerId },
    });
    expect(await read('dispatch_check', { changeRequestId: cr.id })).toMatchObject({
      check: { changeRequestId: cr.id, customerId },
    });
    expect(codeOf(await call('dispatch_check', { changeRequestId: MISSING }))).toBe('NOT_FOUND');
    expect(await read('list_permissions', { customerId })).toMatchObject({
      customerId,
      permissions: [],
    });
  });

  it('redo_preview: what a redo would replace, and the redo requests', async () => {
    const auth = { 'x-test-user': 'tester' };
    const created = await request(h.app).post('/api/dev/change-requests').set(auth).send({
      repositoryId: TEST_IDS.repositoryId,
      title: 'redo me',
      requirements: 'r',
    });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    const started = await request(h.app).post(`/api/change-requests/${id}/start`).set(auth);
    expect(started.status).toBe(202);
    h.store.changeRequests.set(id, { ...crRow(h, id), status: 'plan_review' });
    installProjectedScenario(h.store, id);
    finishStepsBefore(h.store, id);
    h.store.workflowQueryResults.set(`cr-${id}:getStatus`, {
      status: 'plan_review',
      definitionHash: h.store.crDefinitions.get(id)?.hash,
    });

    expect(
      await read('redo_preview', { changeRequestId: id, activityType: 'solution_architect' }),
    ).toMatchObject({
      changeRequestId: id,
      // With the run a redo would replace.
      preview: {
        target: { scope: 'cr', label: 'Solution Architect' },
        runId: currentRunId(h.store, id),
      },
      requests: [],
    });
    expect(
      codeOf(await call('redo_preview', { changeRequestId: id, activityType: 'no_such_step' })),
    ).toBe('CR_NOT_CONTROLLABLE');
  });

  it('conflict_status: none open, and 404 for no change request', async () => {
    const cr = await seedChangeRequest(h);
    expect(await read('conflict_status', { changeRequestId: cr.id })).toMatchObject({
      changeRequestId: cr.id,
      conflict: null,
    });
    expect(codeOf(await call('conflict_status', { changeRequestId: MISSING }))).toBe('NOT_FOUND');
  });

  it('conflict_status: the open merge conflict, every conflict in it, parked on it', async () => {
    const parked = await parkedMergeConflict(h);
    const status = await read('conflict_status', { changeRequestId: parked.crId });
    expect(status).toMatchObject({
      changeRequestId: parked.crId,
      conflict: {
        id: parked.id,
        targetSha: parked.tip,
        oursSha: parked.head,
        conflicts: 2,
        decided: 0,
        parked: true,
        customerId: TEST_IDS.customerId,
      },
    });
    const items = (status['conflict'] as { items: { path: string }[] }).items;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ path: 'src/picker.ts' });
    expect(status['says']).toContain('2 conflicts, and it is parked on it');
  });
});
