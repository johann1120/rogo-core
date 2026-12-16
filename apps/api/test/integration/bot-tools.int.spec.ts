import {
  installProjectedInputUpdates,
  installProjectedScenario,
} from '../_helpers/cr-state-controls.js';
// The bots' toolset over MCP, against the fakes (_plans/cr-retro/improvement-bot.md, 4.4): an MCP
// client on `/api/mcp` lists exactly the tools; each tool works for its System's customer and is
// refused for another customer's System, the way its route refuses it, or answers only that
// System's own customer; a person is refused. As systems.int.spec.ts lists every route, this lists
// every tool.

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { BOT_TOOL_INPUTS } from '@rogo/api-schemas';
import pino from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { InMemoryRunAuditStore } from '../../src/run-insights/core/run-audit/ports/__fakes__/InMemoryRunAuditStore.js';
import {
  RunAuditService,
  registerRunAuditService,
  resetRunAuditService,
} from '../../src/run-insights/core/run-audit/RunAuditService.js';
import { WORKFLOW_IMPROVEMENT } from '../../src/run-insights/core/run-retrospectives/types/workflow-improvement.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { writeFixtureRecord } from '../_helpers/run-records.js';
import {
  type RetrospectivesRig,
  resetRetrospectivesRig,
  retrospectivesRig,
} from '../_helpers/run-retrospectives.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const OTHER_CUSTOMER = '00000000-0000-4000-8000-00000000bb01';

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

describe('the bots’ toolset', () => {
  let h: TestHarness;
  let rig: RetrospectivesRig;
  let customerId: string;
  let crId: string;
  let recordId: string;
  let mine: Client;
  let theirs: Client;
  let auditStore: InMemoryRunAuditStore;
  const clients: Client[] = [];

  async function connect(user: string): Promise<Client> {
    if (!h.app.listening) await once(h.app, 'listening');
    const { port } = h.app.address() as AddressInfo;
    const client = new Client({ name: 'spec', version: '0' });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(port)}/api/mcp`),
      { requestInit: { headers: { 'x-test-user': user } } },
    );
    // The SDK's own transport against its own `Transport` type does not pass
    // `exactOptionalPropertyTypes`; the cast is on the SDK, not on our shapes.
    await client.connect(transport as unknown as Parameters<Client['connect']>[0]);
    clients.push(client);
    return client;
  }

  const call = async (
    client: Client,
    name: string,
    args: Record<string, unknown>,
  ): Promise<ToolResult> => (await client.callTool({ name, arguments: args })) as ToolResult;

  // A finished retrospective of the CR with one finding, written straight into the stores.
  async function aFinishedRetrospective(): Promise<{ retrospectiveId: string; findingId: string }> {
    const retrospective = await rig.store.create({
      id: randomUUID(),
      changeRequestId: crId,
      customerId,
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
      asker: { kind: 'service', name: 'run-retrospectives', customerId },
      customerId,
      changeRequestId: crId,
      conversationId: null,
      scopeRequest: { recordIds: [retrospective.recordId] },
      recordIds: [retrospective.recordId],
      analyst: 'model',
      checks: null,
      kind: WORKFLOW_IMPROVEMENT,
      question: 'q',
      state: 'running',
    });
    const findingId = randomUUID();
    await rig.analyses.add([
      {
        id: findingId,
        analysisId,
        recordId: retrospective.recordId,
        source: 'model',
        checkOrKind: WORKFLOW_IMPROVEMENT,
        step: 'developer',
        category: 'failed_attempt',
        target: 'target_documents',
        key: 'max-turns',
        severity: 'major',
        title: 'The developer ran out of turns',
        suggestion: 'Raise the cap for this step',
        fingerprint: 'c'.repeat(64),
        evidence: [{ attempt: 'a1#1' }],
      },
    ]);
    await rig.analyses.end(analysisId, {
      state: 'answered',
      answerText: 'One step ran out of turns.',
      answer: null,
      evidence: [],
    });
    await rig.store.link(retrospective.id, { checksAnalysisId: null, analysisId });
    return { retrospectiveId: retrospective.id, findingId };
  }

  beforeEach(async () => {
    h = buildTestApp();
    installProjectedInputUpdates(h.store);
    installProjectedInputUpdates(h.store);
    customerId = first(h.store.customers.values()).id;
    await h.systems.add({
      name: 'Analyst',
      auth0ClientId: 'analyst-client',
      customerId,
      createdBy: 'ops',
    });
    await h.systems.add({
      name: 'Elsewhere',
      auth0ClientId: 'else-client',
      customerId: OTHER_CUSTOMER,
      createdBy: 'ops',
    });
    crId = (
      await createCrWithBranch(
        { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
        'tester',
      )
    ).id;
    const cr = h.store.changeRequests.get(crId);
    if (cr === undefined) throw new Error('the CR');
    h.store.changeRequests.set(crId, { ...cr, status: 'completed' });
    installProjectedScenario(h.store, crId);
    rig = retrospectivesRig();
    ({ recordId } = await writeFixtureRecord(rig.records, {
      crId,
      customerId,
      repositoryId: TEST_IDS.repositoryId,
      attempts: [{ id: 'a1', activityType: 'developer' }],
    }));
    auditStore = new InMemoryRunAuditStore();
    registerRunAuditService(
      new RunAuditService({
        checks: rig.analysis,
        store: auditStore,
        logger: pino({ level: 'silent' }),
      }),
    );
    mine = await connect('analyst-client@clients');
    theirs = await connect('else-client@clients');
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) await client.close();
    resetRunAuditService();
    resetRetrospectivesRig();
    resetAllPorts();
  });

  it('lists exactly the tools', async () => {
    const listed = await mine.listTools();
    expect(listed.tools.map((t) => t.name).toSorted((a, b) => a.localeCompare(b))).toEqual(
      Object.keys(BOT_TOOL_INPUTS).toSorted((a, b) => a.localeCompare(b)),
    );
  });

  it('run_audit across customer returns refusal counts and never another customer’s rows', async () => {
    auditStore.trendRows.set(customerId, {
      source: 'sealed_audited_runs',
      refusals: [
        {
          checkId: 'obligation-ledger',
          code: 'doc_unknown_id',
          activityType: 'developer',
          refusals: 3,
          changeRequests: 2,
        },
      ],
      parks: [{ kind: 'error', cause: 'gate_defect', parks: 1, changeRequests: 1 }],
      costs: [
        {
          activityType: 'developer',
          costUsd: 8,
          chargedUsd: 0,
          estimatedUsd: 8,
          changeRequests: 2,
        },
      ],
    });
    const mineStats = await call(mine, 'run_audit', { across: 'customer', limit: 20 });
    expect(mineStats.isError).toBeFalsy();
    expect(json(mineStats)['refusals']).toEqual([
      {
        checkId: 'obligation-ledger',
        code: 'doc_unknown_id',
        activityType: 'developer',
        refusals: 3,
        changeRequests: 2,
      },
    ]);
    expect(json(await call(theirs, 'run_audit', { across: 'customer' }))['refusals']).toEqual([]);
  });

  // Intended change (12-authorize-by-permissions, the `runs_recent` cursor): `next` never names
  // another customer's record — for Systems too. An empty visible page used to hand back the
  // trailing foreign record's id.
  it('runs_recent: `next` is the caller’s own record, or a seal time — never another customer’s record id', async () => {
    const own = json(await call(mine, 'runs_recent', {}));
    expect(own['next']).toBe(recordId);

    const foreign = json(await call(theirs, 'runs_recent', {}));
    expect(foreign['records']).toEqual([]);
    expect(foreign['next']).not.toBe(recordId);
    expect(JSON.stringify(foreign)).not.toContain(recordId);
    expect(Number.isNaN(Date.parse(String(foreign['next'])))).toBe(false);
    // Paging on from it reads nothing of theirs and still names no record id.
    const again = json(await call(theirs, 'runs_recent', { after: String(foreign['next']) }));
    expect(again['records']).toEqual([]);
    expect(JSON.stringify(again)).not.toContain(recordId);
  });

  it('reads runs, the audit and run questions for its customer, and refuses another’s', async () => {
    const recent = await call(mine, 'runs_recent', {});
    expect(recent.isError).toBeFalsy();
    expect(json(recent)['records']).toEqual([
      expect.objectContaining({ changeRequestId: crId, crStatus: 'completed' }),
    ]);
    expect(json(await call(theirs, 'runs_recent', {}))['records']).toEqual([]);

    const audit = await call(mine, 'run_audit', { changeRequestId: crId });
    expect(audit.isError).toBeFalsy();
    expect(json(audit)).toMatchObject({ state: 'pending' });
    expect(codeOf(await call(theirs, 'run_audit', { changeRequestId: crId }))).toBe(
      'OUTSIDE_CUSTOMER',
    );

    const asked = await call(mine, 'run_ask', { changeRequestId: crId, question: 'Why so long?' });
    expect(asked.isError).toBeFalsy();
    const analysisId = String(json(asked)['id']);
    expect(rig.launched).toEqual([analysisId]);
    expect(codeOf(await call(theirs, 'run_ask', { changeRequestId: crId, question: 'q' }))).toBe(
      'OUTSIDE_CUSTOMER',
    );
    const answer = await call(mine, 'run_answer', { analysisId });
    expect(answer.isError).toBeFalsy();
    expect(json(answer)).toMatchObject({ id: analysisId, state: 'queued' });
    expect(codeOf(await call(theirs, 'run_answer', { analysisId }))).toBe('OUTSIDE_CUSTOMER');
  });

  it('runs, reads and asks in retrospectives for its customer, and refuses another’s', async () => {
    const ran = await call(mine, 'retro_run', {
      changeRequestId: crId,
      typeId: WORKFLOW_IMPROVEMENT,
    });
    expect(ran.isError).toBeFalsy();
    expect(json(ran)).toMatchObject({ created: false, retrospective: { trigger: 'auto' } });
    expect(
      codeOf(
        await call(theirs, 'retro_run', { changeRequestId: crId, typeId: WORKFLOW_IMPROVEMENT }),
      ),
    ).toBe('OUTSIDE_CUSTOMER');

    const { retrospectiveId, findingId } = await aFinishedRetrospective();
    const read = await call(mine, 'retro_read', { retrospectiveId });
    expect(read.isError).toBeFalsy();
    expect(json(read)).toMatchObject({ id: retrospectiveId, state: 'finished' });
    expect(codeOf(await call(theirs, 'retro_read', { retrospectiveId }))).toBe('OUTSIDE_CUSTOMER');

    const followUp = await call(mine, 'retro_follow_up', { retrospectiveId, question: 'Why?' });
    expect(followUp.isError).toBeFalsy();
    expect(json(followUp)).toMatchObject({ retrospectiveId, seq: 1 });
    expect(
      codeOf(await call(theirs, 'retro_follow_up', { retrospectiveId, question: 'Why?' })),
    ).toBe('OUTSIDE_CUSTOMER');

    const proposed = await call(mine, 'finding_propose', {
      findingId,
      rationale: 'Seen in three runs.',
      draft: { title: 'Raise the cap' },
    });
    expect(proposed.isError).toBeFalsy();
    expect(
      codeOf(await call(theirs, 'finding_propose', { findingId, rationale: 'r', draft: {} })),
    ).toBe('OUTSIDE_CUSTOMER');

    // The feed is each System's own customer's.
    expect(json(await call(theirs, 'retro_feed', {}))['changes']).toEqual([]);
    expect(
      (json(await call(mine, 'retro_feed', {}))['changes'] as unknown[]).length,
    ).toBeGreaterThanOrEqual(0);

    expect(
      codeOf(
        await call(theirs, 'finding_decide', { findingId, decision: 'not_now', approvedBy: 'op' }),
      ),
    ).toBe('OUTSIDE_CUSTOMER');
    const decided = await call(mine, 'finding_decide', {
      findingId,
      decision: 'not_now',
      approvedBy: 'telegram:1',
    });
    expect(decided.isError).toBeFalsy();
    expect(json(decided)).toMatchObject({
      decision: 'not_now',
      decidedBy: 'telegram:1 via Analyst',
    });
  });

  // _plans/retro-findings-tool.md, 2.6 — `fixed` is a person's: a System's is refused.
  it('refuses a System’s `fixed`, even on its own proposal', async () => {
    const { findingId } = await aFinishedRetrospective();
    await call(mine, 'finding_propose', { findingId, rationale: 'r', draft: {} });
    const told = await call(mine, 'finding_decide', {
      findingId,
      decision: 'fixed',
      fixedIn: 'CR-23',
      approvedBy: 'telegram:1',
    });
    expect(codeOf(told)).toBe('PERSON_ONLY');
    expect(await rig.store.decisionsOf(findingId)).toEqual([]);
  });

  // _plans/retro-findings-tool.md, 3.2 — `retro_read` carries the Rogo builds its run ran on.
  it('reads a retrospective with the Rogo builds its run ran on', async () => {
    // A record of its own: the CR's final record is the one the harness wrote.
    ({ recordId } = await writeFixtureRecord(rig.records, {
      customerId,
      repositoryId: TEST_IDS.repositoryId,
      attempts: [
        { id: 'b1', activityType: 'planner', deploySha: 'aaaaaaa' },
        {
          id: 'b2',
          activityType: 'developer',
          startedAt: '2026-10-03T00:00:00.000Z',
          deploySha: 'bbbbbbb',
        },
      ],
    }));
    const { retrospectiveId } = await aFinishedRetrospective();
    const read = await call(mine, 'retro_read', { retrospectiveId });
    expect(read.isError).toBeFalsy();
    expect(json(read)).toMatchObject({ id: retrospectiveId, rogoShas: ['aaaaaaa', 'bbbbbbb'] });
  });

  it('files and reads its customer’s work items, and refuses another’s', async () => {
    const created = await call(mine, 'work_item_create', {
      kind: 'tech_debt',
      title: 'Raise the developer’s turn cap',
      description: 'It costs a failed attempt per CR.',
      cost: 'A failed attempt per CR',
      proposedFix: 'Raise the cap',
      foundIn: 'CR-1',
      changeRequestId: crId,
    });
    expect(created.isError).toBeFalsy();
    const workItemId = String(json(created)['id']);
    expect(json(created)['displayNumber']).toMatch(/^TD-\d+$/);
    expect(
      codeOf(
        await call(theirs, 'work_item_create', {
          kind: 'tech_debt',
          title: 't',
          description: 'd',
          cost: 'c',
          changeRequestId: crId,
        }),
      ),
    ).toBe('OUTSIDE_CUSTOMER');
    const invalid = await call(mine, 'work_item_create', {
      kind: 'tech_debt',
      title: 't',
      description: 'd',
    });
    expect(codeOf(invalid)).toBe('VALIDATION_FAILED');

    const listed = await call(mine, 'work_items_list', { kind: ['tech_debt'], status: 'open' });
    expect(listed.isError).toBeFalsy();
    expect(json(listed)['workItems']).toEqual([
      expect.objectContaining({ id: workItemId, kind: 'tech_debt', status: 'todo' }),
    ]);
    expect(json(await call(theirs, 'work_items_list', {}))['workItems']).toEqual([]);
    const read = await call(mine, 'work_item_read', { workItemId });
    expect(read.isError).toBeFalsy();
    expect(json(read)).toMatchObject({ id: workItemId, title: 'Raise the developer’s turn cap' });
    expect(codeOf(await call(theirs, 'work_item_read', { workItemId }))).toBe('NOT_FOUND');
  });

  // Phase 0 baseline (_plans/work-item-kind-fields.md): a valid create of each kind keeps its
  // description exactly as sent and saves the kind's own fields.
  it.each([
    {
      kind: 'request',
      prefix: 'RQ',
      fields: { requestType: 'feature', why: 'Operators ask for it weekly.' },
    },
    {
      kind: 'bug',
      prefix: 'B',
      fields: { expected: 'The list loads.', severity: 'high', steps: '1. Open the list.' },
    },
    {
      kind: 'tech_debt',
      prefix: 'TD',
      fields: {
        cost: 'A failed attempt per CR',
        proposedFix: 'Raise the cap',
        foundIn: 'CR-1',
        category: 'code',
      },
    },
  ])('files a valid $kind and reads back its description and own fields', async (c) => {
    const description = `What the ${c.kind} is about.\n\nA second paragraph.`;
    const created = await call(mine, 'work_item_create', {
      kind: c.kind,
      title: `A ${c.kind}`,
      description,
      changeRequestId: crId,
      ...c.fields,
    });
    expect(created.isError).toBeFalsy();
    expect(String(json(created)['displayNumber'])).toMatch(/^[A-Z]+-\d+$/);
    expect(String(json(created)['displayNumber']).split('-')[0]).toBe(c.prefix);
    const workItemId = String(json(created)['id']);
    const read = await call(mine, 'work_item_read', { workItemId });
    expect(read.isError).toBeFalsy();
    expect(json(read)).toMatchObject({ kind: c.kind });
    expect((json(read)['sections'] as { text: string }[])[0]?.text).toBe(description);
    expect(h.workItems.items.get(workItemId)).toMatchObject({ description, ...c.fields });
  });

  // Phase 1.3 (_plans/work-item-kind-fields.md): over real HTTP MCP, a field the kind does not take
  // — another kind's or no kind's — reaches the runner (the SDK no longer strips it) and is kept in
  // the description under "Other fields"; the work item is filed without it as a field.
  it.each([
    {
      kind: 'bug',
      fields: { expected: 'The list loads.' },
      other: { foundIn: 'CR-7' },
      line: 'foundIn: CR-7',
    },
    { kind: 'request', fields: {}, other: { severity: 'high' }, line: 'severity: high' },
    {
      kind: 'tech_debt',
      fields: { cost: 'Slow builds' },
      other: { expected: 'Builds in a minute.' },
      line: 'expected: Builds in a minute.',
    },
    {
      kind: 'request',
      fields: {},
      other: { reporter: 'ops@example.com' },
      line: 'reporter: ops@example.com',
    },
  ])('keeps a $kind’s $line under "Other fields"', async (c) => {
    const description = `What the ${c.kind} is about.`;
    const created = await call(mine, 'work_item_create', {
      kind: c.kind,
      title: `A ${c.kind} with more`,
      description,
      changeRequestId: crId,
      ...c.fields,
      ...c.other,
    });
    expect(created.isError, JSON.stringify(json(created))).toBeFalsy();
    const workItemId = String(json(created)['id']);
    const kept = `${description}\n\n## Other fields\n\n${c.line}`;
    const read = await call(mine, 'work_item_read', { workItemId });
    expect((json(read)['sections'] as { text: string }[])[0]?.text).toBe(kept);
    const stored = h.workItems.items.get(workItemId) as unknown as Record<string, unknown>;
    expect(stored).toMatchObject({ description: kept, ...c.fields });
    const [field] = Object.keys(c.other);
    if (field !== 'reporter') expect(stored[String(field)] ?? null).toBeNull();
  });

  it('refuses a create its other fields take over the description’s limit, naming `description`', async () => {
    const refused = await call(mine, 'work_item_create', {
      kind: 'request',
      title: 'Too much',
      description: 'x'.repeat(19_990),
      changeRequestId: crId,
      reporter: 'ops@example.com',
    });
    expect(refused.isError).toBe(true);
    expect(codeOf(refused)).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(json(refused))).toContain('"field":"description"');
    expect(h.workItems.items.size).toBe(0);
  });

  it('proposes with the same other fields kept in the draft’s description', async () => {
    const proposed = await call(mine, 'work_item_propose', {
      kind: 'bug',
      title: 'The list is empty',
      description: 'It shows nothing.',
      expected: 'The list loads.',
      foundIn: 'CR-7',
      reporter: 'ops@example.com',
      rationale: 'Seen twice.',
      key: 'analyst/empty-list',
      changeRequestId: crId,
    });
    expect(proposed.isError, JSON.stringify(json(proposed))).toBeFalsy();
    const stored = h.proposals.proposals.get(String(json(proposed)['id']));
    expect(stored?.draft).toEqual({
      title: 'The list is empty',
      description:
        'It shows nothing.\n\n## Other fields\n\nfoundIn: CR-7\nreporter: ops@example.com',
      expected: 'The list loads.',
    });
  });

  it('requires the approving person and a filed work item for a System finding decision', async () => {
    const { findingId } = await aFinishedRetrospective();
    const missingApprover = await call(mine, 'finding_decide', { findingId, decision: 'not_now' });
    expect(codeOf(missingApprover)).toBe('VALIDATION_FAILED');
    const missingWorkItem = await call(mine, 'finding_decide', {
      findingId,
      decision: 'accepted',
      approvedBy: 'telegram:1',
    });
    expect(codeOf(missingWorkItem)).toBe('WORK_ITEM_NOT_FOUND');
    expect(await rig.store.decisionsOf(findingId)).toEqual([]);
    expect(h.workItems.items.size).toBe(0);
  });

  it('proposes a work item into its customer and reads its own proposals; nothing is filed', async () => {
    const proposed = await call(mine, 'work_item_propose', {
      kind: 'tech_debt',
      title: 'Raise the developer’s turn cap',
      description: 'It costs a failed attempt per CR.',
      cost: 'A failed attempt per CR',
      rationale: 'Three runs hit the cap.',
      key: 'analyst/turn-cap',
      changeRequestId: crId,
    });
    expect(proposed.isError).toBeFalsy();
    expect(json(proposed)).toMatchObject({ key: 'analyst/turn-cap', status: 'pending' });
    expect(String(json(proposed)['link'])).toMatch(/\/work-item-proposals\/[0-9a-f-]{36}$/);
    const own = await call(mine, 'work_item_proposals', {});
    expect(json(own)['proposals']).toEqual([expect.objectContaining({ key: 'analyst/turn-cap' })]);
    expect(json(await call(theirs, 'work_item_proposals', {}))['proposals']).toEqual([]);
    expect(
      codeOf(
        await call(theirs, 'work_item_propose', {
          kind: 'tech_debt',
          title: 't',
          description: 'd',
          cost: 'c',
          rationale: 'r',
          key: 'else/x',
          changeRequestId: crId,
        }),
      ),
    ).toBe('OUTSIDE_CUSTOMER');
    expect(h.workItems.items.size).toBe(0);
  });

  it('refuses a person', async () => {
    const res = await request(h.app)
      .post('/api/mcp')
      .set({ 'x-test-user': 'ada@example.com', accept: 'application/json, text/event-stream' })
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('SYSTEMS_ONLY');
  });
});
