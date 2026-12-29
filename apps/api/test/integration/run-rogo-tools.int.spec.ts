import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CatalogRogoTools } from '../../src/agent-execution/core/conversations/run-tools-guard.js';
import type { RogoToolsRun } from '../../src/agent-execution/core/ports/RogoTools.port.js';
import { getApprovalService } from '../../src/platform/core/agent-approvals/ApprovalService.js';
import { getToolset } from '../../src/platform/core/agent-toolsets/Toolsets.port.js';

import TOOLS from '../fixtures/tool-baseline.json' with { type: 'json' };
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId, projectId } = TEST_IDS;
const OTHER_CUSTOMER = '00000000-0000-4000-8000-0000000000ff';
const ADA = { 'x-test-user': 'ada@example.com' };

describe('a headless run’s calls of Rogo’s tools', () => {
  let h: TestHarness;
  let run: RogoToolsRun;
  let crId: string;
  const tools = new CatalogRogoTools();

  beforeEach(async () => {
    h = buildTestApp();
    crId = (await seedChangeRequest(h)).id;
    run = { runId: randomUUID(), changeRequestId: crId, customerId: null, readOnly: false };
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetAllPorts();
  });

  async function workItem(): Promise<string> {
    const res = await request(h.app)
      .post('/api/work-items')
      .set(ADA)
      .send({
        clientId,
        customerId,
        kind: 'request',
        title: 'Show the VAT number on invoices',
        description: 'Every invoice shows it.',
        acceptanceCriteria: 'The invoice shows the VAT number',
        projectIds: [projectId],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return (res.body.data as { id: string }).id;
  }

  it('is offered every tool a chat agent is, but the Rogo-wide ones that name no customer', async () => {
    const offered = new Set((await tools.list(run)).map(({ tool }) => tool));
    const left = TOOLS.person.filter((tool) => !offered.has(tool));
    expect(left).toMatchInlineSnapshot(`
      [
        "rogo-cr.recover_cr",
        "rogo-ops.providers_list",
        "rogo-ops.provider_models",
        "rogo-ops.provider_history",
        "rogo-ops.agents_list",
        "rogo-ops.assignments_global",
        "rogo-ops.subscriptions_list",
        "rogo-ops.run_costs",
        "rogo-ops.retro_findings",
        "rogo-ops.improvements_read",
        "rogo-ops.improvements_history",
        "rogo-ops.deployed",
        "rogo-ops.deployment",
      ]
    `);
  });

  it('describes a tool without the customer it is held to', async () => {
    const [described] = await tools.describe(run, ['explain_work_item']);
    expect(described?.tool).toBe('rogo-work.explain_work_item');
    expect(JSON.stringify(described?.input)).toContain('"id"');
    expect(JSON.stringify(described?.input)).not.toContain('customerId');
    await expect(tools.describe(run, ['nothing_such'])).rejects.toMatchObject({
      code: 'UNKNOWN_TOOL',
    });
  });

  it('reads its own customer, whatever customer it names', async () => {
    const id = await workItem();
    const listed = await tools.call(run, 'list_work_items', { customerId: OTHER_CUSTOMER });
    expect(JSON.stringify(listed)).toContain('Show the VAT number on invoices');
    expect(JSON.stringify(await tools.call(run, 'explain_work_item', { id }))).toContain(
      'Every invoice shows it.',
    );
    await expect(tools.call(run, 'explain_cr', { changeRequestId: crId })).resolves.toBeDefined();
  });

  it('cannot read a subject that is not its customer’s', async () => {
    const elsewhere = { ...run, changeRequestId: null, customerId: OTHER_CUSTOMER };
    const id = await workItem();
    await expect(tools.call(elsewhere, 'explain_work_item', { id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(
      tools.call(elsewhere, 'explain_cr', { changeRequestId: crId }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    for (const [tool, args] of [
      ['find_cr', { number: 1 }],
      ['answer_cr_now', { cr: 1 }],
      ['list_work_items', {}],
      ['whats_waiting', {}],
      ['list_crs', {}],
    ] as const) {
      const said = await tools
        .call(elsewhere, tool, { ...args, customerId })
        .then((answer) => JSON.stringify(answer))
        .catch(String);
      expect(said, tool).not.toContain(crId);
      expect(said, tool).not.toContain('VAT number');
    }
  });

  it('an act that needs a person is filed, and runs once a person approves it', async () => {
    const id = await workItem();
    const filed = (await tools.call(run, 'edit_work_item', {
      workItemId: id,
      title: 'Show the VAT number on every invoice',
      reason: 'The design covers all of them.',
    })) as { status: string; requestId: string };
    expect(filed.status).toBe('needs_approval');
    expect((await getApprovalService().get(filed.requestId))?.requestedBy).toBe(
      `system:run:${run.runId}`,
    );
    const approved = await request(h.app)
      .post(`/api/agent-approvals/${filed.requestId}/approve`)
      .set(ADA);
    expect(approved.body.data.request.status, JSON.stringify(approved.body)).toBe('approved');
    expect(JSON.stringify(await tools.call(run, 'explain_work_item', { id }))).toContain(
      'on every invoice',
    );
  });

  it('an act only a person can make is made by the person who approves it', async () => {
    const filed = (await tools.call(run, 'work_item_create', {
      kind: 'request',
      title: 'Rounding is off by a cent',
      description: 'Totals are rounded per line.',
      acceptanceCriteria: 'Totals match the invoice',
      changeRequestId: crId,
      projectIds: [projectId],
    })) as { status: string; requestId: string };
    expect(filed.status).toBe('needs_approval');
    const approved = await request(h.app)
      .post(`/api/agent-approvals/${filed.requestId}/approve`)
      .set(ADA);
    expect(approved.body.data.request.status, JSON.stringify(approved.body)).toBe('approved');
    const listed = await request(h.app).get(`/api/work-items?customerId=${customerId}`).set(ADA);
    expect(JSON.stringify(listed.body)).toContain('Rounding is off by a cent');
  });

  it('withdraws its own request, and nobody else’s', async () => {
    const id = await workItem();
    const { requestId } = (await tools.call(run, 'work_item_delete', {
      workItemId: id,
      reason: 'Filed twice.',
    })) as { requestId: string };
    const other = { ...run, runId: randomUUID() };
    await expect(tools.call(other, 'withdraw_request', { requestId })).rejects.toBeDefined();
    expect(await tools.call(run, 'withdraw_request', { requestId })).toMatchObject({
      changed: true,
    });
  });

  it('never changes its own change request alone, though the policy lets a System', async () => {
    const tool = getToolset('rogo-cr').tools.find(({ name }) => name === 'skip_step');
    if (tool?.act === undefined) throw new Error('no skip_step');
    vi.spyOn(tool.act, 'decide').mockResolvedValue({ decision: 'alone', reason: 'recorded' });
    const file = vi.spyOn(tool.act, 'request').mockResolvedValue({
      status: 'needs_approval',
      requestId: 'r',
      summary: 'Skip S2',
      approveUrl: 'http://web.test/approvals/r',
      policy: 'recorded',
      expiresAt: new Date(),
      created: true,
    });
    const args = { changeRequestId: crId, stepId: 'S2', reason: 'Covered.' };
    expect(await tools.call(run, 'skip_step', args)).toMatchObject({ status: 'needs_approval' });
    expect(file).toHaveBeenCalledTimes(1);
  });

  it('a read-only run is offered reads alone and refused an act', async () => {
    const reader = { ...run, readOnly: true };
    const effects = (await tools.list(reader)).map(({ effect }) => effect);
    expect(new Set(effects)).toEqual(new Set(['read']));
    await expect(
      tools.call(reader, 'work_item_delete', { workItemId: await workItem(), reason: 'x' }),
    ).rejects.toMatchObject({ code: 'UNKNOWN_TOOL' });
  });
});
