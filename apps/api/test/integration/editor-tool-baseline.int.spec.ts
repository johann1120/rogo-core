// Frozen before every-tool-in-my-editor changed any runner: Systems keep their HTTP tools and
// every unaffected conversation purpose keeps its mounted list, through the real routes and guard.
// Product tools extend Ask, and the work item’s single Ask now includes the same person tools.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConversationToolsetsService } from '../../src/agent-execution/core/conversations/toolsets.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import { registerConversationPurpose } from '../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import type { ConversationView } from '../../src/agent-execution/core/ports/Conversations.port.js';
import {
  RUN_CHAT_ACCESS,
  RUN_COPY_TOOLSETS,
  STEP_IN_TOOLSETS,
} from '../../src/change-requests/core/step-in/chat-common.js';
import { RUN_TOOLS_ALSO_IN_CATALOG, runToolTable } from '../../src/infrastructure/run-tools.js';
import { toolsets } from '../../src/platform/core/agent-toolsets/Toolsets.port.js';
import {
  RUN_CONVERSATION_ACCESS,
  runConversationToolsets,
} from '../../src/run-insights/core/run-analysis/conversations/purpose.js';
import PRODUCT_TOOLS from '../fixtures/product-tool-baseline.json' with { type: 'json' };
import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

const baselineSchema = z.object({
  http: z.record(z.string(), z.array(z.string())),
  conversations: z.record(z.string(), z.array(z.string())),
});
const baseline = baselineSchema.parse(
  JSON.parse(
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed, checked-in baseline fixture relative to this spec.
    readFileSync(new URL('../fixtures/editor-tool-baseline.json', import.meta.url), 'utf8'),
  ),
);
const listedSchema = z.object({
  result: z.object({ tools: z.array(z.object({ name: z.string() })) }),
});

const HTTP = [
  ['rogo', '/api/mcp', 'analyst-client@clients'],
  ['rogo-ops', '/api/mcp/ops', 'ops-client@clients'],
  ['rogo-cr', '/api/change-requests/agent-interface/mcp', 'ops-client@clients'],
  ['rogo-work', '/api/work-items/agent-interface/mcp', 'ops-client@clients'],
] as const;

const CONVERSATIONS: readonly [string, string, string | null, string | null][] = [
  ['plain', 'plain', null, TEST_IDS.customerId],
  ['cr_intake', 'cr_intake', null, TEST_IDS.customerId],
  ['target_chat/form', 'target_chat', 'form', TEST_IDS.customerId],
  ['target_chat/work_item', 'target_chat', 'work_item', TEST_IDS.customerId],
  ['target_chat/merge_conflict', 'target_chat', 'merge_conflict', TEST_IDS.customerId],
  ['cr_step', 'cr_step', null, null],
  ['headless_run', 'headless_run', null, TEST_IDS.customerId],
  ['run_copy', 'run_copy', null, TEST_IDS.customerId],
  ['run_conversation/customer', 'run_conversation', null, TEST_IDS.customerId],
  ['run_conversation/global', 'run_conversation', null, null],
  ['assist', 'assist', 'change_request', TEST_IDS.customerId],
];

afterEach(() => {
  resetAllPorts();
});

describe('the pre-editor System and conversation baseline', () => {
  it('adds cr_why to the CR catalog and person tools alongside the Product additions', async () => {
    const h = buildTestApp();
    await h.systems.add({
      name: 'Ops',
      auth0ClientId: 'ops-client',
      customerId: null,
      createdBy: 'ops',
    });
    await h.systems.add({
      name: 'Analyst',
      auth0ClientId: 'analyst-client',
      customerId: TEST_IDS.customerId,
      createdBy: 'ops',
    });
    const http = new Map<string, string[]>();
    for (const [id, path, user] of HTTP) {
      const response = await request(h.app)
        .post(path)
        .set({ 'x-test-user': user, accept: 'application/json, text/event-stream' })
        .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
      expect(response.status, `${id}: ${response.text}`).toBe(200);
      const data = response.text.split('\n').find((line) => line.startsWith('data: '));
      const body: unknown = data === undefined ? response.body : JSON.parse(data.slice(6));
      http.set(
        id,
        listedSchema
          .parse(body)
          .result.tools.map((tool) => tool.name)
          .toSorted((a, b) => a.localeCompare(b)),
      );
    }

    // As in conversation-toolsets.int.spec.ts: the harness wires the other purposes itself.
    registerConversationPurpose({
      id: 'run_conversation',
      keyPrefix: 'run-analysis',
      find: () => Promise.resolve(null),
      access: RUN_CONVERSATION_ACCESS,
      toolsets: runConversationToolsets,
      turnText: (_conv, input) => Promise.resolve(input.text),
    });
    registerConversationPurpose({
      id: 'headless_run',
      keyPrefix: 'step',
      find: () => Promise.resolve(null),
      access: RUN_CHAT_ACCESS,
      toolsets: () => STEP_IN_TOOLSETS,
      turnText: (_conv, input) => Promise.resolve(input.text),
    });
    registerConversationPurpose({
      id: 'run_copy',
      keyPrefix: 'run-copy',
      find: () => Promise.resolve(null),
      access: RUN_CHAT_ACCESS,
      toolsets: () => RUN_COPY_TOOLSETS,
      turnText: (_conv, input) => Promise.resolve(input.text),
    });
    const service = new ConversationToolsetsService({
      access: getConversationAccess,
      log: getAgentSessionLog,
    });
    const conversations = new Map<string, string[]>();
    for (const [key, purpose, type, customerId] of CONVERSATIONS) {
      const id = randomUUID();
      const conversation: ConversationView = {
        id,
        purpose,
        type,
        ref: null,
        customerId,
        openedBy: 'ada@example.com',
        state: 'open',
        sessionKey: `${purpose}:${id}`,
        live: false,
      };
      conversations.set(
        key,
        (await service.mount({ conversation, model: 'fake-model' })).allowedTools,
      );
    }
    const priorAsk = baseline.conversations['assist'];
    if (priorAsk === undefined) throw new Error('The frozen baseline must include Ask');
    const chatPictures = [
      'mcp__pictures__site_show_comparison',
      'mcp__pictures__site_draw_diagram',
    ];
    const productAsk = [
      ...priorAsk.flatMap((name) =>
        name === 'mcp__rogo-cr__explain_cr' ? [name, 'mcp__rogo-cr__cr_why'] : [name],
      ),
      ...PRODUCT_TOOLS.map((tool) => `mcp__product__${tool}`),
    ];
    expect({
      http: Object.fromEntries(http),
      conversations: Object.fromEntries(conversations),
    }).toEqual({
      http: {
        ...baseline.http,
        'rogo-ops': [
          ...(baseline.http['rogo-ops'] ?? []),
          'agent_settings',
          'agent_update',
          'assignments_list',
          'assignment_set',
          'assignment_remove',
        ].toSorted((a, b) => a.localeCompare(b)),
        'rogo-cr': [...(baseline.http['rogo-cr'] ?? []), 'cr_why'].toSorted((a, b) =>
          a.localeCompare(b),
        ),
      },
      conversations: {
        ...baseline.conversations,
        assist: [
          ...productAsk,
          'mcp__pictures__site_show_image',
          'mcp__pictures__site_show_comparison',
          'mcp__pictures__site_show_mockup',
          'mcp__pictures__site_draw_diagram',
        ],
        'target_chat/work_item': [...productAsk, ...chatPictures],
        'target_chat/form': [
          ...(baseline.conversations['target_chat/form'] ?? []),
          ...chatPictures,
        ],
      },
    });
  });
});

// model-step-tools 1.1: a run-only tool is a run tool table entry and nothing else. The catalog is
// what the HTTP MCPs, the editor and every conversation list, so no catalog row and no list in the
// baseline above carries one.
describe('run-only tools are never listed outside a step', () => {
  it('no catalog row, HTTP list or conversation mount names one', () => {
    buildTestApp();
    const runOnly = runToolTable()
      .names()
      .filter((name) => !RUN_TOOLS_ALSO_IN_CATALOG.includes(name));
    expect(runOnly.length).toBeGreaterThan(0);
    const rows = toolsets().flatMap((toolset) => toolset.tools.map((tool) => tool.name));
    expect(rows.length).toBeGreaterThan(0);
    const listed = [
      ...rows,
      ...Object.values(baseline.http).flat(),
      ...Object.values(baseline.conversations).flat(),
    ].map((name) => (name.startsWith('mcp__') ? (name.split('__').at(-1) ?? name) : name));
    for (const name of runOnly) expect(listed, name).not.toContain(name);
  });
});
