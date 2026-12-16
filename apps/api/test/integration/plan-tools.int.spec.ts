// The plan tools through the editor's MCP router on the real Express app
// (_plans/plans-in-rogo-work-units.md, Phase 4): `plan_context` names what a plan is written against;
// `plan_grid_check` parses the plan's text, runs the rules, asks the fit judge once and keeps the
// check; a repeat returns the kept check with no model call; another customer's repository is
// refused before the service.

import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { cleanPlanFit, nativePlanFixture } from '../_helpers/native-plan.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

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

const clean = cleanPlanFit;

describe('plan_context and plan_grid_check, through the editor MCP router', () => {
  let h: TestHarness;
  const clients: Client[] = [];
  let planText: string;

  async function connect(): Promise<Client> {
    if (!h.app.listening) await once(h.app, 'listening');
    const { port } = h.app.address() as AddressInfo;
    const mcp = new Client({ name: 'spec', version: '0' });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(port)}${PATH}`),
      { requestInit: { headers: { 'x-test-user': ADA, 'x-rogo-client': 'claude_code' } } },
    );
    // The SDK's own transport against its own `Transport` type does not pass
    // `exactOptionalPropertyTypes`; the cast is on the SDK, not on our shapes.
    await mcp.connect(transport as unknown as Parameters<Client['connect']>[0]);
    clients.push(mcp);
    return mcp;
  }

  const call = async (mcp: Client, name: string, args: Record<string, unknown>) =>
    (await mcp.callTool({ name, arguments: args })) as ToolResult;

  beforeEach(async () => {
    h = buildTestApp();
    planText = (await nativePlanFixture(h, ADA)).text;
  });

  afterEach(async () => {
    for (const mcp of clients.splice(0)) await mcp.close();
    resetAllPorts();
  });

  it('lists both to a person in their editor', async () => {
    const mcp = await connect();
    const names = (await mcp.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['plan_context', 'plan_grid_check']));
    const check = (await mcp.listTools()).tools.find((t) => t.name === 'plan_grid_check');
    expect(check?.description).toMatch(/model call/);
  });

  it('plan_context names the product, the project, the features and the functional areas', async () => {
    const mcp = await connect();
    const result = await call(mcp, 'plan_context', {
      customerId: TEST_IDS.customerId,
      repositoryId: TEST_IDS.repositoryId,
    });
    expect(result.isError, JSON.stringify(result)).toBeFalsy();
    expect(json(result)).toMatchObject({
      repository: { id: TEST_IDS.repositoryId, name: 'Test Repository' },
      product: { id: TEST_IDS.productId, name: 'Test Product' },
      project: { id: TEST_IDS.projectId, name: 'Test Project' },
      productAreas: [{ title: 'Billing exports', description: null, openWorkItems: [] }],
      functionalAreas: [
        { id: 'invoicing', name: 'Billing exports' },
        { id: 'refunds', name: 'Refunds' },
      ],
      codeMap: { status: 'ok' },
    });
  });

  it('plan_grid_check checks the plan once and returns the kept check after', async () => {
    h.product.planJudge.answer(clean());
    const mcp = await connect();
    const args = {
      customerId: TEST_IDS.customerId,
      repositoryId: TEST_IDS.repositoryId,
      planPath: '_plans/invoice-exports.md',
      planText,
    };
    const first = await call(mcp, 'plan_grid_check', args);
    expect(first.isError, JSON.stringify(first)).toBeFalsy();
    const checked = json(first);
    expect(checked).toMatchObject({ errors: [], warnings: [], fit: { status: 'checked' } });
    expect(checked['checkId']).toEqual(expect.any(String));
    const again = json(await call(mcp, 'plan_grid_check', args));
    expect(again).toEqual(checked);
    expect(h.product.planJudge.questions).toHaveLength(1);
  });

  it('reports the rules’ errors and asks no judge', async () => {
    const mcp = await connect();
    const result = json(
      await call(mcp, 'plan_grid_check', {
        customerId: TEST_IDS.customerId,
        repositoryId: TEST_IDS.repositoryId,
        planPath: '_plans/invoice-exports.md',
        planText: planText.replace('Kind: tech_debt', 'Kind: epic'),
      }),
    );
    expect(result['checkId']).toBeNull();
    expect((result['errors'] as { code: string }[]).map((e) => e.code)).toContain('kind_not_filed');
    expect(h.product.planJudge.questions).toHaveLength(0);
  });

  it('refuses a repository that is not the customer’s', async () => {
    const mcp = await connect();
    const result = await call(mcp, 'plan_context', {
      customerId: TEST_IDS.customerId,
      repositoryId: '99999999-9999-4999-8999-999999999999',
    });
    expect(result.isError).toBe(true);
  });
});
