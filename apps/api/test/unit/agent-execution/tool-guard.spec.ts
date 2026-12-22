// The tool guard (_plans/mvp-rework/12-authorize-by-permissions.md, B4): the offered set is the
// person's grants ∩ the conversation's scope ∩ the candidates, never a System's tool; each call is
// checked again (a revoked grant bites at once; a turn with no person is refused); the customer is
// stripped from what the model sees, then filled, then the tool parses its full schema (a refined
// input too); subjects are held to the customer; the answer and a refusal are redacted; and the
// editor's form lists reads and acts and pins the customer per call.
//
// Over a toolset of stand-in tools that carry the real names, inputs and catalog rows, so
// `TOOL_ACCESS` decides as it will for the real ones; what each tool received is recorded.

import {
  BOT_TOOL_INPUTS,
  CR_APPROVAL_TOOL_INPUTS,
  CR_DISPATCH_TOOL_INPUTS,
  CR_INTAKE_TOOL_INPUTS,
  CR_READ_TOOL_INPUTS,
  CR_TICKET_TOOL_INPUTS,
  OPS_TOOL_INPUTS,
  WORK_READ_TOOL_INPUTS,
} from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type ZodObject, z } from 'zod';

import {
  callGuarded,
  checkToolCall,
  exposedShape,
  type GuardContext,
  type GuardWay,
  guardedServer,
  offeredTools,
  type ToolCandidate,
  ToolRefusedError,
} from '../../../src/agent-execution/core/conversations/tool-guard.js';
import { PeopleBook } from '../../../src/agent-execution/core/domain/model-redaction.js';
import { FakeGrants } from '../../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { registerGrants, resetGrants } from '../../../src/organization/core/ports/Grants.port.js';
import type {
  CatalogTool,
  Toolset,
  ToolsetId,
} from '../../../src/platform/core/agent-toolsets/Toolsets.port.js';
import { mountableTools } from '../../../src/platform/core/agent-toolsets/Toolsets.port.js';
import {
  registerSubjectFact,
  registerSubjectResolvers,
  resetSubjectCustomers,
} from '../../../src/platform/core/ports/SubjectCustomers.port.js';
import { catalogTool } from '../../../src/platform/features/mcp/catalog-tool.js';
import type { ToolCaller } from '../../../src/shared/core/domain/actor.js';
import { HttpError } from '../../../src/shared/features/_shared/httpErrors.js';
import { SEES_ALL } from '../../_helpers/tool-call.js';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CR_A = '11111111-1111-4111-8111-111111111111';
const CR_A2 = '22222222-2222-4222-8222-222222222222';
const CR_B = '33333333-3333-4333-8333-333333333333';
const INTAKE_EPIC = '44444444-4444-4444-8444-444444444444';
const INTAKE_BUG = '55555555-5555-4555-8555-555555555555';
const CONVERSATION = '66666666-6666-4666-8666-666666666666';

interface Call {
  tool: string;
  caller: ToolCaller;
  args: unknown;
  via: 'run' | 'request' | 'perform';
}

let calls: Call[];
let grants: FakeGrants;
let answers: Map<string, unknown>;

function standIn(
  name: string,
  schema: ZodObject,
  meta: Pick<CatalogTool, 'effect' | 'callers'> & Partial<Pick<CatalogTool, 'card'>>,
): CatalogTool {
  const record = (via: Call['via']) => (caller: ToolCaller, args: unknown) => {
    // The tool parses with its full schema, as `catalogTool` does.
    const parsed = schema.parse(args ?? {});
    calls.push({ tool: name, caller, args: parsed, via });
    const answer = answers.get(name);
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve(answer ?? { ok: true });
  };
  return {
    name,
    description: name,
    inputShape: schema.shape,
    effect: meta.effect,
    callers: meta.callers,
    card: meta.card ?? (meta.effect === 'act' && meta.callers === 'any'),
    run: record('run'),
    ...(meta.effect === 'act' &&
      meta.card !== false && {
        act: {
          decide: () => Promise.resolve({ decision: 'approval' as const, reason: 'a person' }),
          perform: record('perform'),
          request: async (caller: ToolCaller, args: unknown) => {
            await record('request')(caller, args);
            return {
              status: 'needs_approval' as const,
              requestId: 'req-1',
              summary: name,
              approveUrl: 'http://web.test/approvals/req-1',
              policy: 'a person',
              expiresAt: new Date(Date.now() + 86_400_000),
              created: true,
            };
          },
        },
      }),
  };
}

const READ = { effect: 'read', callers: 'any' } as const;
const ACT = { effect: 'act', callers: 'any' } as const;
const SYSTEMS = { effect: 'read', callers: 'systems' } as const;

const errorOf: Toolset['errorOf'] = (error) =>
  error instanceof HttpError
    ? { code: error.code, status: error.statusCode, message: error.message }
    : { code: 'INTERNAL', status: 500, message: String(error) };

const TOOLSETS: Record<ToolsetId, Toolset> = {
  product: {
    id: 'product',
    tools: [],
    errorOf: (error) => ({ code: 'ERROR', status: 500, message: String(error) }),
  },
  'rogo-cr': {
    id: 'rogo-cr',
    errorOf,
    tools: [
      standIn('explain_cr', CR_READ_TOOL_INPUTS.explain_cr, READ),
      standIn('whats_waiting', CR_READ_TOOL_INPUTS.whats_waiting, READ),
      standIn('allow_together', CR_DISPATCH_TOOL_INPUTS.allow_together, ACT),
      standIn('pause_cr', CR_TICKET_TOOL_INPUTS.pause_cr, ACT),
      standIn('intake_approve', CR_INTAKE_TOOL_INPUTS.intake_approve, ACT),
      standIn('pending_approvals', CR_APPROVAL_TOOL_INPUTS.pending_approvals, SYSTEMS),
    ],
  },
  'rogo-work': {
    id: 'rogo-work',
    errorOf,
    tools: [standIn('list_work_items', WORK_READ_TOOL_INPUTS.list_work_items, READ)],
  },
  rogo: {
    id: 'rogo',
    errorOf,
    tools: [
      standIn('runs_recent', BOT_TOOL_INPUTS.runs_recent, READ),
      standIn('run_audit', BOT_TOOL_INPUTS.run_audit, READ),
    ],
  },
  'rogo-ops': {
    id: 'rogo-ops',
    errorOf,
    tools: [
      standIn('providers_list', OPS_TOOL_INPUTS.providers_list, READ),
      standIn('provider_models', OPS_TOOL_INPUTS.provider_models, READ),
      standIn('system_status', OPS_TOOL_INPUTS.system_status, READ),
      standIn('run_costs', OPS_TOOL_INPUTS.run_costs, READ),
    ],
  },
};

const ALL: ToolCandidate[] = Object.values(TOOLSETS).flatMap((toolset) =>
  toolset.tools.map((tool) => ({ toolset: toolset.id, tool })),
);

const BY_ID: ReadonlyMap<string, Toolset> = new Map(Object.entries(TOOLSETS));

function toolsetOf(id: ToolsetId): Toolset {
  const toolset = BY_ID.get(id);
  if (toolset === undefined) throw new Error(`no stand-in toolset ${id}`);
  return toolset;
}

function toolOf(toolset: ToolsetId, name: string): CatalogTool {
  const tool = toolsetOf(toolset).tools.find((t) => t.name === name);
  if (tool === undefined) throw new Error(`no stand-in ${name}`);
  return tool;
}

const inA: GuardWay = {
  way: 'conversation',
  conversationId: CONVERSATION,
  customerId: A,
  model: 'm',
};
const noCustomer: GuardWay = {
  way: 'conversation',
  conversationId: CONVERSATION,
  customerId: null,
  model: 'm',
};
const editor: GuardWay = { way: 'editor', client: 'claude_code' };

const names = (refs: readonly { toolset: string; tool: string }[]): string[] =>
  refs.map((ref) => `${ref.toolset}.${ref.tool}`).toSorted((a, b) => a.localeCompare(b));

function ctx(way: GuardWay, caller: string | null): GuardContext {
  return { way, callerOf: () => caller, book: new PeopleBook(caller) };
}

async function call(
  way: GuardWay,
  caller: string | null,
  toolset: ToolsetId,
  name: string,
  input: Record<string, unknown>,
): Promise<unknown> {
  return callGuarded(toolsetOf(toolset), toolOf(toolset, name), input, ctx(way, caller));
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ToolRefusedError) return error.code;
    throw error;
  }
  throw new Error('expected a refusal');
}

beforeEach(() => {
  calls = [];
  answers = new Map();
  grants = new FakeGrants()
    .grant('viewer-a', 'viewer', A)
    .grant('requester-a', 'requester', A)
    .grant('engineer-a', 'engineer', A)
    .grant('engineer-ab', 'engineer', A)
    .grant('engineer-ab', 'engineer', B)
    .grant('super', 'super_admin', '*');
  registerGrants(grants);
  const crs = new Map([
    [CR_A, { customerId: A, productId: 'app', projectId: 'one' }],
    [CR_A2, { customerId: A, productId: 'app', projectId: 'two' }],
    [CR_B, { customerId: B, productId: 'elsewhere', projectId: 'three' }],
  ]);
  const ofCr = (id: string) => Promise.resolve(crs.get(id) ?? null);
  const intakes = new Map([
    [INTAKE_EPIC, { customerId: A, kind: 'epic' }],
    [INTAKE_BUG, { customerId: A, kind: 'bug' }],
  ]);
  registerSubjectResolvers({
    changeRequestId: ofCr,
    earlierChangeRequestId: ofCr,
    laterChangeRequestId: ofCr,
    intakeId: (id) => Promise.resolve(intakes.get(id) ?? null),
  });
  registerSubjectFact('intake.kind', (id) => Promise.resolve(intakes.get(id)?.kind ?? null));
});

afterEach(() => {
  resetGrants();
  resetSubjectCustomers();
});

describe('the offered set', () => {
  it('rechecks the own-request grant at the call even when there is no subject argument', async () => {
    const row = {
      ...standIn('pending_approvals', CR_APPROVAL_TOOL_INPUTS.pending_approvals, READ),
      editorOnly: true,
    };
    expect(await offeredTools('engineer-a', editor, [{ toolset: 'rogo-cr', tool: row }])).toEqual([
      { toolset: 'rogo-cr', tool: 'pending_approvals' },
    ]);
    grants.revokeAll('engineer-a');
    expect(
      await refusal(callGuarded(toolsetOf('rogo-cr'), row, {}, ctx(editor, 'engineer-a'))),
    ).toBe('FORBIDDEN');
    expect(calls).toEqual([]);
  });

  it('opens an editor-only read for both clients without mounting or calling it in a conversation', async () => {
    const row = catalogTool(
      'runs_recent',
      { effect: 'read', card: false, callers: 'any', editorOnly: true },
      { description: 'Personal read', run: () => Promise.resolve({ ok: true }) },
      z.object({}),
    );
    const candidate = { toolset: 'rogo' as const, tool: row };
    expect(mountableTools({ ...toolsetOf('rogo'), tools: [row] })).toEqual([]);
    for (const way of [inA, noCustomer]) {
      expect(await offeredTools('super', way, [candidate])).toEqual([]);
      expect(await refusal(checkToolCall('super', way, 'rogo', row, {}))).toBe('FORBIDDEN');
      await expect(
        row.run({ kind: 'person_via_model', sub: 'super', ...way }, {}, SEES_ALL),
      ).rejects.toMatchObject({ code: 'SYSTEMS_ONLY' });
    }
    for (const client of ['claude_code', 'codex'] as const) {
      const way = { way: 'editor', client } as const;
      expect(await offeredTools('super', way, [candidate])).toEqual([
        { toolset: 'rogo', tool: 'runs_recent' },
      ]);
      expect(
        await callGuarded(toolsetOf('rogo'), row, { customerId: A }, ctx(way, 'super')),
      ).toEqual({
        ok: true,
      });
    }
  });

  it('is the opener’s grants ∩ the conversation’s scope ∩ the candidates, never a System’s tool', async () => {
    expect(names(await offeredTools('viewer-a', inA, ALL))).toEqual([
      'rogo-cr.explain_cr',
      'rogo-cr.whats_waiting',
      'rogo-ops.system_status',
      'rogo-work.list_work_items',
      'rogo.run_audit',
      'rogo.runs_recent',
    ]);
    // A Requester gets the Epic's approval (offered at its least); an Engineer the acts too.
    expect(names(await offeredTools('requester-a', inA, ALL))).toContain('rogo-cr.intake_approve');
    expect(names(await offeredTools('engineer-a', inA, ALL))).toEqual(
      expect.arrayContaining(['rogo-cr.pause_cr', 'rogo-cr.allow_together']),
    );
    // Only what the purpose lists is ever offered.
    const listed = ALL.filter((c) => c.tool.name === 'explain_cr');
    expect(names(await offeredTools('engineer-a', inA, listed))).toEqual(['rogo-cr.explain_cr']);
    // Nobody is offered a System's tool, a super admin included.
    expect(names(await offeredTools('super', noCustomer, ALL))).not.toContain(
      'rogo-cr.pending_approvals',
    );
    // A person in another customer's conversation is offered nothing of it.
    expect(await offeredTools('viewer-a', { ...inA, customerId: B }, ALL)).toEqual([]);
  });

  it('offers provider tools only with rogo.admin, and rogo-x only with no customer', async () => {
    expect(names(await offeredTools('engineer-ab', noCustomer, ALL))).not.toContain(
      'rogo-ops.providers_list',
    );
    const superInA = names(await offeredTools('super', inA, ALL));
    expect(superInA).toEqual(
      expect.arrayContaining(['rogo-ops.providers_list', 'rogo-ops.provider_models']),
    );
    expect(superInA).not.toContain('rogo-ops.run_costs');
    expect(names(await offeredTools('super', noCustomer, ALL))).toContain('rogo-ops.run_costs');
  });

  it('offers nothing when no person opened it', async () => {
    expect(await offeredTools(null, inA, ALL)).toEqual([]);
  });

  it('mounts the offered tools only, each with the shape the model may see', async () => {
    const offered = await offeredTools('viewer-a', inA, ALL);
    const server = guardedServer(toolsetOf('rogo-cr'), offered, ctx(inA, 'viewer-a'));
    expect(server.serverName).toBe('rogo-cr');
    expect(server.tools.map((t) => t.name)).toEqual(['explain_cr', 'whats_waiting']);
    const whatsWaiting = server.tools.find((t) => t.name === 'whats_waiting');
    expect(Object.keys(whatsWaiting?.inputSchema ?? {})).not.toContain('customerId');
  });
});

describe('each call', () => {
  it('fills the conversation’s customer over whatever the model named', async () => {
    await call(inA, 'viewer-a', 'rogo-cr', 'whats_waiting', { customerId: B });
    expect(calls.at(-1)?.args).toEqual({ customerId: A });
    expect(calls.at(-1)?.caller).toMatchObject({
      kind: 'person_via_model',
      way: 'conversation',
      sub: 'viewer-a',
      conversationId: CONVERSATION,
      customerId: A,
    });
  });

  it('strips customerId from a refined input, fills it, then the full schema parses', async () => {
    const shape = exposedShape('rogo-cr', toolOf('rogo-cr', 'allow_together'), inA);
    expect(Object.keys(shape)).not.toContain('customerId');
    // The model's arguments as the exposed shape parses them, then the guard and the tool.
    const input = z.object(shape).parse({
      earlierChangeRequestId: CR_A,
      laterChangeRequestId: CR_A2,
      declared: [],
      reason: 'they touch different files',
    });
    await call(inA, 'engineer-a', 'rogo-cr', 'allow_together', input);
    expect(calls.at(-1)).toMatchObject({
      tool: 'allow_together',
      via: 'request',
      args: { customerId: A, earlierChangeRequestId: CR_A, laterChangeRequestId: CR_A2 },
    });
  });

  it('refuses two subjects with one outside, and does nothing', async () => {
    const code = await refusal(
      call(inA, 'engineer-a', 'rogo-cr', 'allow_together', {
        earlierChangeRequestId: CR_A,
        laterChangeRequestId: CR_B,
        declared: [],
        reason: 'r',
      }),
    );
    expect(code).toBe('NOT_FOUND');
    expect(calls).toEqual([]);
  });

  it('reads grants once for the full offered list and once on a fresh request', async () => {
    await offeredTools('viewer-a', inA, ALL);
    expect(grants.asked).toHaveLength(1);
    await call(inA, 'viewer-a', 'rogo-cr', 'explain_cr', { changeRequestId: CR_A });
    expect(grants.asked).toHaveLength(2);
  });

  it('checks each project in one customer, including secondary ids and revoked grants', async () => {
    grants.grant('limited', 'engineer', { kind: 'project', id: 'one' });
    await call(inA, 'limited', 'rogo-cr', 'explain_cr', { changeRequestId: CR_A });
    expect(
      await refusal(call(inA, 'limited', 'rogo-cr', 'explain_cr', { changeRequestId: CR_A2 })),
    ).toBe('NOT_FOUND');
    expect(
      await refusal(
        call(inA, 'limited', 'rogo-cr', 'allow_together', {
          earlierChangeRequestId: CR_A,
          laterChangeRequestId: CR_A2,
          reason: 'r',
          declared: [],
        }),
      ),
    ).toBe('NOT_FOUND');
    expect(await refusal(call(inA, 'limited', 'rogo-cr', 'whats_waiting', {}))).toBe('NOT_FOUND');
    grants.grant('limited', 'viewer', { kind: 'product', id: 'app' });
    expect(
      await refusal(call(inA, 'limited', 'rogo-cr', 'pause_cr', { changeRequestId: CR_A2 })),
    ).toBe('FORBIDDEN');
    grants.revokeAll('limited');
    expect(
      await refusal(call(inA, 'limited', 'rogo-cr', 'explain_cr', { changeRequestId: CR_A })),
    ).toBe('NOT_FOUND');
    expect(calls).toHaveLength(1);
  });

  it('downgrades a stale full Ask before a scoped caller acts', async () => {
    await call({ ...inA, access: 'full' }, 'engineer-a', 'rogo-cr', 'pause_cr', {
      changeRequestId: CR_A,
      reason: 'r',
    });
    expect(calls.at(-1)).toMatchObject({ via: 'request', caller: { access: 'confined' } });
  });

  it('reads the grant again on every call: a revoked one bites at the next', async () => {
    await call(inA, 'engineer-a', 'rogo-cr', 'explain_cr', { changeRequestId: CR_A });
    const asked = grants.asked.length;
    grants.revokeAll('engineer-a');
    expect(
      await refusal(call(inA, 'engineer-a', 'rogo-cr', 'explain_cr', { changeRequestId: CR_A })),
    ).toBe('NOT_FOUND');
    expect(grants.asked.length).toBeGreaterThan(asked);
    expect(calls).toHaveLength(1);
  });

  it('refuses every tool for a turn with no person behind it', async () => {
    expect(await refusal(call(inA, null, 'rogo-cr', 'explain_cr', { changeRequestId: CR_A }))).toBe(
      'FORBIDDEN',
    );
    expect(calls).toEqual([]);
  });

  it('holds a writer with fewer grants to theirs: a Viewer’s act is refused, no card', async () => {
    expect(
      await refusal(
        call(inA, 'viewer-a', 'rogo-cr', 'pause_cr', { changeRequestId: CR_A, reason: 'r' }),
      ),
    ).toBe('FORBIDDEN');
    await call(inA, 'engineer-a', 'rogo-cr', 'pause_cr', { changeRequestId: CR_A, reason: 'r' });
    expect(calls).toEqual([expect.objectContaining({ tool: 'pause_cr', via: 'request' })]);
  });

  it('reads intake_approve’s permission over the intake’s kind', async () => {
    await call(inA, 'requester-a', 'rogo-cr', 'intake_approve', {
      intakeId: INTAKE_EPIC,
      version: 1,
      reason: 'r',
    });
    expect(calls.at(-1)?.tool).toBe('intake_approve');
    expect(
      await refusal(
        call(inA, 'requester-a', 'rogo-cr', 'intake_approve', {
          intakeId: INTAKE_BUG,
          version: 1,
          reason: 'r',
        }),
      ),
    ).toBe('FORBIDDEN');
    await call(inA, 'engineer-a', 'rogo-cr', 'intake_approve', {
      intakeId: INTAKE_BUG,
      version: 1,
      reason: 'r',
    });
    expect(calls).toHaveLength(2);
  });

  it('refuses a System’s tool and a rogo-x tool in a customer’s conversation, by name', async () => {
    expect(await refusal(call(inA, 'super', 'rogo-cr', 'pending_approvals', {}))).toBe('FORBIDDEN');
    expect(await refusal(call(inA, 'super', 'rogo-ops', 'run_costs', {}))).toBe('FORBIDDEN');
    await call(noCustomer, 'super', 'rogo-ops', 'run_costs', {});
    expect(calls.map((c) => c.tool)).toEqual(['run_costs']);
  });

  it('fails closed when the grants cannot be read', async () => {
    grants.failWith();
    expect(
      await refusal(call(inA, 'engineer-a', 'rogo-cr', 'explain_cr', { changeRequestId: CR_A })),
    ).toBe('UNAVAILABLE');
    await expect(offeredTools('engineer-a', inA, ALL)).rejects.toThrow(ToolRefusedError);
  });

  it('holds a conversation of no customer to the caller’s grants on each subject', async () => {
    await call(noCustomer, 'engineer-a', 'rogo-cr', 'explain_cr', { changeRequestId: CR_A });
    expect(
      await refusal(
        call(noCustomer, 'engineer-a', 'rogo-cr', 'explain_cr', { changeRequestId: CR_B }),
      ),
    ).toBe('NOT_FOUND');
    // A customer argument it names is kept, and checked.
    await call(noCustomer, 'engineer-ab', 'rogo-cr', 'whats_waiting', { customerId: B });
    expect(calls.at(-1)?.args).toEqual({ customerId: B });
  });
});

describe('the rogo toolset’s implied customer', () => {
  it('is the conversation’s, with no argument shown', async () => {
    expect(Object.keys(exposedShape('rogo', toolOf('rogo', 'runs_recent'), inA))).not.toContain(
      'customerId',
    );
    await call(inA, 'viewer-a', 'rogo', 'runs_recent', { limit: 5 });
    expect(calls.at(-1)?.caller).toMatchObject({ customerId: A });
  });

  it('is an optional customerId where none is implied: the editor and a conversation of none', async () => {
    for (const way of [editor, noCustomer]) {
      const shape = exposedShape('rogo', toolOf('rogo', 'runs_recent'), way);
      expect(Object.keys(shape)).toContain('customerId');
      expect(z.object(shape).safeParse({}).success).toBe(true);
      expect(z.object(shape).safeParse({ customerId: B }).success).toBe(true);
    }
    await call(editor, 'engineer-ab', 'rogo', 'runs_recent', { customerId: B, limit: 5 });
    expect(calls.at(-1)).toMatchObject({
      caller: { kind: 'person_via_model', way: 'editor', customerId: B },
      args: { limit: 5 },
    });
    await call(noCustomer, 'viewer-a', 'rogo', 'runs_recent', { limit: 5 });
    // One customer for the permission: filled.
    expect(calls.at(-1)?.caller).toMatchObject({ way: 'conversation', customerId: A });
  });
});

describe('the editor’s form', () => {
  it('lists reads and acts, no System’s tool', async () => {
    const offered = names(await offeredTools('engineer-a', editor, ALL));
    expect(offered).toContain('rogo-cr.explain_cr');
    expect(offered).toContain('rogo-cr.pause_cr');
    expect(offered).not.toContain('rogo-cr.pending_approvals');
  });

  it('performs an editor act immediately, while a conversation still requests its card', async () => {
    await call(editor, 'engineer-a', 'rogo-cr', 'pause_cr', { changeRequestId: CR_A, reason: 'r' });
    expect(calls).toEqual([
      expect.objectContaining({
        tool: 'pause_cr',
        via: 'perform',
        caller: expect.objectContaining({ way: 'editor', sub: 'engineer-a' }),
      }),
    ]);
    await call(inA, 'engineer-a', 'rogo-cr', 'pause_cr', { changeRequestId: CR_A, reason: 'r' });
    expect(calls.at(-1)).toMatchObject({
      tool: 'pause_cr',
      via: 'request',
      caller: { way: 'conversation', sub: 'engineer-a' },
    });
  });

  it('offers and runs a card-less act for an editor only, refusing a conversation before it runs', async () => {
    const tool = standIn('pause_cr', CR_TICKET_TOOL_INPUTS.pause_cr, { ...ACT, card: false });
    const candidates: ToolCandidate[] = [{ toolset: 'rogo-cr', tool }];
    expect(names(await offeredTools('engineer-a', editor, candidates))).toEqual([
      'rogo-cr.pause_cr',
    ]);
    expect(await offeredTools('engineer-a', inA, candidates)).toEqual([]);
    expect(
      await refusal(
        callGuarded(
          toolsetOf('rogo-cr'),
          tool,
          { changeRequestId: CR_A, reason: 'r' },
          ctx(inA, 'engineer-a'),
        ),
      ),
    ).toBe('FORBIDDEN');
    expect(calls).toEqual([]);
    await callGuarded(
      toolsetOf('rogo-cr'),
      tool,
      { changeRequestId: CR_A, reason: 'r' },
      ctx(editor, 'engineer-a'),
    );
    expect(calls).toEqual([
      expect.objectContaining({
        tool: 'pause_cr',
        via: 'run',
        caller: expect.objectContaining({ way: 'editor' }),
      }),
    ]);
  });

  it('refuses a System’s tool called by name, and an act outside the person’s grants', async () => {
    expect(await refusal(call(editor, 'super', 'rogo-cr', 'pending_approvals', {}))).toBe(
      'FORBIDDEN',
    );
    expect(
      await refusal(call(editor, 'viewer-a', 'rogo-cr', 'pause_cr', { changeRequestId: CR_A })),
    ).toBe('FORBIDDEN');
    expect(calls).toEqual([]);
  });

  it('fills customerId for a one-customer person and asks a several-customer one to name it', async () => {
    const shape = exposedShape('rogo-work', toolOf('rogo-work', 'list_work_items'), editor);
    expect(Object.keys(shape)).toContain('customerId');
    expect(z.object(shape).safeParse({}).success).toBe(true);
    await call(editor, 'viewer-a', 'rogo-work', 'list_work_items', {});
    expect(calls.at(-1)?.args).toMatchObject({ customerId: A });
    expect(await refusal(call(editor, 'engineer-ab', 'rogo-work', 'list_work_items', {}))).toBe(
      'VALIDATION_FAILED',
    );
    // A super admin holds it Rogo-wide: left absent.
    await call(editor, 'super', 'rogo-cr', 'whats_waiting', {});
    expect(calls.at(-1)?.args).toEqual({});
  });

  it('answers a subject outside the person’s grants NOT_FOUND, as one that is not there', async () => {
    expect(
      await refusal(call(editor, 'viewer-a', 'rogo-cr', 'explain_cr', { changeRequestId: CR_B })),
    ).toBe('NOT_FOUND');
    expect(
      await refusal(
        call(editor, 'viewer-a', 'rogo-cr', 'explain_cr', {
          changeRequestId: '77777777-7777-4777-8777-777777777777',
        }),
      ),
    ).toBe('NOT_FOUND');
    expect(
      await refusal(call(editor, 'viewer-a', 'rogo-work', 'list_work_items', { customerId: B })),
    ).toBe('NOT_FOUND');
  });
});

describe('what the model reads', () => {
  it('is the answer redacted: the caller is you, others by first appearance', async () => {
    answers.set('explain_cr', {
      redoRequests: [{ requestedBy: 'auth0|someone' }, { requestedBy: 'engineer-a' }],
    });
    const shown = await call(inA, 'engineer-a', 'rogo-cr', 'explain_cr', { changeRequestId: CR_A });
    expect(shown).toEqual({ redoRequests: [{ requestedBy: 'person 1' }, { requestedBy: 'you' }] });
  });

  it('is a provider error turned into a code and a retry hint', async () => {
    answers.set(
      'provider_models',
      new HttpError(
        502,
        'PROVIDER_UNREACHABLE',
        'GET https://splash.internal/v1/models failed',
        undefined,
        {
          retriable: true,
        },
      ),
    );
    await expect(
      call(inA, 'super', 'rogo-ops', 'provider_models', { providerId: 'splash' }),
    ).rejects.toThrow(/^PROVIDER_UNREACHABLE: The provider could not be reached/);
    await expect(
      call(inA, 'super', 'rogo-ops', 'provider_models', { providerId: 'splash' }),
    ).rejects.not.toThrow(/splash\.internal/);
  });

  it('is the check alone when asked without running (`checkToolCall`)', async () => {
    await expect(
      checkToolCall('viewer-a', inA, 'rogo-cr', toolOf('rogo-cr', 'whats_waiting'), {}),
    ).resolves.toMatchObject({
      args: { customerId: A },
      customerId: A,
      viewer: { kind: 'person', sub: 'viewer-a' },
    });
    expect(calls).toEqual([]);
  });
});

// Full Ask access removes cards, not the caller or the subject/permission checks.
describe('full and confined Ask calls', () => {
  it('full access still shows a card for an action its catalog reserves to a person', async () => {
    const set = toolsetOf('rogo-cr');
    const ordinary = set.tools.find((tool) => tool.name === 'pause_cr');
    if (ordinary?.act === undefined) throw new Error('No card act fixture');
    const personal = {
      ...ordinary,
      act: { ...ordinary.act, personOnly: () => Promise.resolve(true) },
    };
    await callGuarded(
      set,
      personal,
      { changeRequestId: CR_A, reason: 'A named check waiver.' },
      ctx({ ...inA, access: 'full' }, 'engineer-a'),
    );
    expect(calls).toEqual([expect.objectContaining({ via: 'request' })]);
  });
  it.each(['full', 'confined'] as const)('%s uses the matching act path', async (access) => {
    await call({ ...inA, access }, 'super', 'rogo-cr', 'pause_cr', {
      changeRequestId: CR_A,
      reason: 'The person asked to pause it.',
    });
    expect(calls).toEqual([
      expect.objectContaining({
        tool: 'pause_cr',
        via: access === 'full' ? 'perform' : 'request',
        caller: expect.objectContaining({ kind: 'person_via_model', way: 'conversation', access }),
      }),
    ]);
  });

  it('full still refuses a missing person, a revoked permission and another customer’s subject', async () => {
    const full: GuardWay = { ...inA, access: 'full' };
    expect(
      await refusal(
        call(full, null, 'rogo-cr', 'pause_cr', { changeRequestId: CR_A, reason: 'r' }),
      ),
    ).toBe('FORBIDDEN');
    expect(
      await refusal(
        call(full, 'viewer-a', 'rogo-cr', 'pause_cr', { changeRequestId: CR_A, reason: 'r' }),
      ),
    ).toBe('FORBIDDEN');
    expect(
      await refusal(
        call(full, 'engineer-a', 'rogo-cr', 'pause_cr', { changeRequestId: CR_B, reason: 'r' }),
      ),
    ).toBe('NOT_FOUND');
    expect(calls).toEqual([]);
  });
});

it('runs a declared reversible alone act through the same permission guard and persists its Undo metadata', async () => {
  const ordinary = toolOf('rogo-cr', 'pause_cr');
  if (ordinary.act === undefined) throw new Error('fixture act');
  const row: CatalogTool = {
    ...ordinary,
    act: {
      ...ordinary.act,
      reversible: true,
      decide: () => Promise.resolve({ decision: 'alone', reason: 'Undoable' }),
    },
  };
  answers.set('pause_cr', {
    result: { paused: true },
    undo: { tool: 'pause_cr', args: { changeRequestId: CR_A } },
    preview: { before: 'active', after: 'paused' },
  });
  const events: unknown[] = [];
  const context = ctx(inA, 'engineer-a');
  const answer = await callGuarded(
    toolsetOf('rogo-cr'),
    row,
    { changeRequestId: CR_A, reason: 'r' },
    context,
    {
      callId: 'action',
      awaitOwnerAnswer: () => Promise.reject(new Error('No questions in this test')),
      emitEvent: (event) => {
        events.push(event);
      },
    },
  );
  expect(answer).toMatchObject({ result: { paused: true } });
  expect(calls.at(-1)).toMatchObject({ via: 'perform' });
  expect(events).toEqual([
    expect.objectContaining({
      kind: 'act.completed',
      undo: { tool: 'pause_cr', args: { changeRequestId: CR_A } },
      preview: { before: 'active', after: 'paused' },
    }),
  ]);
  grants.revokeAll('engineer-a');
  expect(
    await refusal(callGuarded(toolsetOf('rogo-cr'), row, { changeRequestId: CR_A }, context)),
  ).toBe('NOT_FOUND');
});
