// `note_to_run` through `rogo-cr` (_plans/agent-cr-wait-note-and-step-handoff.md 2.5, 2.6): gated —
// the operations System's call files a request naming the running attempt; approved, the note
// goes on that attempt's slot as a manager's; approved after the step moved on, it is STALE and
// nothing is sent. With nothing running it is refused at once, nothing filed.

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getActivityRecordRepository } from '../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import {
  getRunInterventions,
  registerRunInterventions,
  resetRunInterventions,
} from '../../src/change-requests/core/ports/RunInterventions.port.js';
import {
  getStepIns,
  registerStepIns,
  resetStepIns,
} from '../../src/change-requests/core/ports/StepIns.port.js';
import {
  registerStepInService,
  resetStepInService,
  StepInService,
} from '../../src/change-requests/core/step-in/StepInService.js';
import { getLogger } from '../../src/logger.js';
import { TestRunInterventions } from '../_helpers/store-interventions.js';
import { TestStepIns } from '../_helpers/store-records.js';
import { buildTestApp, resetAllPorts, seedChangeRequest, type TestHarness } from './_setup.js';

const PATH = '/api/change-requests/agent-interface/mcp';
const PERSON = { 'x-test-user': 'ada@example.com' };
const SLOT = 'p1--developer/cycle-1';
const REASON = 'The developer is about to redo work S5 no longer needs.';

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

describe('note_to_run over rogo-cr', () => {
  let h: TestHarness;
  let ops: Client;
  let interventions: TestRunInterventions;

  beforeEach(async () => {
    h = buildTestApp();
    interventions = new TestRunInterventions(h.store);
    registerStepIns(new TestStepIns(h.store));
    registerRunInterventions(interventions);
    registerStepInService(
      new StepInService({
        stepIns: getStepIns,
        interventions: getRunInterventions,
        records: getActivityRecordRepository,
        logger: getLogger(),
      }),
    );
    await h.systems.add({
      name: 'Rogo ops bots',
      auth0ClientId: 'ops-client',
      customerId: null,
      createdBy: 'ops',
    });
    if (!h.app.listening) await once(h.app, 'listening');
    const { port } = h.app.address() as AddressInfo;
    ops = new Client({ name: 'spec', version: '0' });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(port)}${PATH}`),
      { requestInit: { headers: { 'x-test-user': 'ops-client@clients' } } },
    );
    await ops.connect(transport as unknown as Parameters<Client['connect']>[0]);
  });

  afterEach(async () => {
    await ops.close();
    resetStepInService();
    resetStepIns();
    resetRunInterventions();
    resetAllPorts();
  });

  function running(crId: string, status = 'in_progress'): string {
    const id = randomUUID();
    const now = new Date();
    h.store.activityRecords.set(id, {
      id,
      changeRequestId: crId,
      phaseId: null,
      activityType: 'developer',
      agentId: null,
      status,
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: {
        activityType: 'developer',
        stepKey: SLOT,
        execution: { mode: 'headless', harness: 'claude_code' },
      },
      outputData: null,
      errorMessage: null,
      correlationId: 'c',
      deliveredSha: null,
      startedAt: now,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    return id;
  }

  async function call(args: Record<string, unknown>) {
    const result = (await ops.callTool({
      name: 'note_to_run',
      arguments: { reason: REASON, ...args },
    })) as ToolResult;
    return { result, body: JSON.parse(result.content[0]?.text ?? '{}') as Record<string, unknown> };
  }

  async function approve(requestId: string): Promise<Record<string, unknown>> {
    const res = await request(h.app).post(`/api/agent-approvals/${requestId}/approve`).set(PERSON);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as Record<string, unknown>;
  }

  it('files a request naming the running attempt; approved, the note goes on its slot', async () => {
    const cr = await seedChangeRequest(h, { title: 'Builds', status: 'implementation' });
    const recordId = running(cr.id);
    const { body } = await call({ changeRequestId: cr.id, text: 'S5 is skipped.' });
    expect(body, JSON.stringify(body)).toMatchObject({ status: 'needs_approval' });
    const requestId = body['requestId'] as string;
    expect((await h.approvals.byId(requestId))?.facts).toMatchObject({
      activityRecordId: recordId,
      activityType: 'developer',
    });

    const approved = await approve(requestId);
    expect(approved, JSON.stringify(approved)).toMatchObject({
      request: { status: 'approved', result: { code: 'done' } },
    });
    expect(interventions.notes.get(`${cr.id}:${SLOT}`)).toEqual([
      expect.objectContaining({ text: 'S5 is skipped.', from: 'manager' }),
    ]);
  });

  it('approved after the step moved on, it is STALE and nothing is sent', async () => {
    const cr = await seedChangeRequest(h, { title: 'Builds', status: 'implementation' });
    const first = running(cr.id);
    const { body } = await call({ changeRequestId: cr.id, text: 'S5 is skipped.' });
    const requestId = body['requestId'] as string;
    const row = h.store.activityRecords.get(first);
    if (row === undefined) throw new Error('no record');
    h.store.activityRecords.set(first, { ...row, status: 'success' });
    running(cr.id);

    expect(await approve(requestId)).toMatchObject({
      request: { status: 'failed', result: { code: 'stale' } },
    });
    expect(interventions.notes.size).toBe(0);
  });

  it('with nothing running, it is refused at once and nothing is filed', async () => {
    const cr = await seedChangeRequest(h, { title: 'Builds', status: 'implementation' });
    const { result, body } = await call({ changeRequestId: cr.id, text: 'x' });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(body)).toContain('NOT_RUNNING');
  });
});
