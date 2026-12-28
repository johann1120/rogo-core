import { PRODUCT_ACT_INPUTS, PRODUCT_READ_INPUTS } from '@rogo/api-schemas';
import { repositoryQuestionTools } from '../../../src/models/features/repository-questions/tools.js';
import { registerProductToolset } from '../../../src/product/features/agent-interface/tools.js';
// The toolset catalog (_plans/mvp-rework/11-rogo-toolsets.md, R3): the four agent-interface
// toolsets registered as the composition root registers them; every tool of each HTTP table has a
// meta row and the catalog's names are the HTTP lists; the tools keyed to a System are never
// mountable for a person and refuse one; an act's `run` refuses a person (a card is their only
// way); each toolset carries its MCP route's own error mapping; the act handle is there on every
// act built on the shared mechanism.

import {
  BOT_TOOL_INPUTS,
  CR_ACT_TOOL_INPUTS,
  CR_ANSWER_TOOL_INPUTS,
  CR_APPROVAL_TOOL_INPUTS,
  CR_ASSIST_WORKSPACE_TOOL_INPUTS,
  CR_CHECKS_TOOL_INPUTS,
  CR_DISPATCH_TOOL_INPUTS,
  CR_DRAFT_TOOL_INPUTS,
  CR_INTAKE_READ_TOOL_INPUTS,
  CR_INTAKE_TOOL_INPUTS,
  CR_NEXT_ACTION_TOOL_INPUTS,
  CR_READ_TOOL_INPUTS,
  CR_RECOVERY_TOOL_INPUTS,
  CR_SIGNAL_TOOL_INPUTS,
  CR_TICKET_TOOL_INPUTS,
  OPS_TOOL_INPUTS,
  WORK_ACT_TOOL_INPUTS,
  WORK_READ_TOOL_INPUTS,
  WORK_SIGNAL_TOOL_INPUTS,
} from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  crErrorOf,
  registerCrToolset,
} from '../../../src/change-requests/features/agent-interface/mcp.routes.js';
import { registerOperatorTools } from '../../../src/organization/core/ports/OperatorTools.port.js';
import { OPERATOR_TOOLS } from '../../../src/organization/features/identity/operator-tools.js';
import {
  getToolset,
  mountableTools,
  registerToolset,
  resetToolsets,
  TOOLSET_IDS,
  type ToolsetId,
  toolsets,
  toolWireNameIn,
} from '../../../src/platform/core/agent-toolsets/Toolsets.port.js';
import { catalogTool } from '../../../src/platform/features/mcp/catalog-tool.js';
import {
  botErrorOf,
  registerBotToolsets,
} from '../../../src/run-insights/features/bot-tools/mcp.routes.js';
import type {
  PersonViaConversation,
  PersonViaEditor,
  SystemActor,
} from '../../../src/shared/core/domain/actor.js';
import { HttpError } from '../../../src/shared/features/_shared/httpErrors.js';
import { UnknownCustomerError } from '../../../src/work-tracking/core/agent-interface/reads.js';
import {
  registerWorkToolset,
  workErrorOf,
} from '../../../src/work-tracking/features/agent-interface/mcp.routes.js';
import { EVERYONE, SEES_ALL } from '../../_helpers/tool-call.js';

const keys = (...tables: Record<string, unknown>[]): string[] =>
  tables.flatMap((table) => Object.keys(table)).toSorted((a, b) => a.localeCompare(b));

// The names each HTTP MCP serves: its input tables, as the routes list them.
const HTTP_NAMES: Record<ToolsetId, string[]> = {
  product: keys(PRODUCT_READ_INPUTS, PRODUCT_ACT_INPUTS),
  'rogo-cr': keys(
    CR_READ_TOOL_INPUTS,
    CR_ASSIST_WORKSPACE_TOOL_INPUTS,
    CR_RECOVERY_TOOL_INPUTS,
    CR_APPROVAL_TOOL_INPUTS,
    CR_ACT_TOOL_INPUTS,
    CR_SIGNAL_TOOL_INPUTS,
    CR_DRAFT_TOOL_INPUTS,
    CR_DISPATCH_TOOL_INPUTS,
    CR_INTAKE_TOOL_INPUTS,
    CR_INTAKE_READ_TOOL_INPUTS,
    CR_TICKET_TOOL_INPUTS,
    CR_NEXT_ACTION_TOOL_INPUTS,
    CR_ANSWER_TOOL_INPUTS,
    CR_CHECKS_TOOL_INPUTS,
  ),
  'rogo-work': keys(WORK_READ_TOOL_INPUTS, WORK_ACT_TOOL_INPUTS, WORK_SIGNAL_TOOL_INPUTS),
  rogo: keys(BOT_TOOL_INPUTS),
  'rogo-ops': keys(OPS_TOOL_INPUTS),
};

// The tools keyed to a System (12's `sys`, decided in 11): never offered to a person.
const SYSTEMS_ONLY: Record<ToolsetId, string[]> = {
  product: [],
  'rogo-cr': [],
  'rogo-work': [],
  rogo: [],
  'rogo-ops': ['work_item_proposals', 'work_item_propose'],
};

function httpNames(id: ToolsetId): string[] {
  return new Map(Object.entries(HTTP_NAMES)).get(id) ?? [];
}

function systemsOnlyNames(id: ToolsetId): string[] {
  return new Map(Object.entries(SYSTEMS_ONLY)).get(id) ?? [];
}

const VIA: PersonViaConversation = {
  kind: 'person_via_model',
  way: 'conversation',
  sub: 'auth0|ada',
  conversationId: '0199f0ae-5f6a-7b7c-8d80-9e0f1a2b3c4d',
  model: 'claude-sonnet-5-5',
  customerId: null,
};

const OPS_SYSTEM: SystemActor = {
  kind: 'system',
  systemId: 'ops-bot',
  name: 'Ops bot',
  customerId: null,
};

const EDITOR: PersonViaEditor = {
  kind: 'person_via_model',
  way: 'editor',
  client: 'codex',
  sub: 'auth0|ada',
  customerId: null,
};

function registerAll(): void {
  registerCrToolset();
  registerWorkToolset();
  registerOperatorTools(OPERATOR_TOOLS);
  registerBotToolsets();
  registerProductToolset(repositoryQuestionTools());
}

beforeEach(() => {
  resetToolsets();
  registerAll();
});

afterEach(() => {
  resetToolsets();
});

function tool(id: ToolsetId, name: string) {
  const found = getToolset(id).tools.find((t) => t.name === name);
  if (found === undefined) throw new Error(`no ${name} in ${id}`);
  return found;
}

async function refusalOf(run: Promise<unknown>): Promise<HttpError> {
  try {
    await run;
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('the toolset catalog', () => {
  it('registers the four toolsets, in their order', () => {
    expect(toolsets().map((t) => t.id)).toEqual([...TOOLSET_IDS]);
  });

  it("holds exactly each HTTP MCP's tools, each with a meta row", () => {
    for (const id of TOOLSET_IDS) {
      const rows = getToolset(id).tools;
      expect(
        rows.map((t) => t.name).toSorted((a, b) => a.localeCompare(b)),
        id,
      ).toEqual(httpNames(id));
      for (const row of rows) {
        expect(['read', 'act'], `${id}/${row.name}`).toContain(row.effect);
        expect(['any', 'systems'], `${id}/${row.name}`).toContain(row.callers);
        expect(typeof row.card, `${id}/${row.name}`).toBe('boolean');
        expect(row.description.length, `${id}/${row.name}`).toBeGreaterThan(0);
        expect(row.inputShape, `${id}/${row.name}`).toBeTypeOf('object');
      }
    }
  });

  it('a card belongs to a shared act offered to a conversation, never to a read or System-only act', () => {
    for (const toolset of toolsets()) {
      for (const row of toolset.tools) {
        if (row.card) {
          expect(row, `${toolset.id}/${row.name}`).toMatchObject({ effect: 'act', callers: 'any' });
          expect(row.act, `${toolset.id}/${row.name}`).toBeDefined();
        }
        if (row.effect === 'read' || row.callers === 'systems') {
          expect(row.card, `${toolset.id}/${row.name}`).toBe(false);
        }
      }
    }
  });

  it('a conversation mounts reads and card acts only, never System-only or card-less acts', () => {
    for (const id of TOOLSET_IDS) {
      const systems = getToolset(id)
        .tools.filter((t) => t.callers === 'systems')
        .map((t) => t.name)
        .toSorted((a, b) => a.localeCompare(b));
      expect(systems, id).toEqual(systemsOnlyNames(id));
      const mountable = mountableTools(getToolset(id)).map((t) => t.name);
      for (const name of systemsOnlyNames(id))
        expect(mountable, `${id}/${name}`).not.toContain(name);
      expect(mountable, id).toEqual(
        getToolset(id)
          .tools.filter(
            (row) =>
              !row.editorOnly && row.callers === 'any' && (row.effect === 'read' || row.card),
          )
          .map((row) => row.name),
      );
    }
  });

  it('a System-keyed tool refuses a person through a model before reading its arguments', async () => {
    for (const id of TOOLSET_IDS) {
      for (const name of systemsOnlyNames(id)) {
        const refusal = await refusalOf(tool(id, name).run(VIA, { not: 'valid' }, SEES_ALL));
        expect(refusal.statusCode, `${id}/${name}`).toBe(403);
        expect(refusal.code, `${id}/${name}`).toBe('SYSTEMS_ONLY');
      }
    }
  });

  it("a card act's run refuses people through either client, and its act handle is there", async () => {
    for (const toolset of toolsets()) {
      for (const row of toolset.tools.filter((t) => t.effect === 'act' && t.card)) {
        for (const caller of [VIA, EDITOR]) {
          const refusal = await refusalOf(row.run(caller, {}, SEES_ALL));
          expect(refusal.code, `${toolset.id}/${row.name}`).toBe('SYSTEMS_ONLY');
          expect(refusal.message, `${toolset.id}/${row.name}`).toContain('a person approves');
        }
        expect(row.act, `${toolset.id}/${row.name}`).toBeDefined();
      }
    }
    // The handle files a request for a person through a conversation
    // (`conversation-act-card.int.spec.ts`) or their own editor (`editor-tools.int.spec.ts`).
  });

  it('a shared act refuses perform for a conversation or a System before parsing arguments', async () => {
    const act = tool('rogo-cr', 'cancel_cr').act;
    if (act === undefined) throw new Error('no cancel act');
    for (const caller of [VIA, OPS_SYSTEM]) {
      const refusal = await refusalOf(act.perform(caller, { not: 'valid' }, EVERYONE));
      expect(refusal.statusCode).toBe(403);
      expect(refusal.code).toBe('EDITOR_ONLY');
    }
  });

  it('a card-less act runs only for the editor and never mounts in a conversation', async () => {
    const row = catalogTool(
      'editor_act',
      { effect: 'act', card: false, callers: 'any' },
      { description: 'An editor act', run: () => Promise.resolve({ done: true }) },
      z.object({}),
    );
    expect(await row.run(EDITOR, {}, SEES_ALL)).toEqual({ done: true });
    expect((await refusalOf(row.run(VIA, {}, SEES_ALL))).code).toBe('SYSTEMS_ONLY');
    expect(mountableTools({ ...getToolset('rogo'), tools: [row] })).toEqual([]);
  });

  it('a read has no act handle and runs for a person through a model', async () => {
    for (const toolset of toolsets()) {
      for (const row of toolset.tools.filter((t) => t.effect === 'read')) {
        expect(row.act, `${toolset.id}/${row.name}`).toBeUndefined();
      }
    }
    const answer = await tool('rogo-ops', 'deployed').run(VIA, {}, SEES_ALL);
    expect(answer).toMatchObject({ apiVersion: expect.any(String) });
    // A `rogo` read of one customer's rows needs one: a conversation of no customer names none.
    const refusal = await refusalOf(tool('rogo', 'runs_recent').run(VIA, {}, SEES_ALL));
    expect(refusal.code).toBe('NO_CUSTOMER');
  });

  it("a System still runs a System-keyed tool's arguments through its schema", async () => {
    await expect(
      tool('rogo-cr', 'pending_approvals').run(OPS_SYSTEM, { limit: 'many' }, SEES_ALL),
    ).rejects.toBeInstanceOf(z.ZodError);
  });

  it("each toolset carries its MCP route's own error mapping", () => {
    expect(getToolset('rogo-cr').errorOf).toBe(crErrorOf);
    expect(getToolset('rogo-work').errorOf).toBe(workErrorOf);
    expect(getToolset('rogo').errorOf).toBe(botErrorOf);
    expect(getToolset('rogo-ops').errorOf).toBe(botErrorOf);
    expect(getToolset('rogo-work').errorOf(new UnknownCustomerError('c-1'))).toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
    expect(getToolset('rogo-cr').errorOf(new Error('boom'))).toEqual({
      code: 'INTERNAL',
      status: 500,
      message: 'The tool failed; it is logged.',
    });
  });

  it('names a tool on the wire as the HTTP MCP does', () => {
    expect(toolWireNameIn('rogo-cr', 'explain_cr')).toBe('mcp__rogo-cr__explain_cr');
    expect(toolWireNameIn('rogo-work', 'explain_work_item')).toBe(
      'mcp__rogo-work__explain_work_item',
    );
  });

  it('refuses a toolset listing a tool twice, and an unregistered id', () => {
    const cr = getToolset('rogo-cr');
    const first = cr.tools[0];
    if (first === undefined) throw new Error('no tools');
    expect(() => {
      registerToolset({ ...cr, tools: [first, first] });
    }).toThrow(/twice/);
    resetToolsets();
    expect(() => getToolset('rogo-cr')).toThrow(/not registered/);
  });
});
