import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CatalogRogoTools } from '../../src/agent-execution/core/conversations/run-tools-guard.js';
import {
  callGuarded,
  type GuardWay,
  offeredTools,
} from '../../src/agent-execution/core/conversations/tool-guard.js';
import { PeopleBook } from '../../src/agent-execution/core/domain/model-redaction.js';
import {
  crBranch,
  RESULT_MD,
  stepFileRel,
} from '../../src/change-requests/core/deliverables/index.js';
import { getCrDocumentRetention } from '../../src/change-requests/core/ports/CrDocumentRetention.port.js';
import { FakeGrants } from '../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { registerGrants } from '../../src/organization/core/ports/Grants.port.js';
import {
  type CatalogTool,
  getToolset,
  systemCall,
  type Toolset,
  type ToolsetId,
  toolsets,
} from '../../src/platform/core/agent-toolsets/Toolsets.port.js';
import type { SystemActor } from '../../src/shared/core/domain/actor.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import {
  installProjectedInputUpdates,
  setProjectedControlFixture,
} from '../_helpers/cr-state-controls.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId, productId, projectId } = TEST_IDS;
const ADA = 'ada@example.com';
const AS_ADA = { 'x-test-user': ADA };
const REASON = 'The table asks.';

let h: TestHarness;
let runCr: string;
let otherCr: string;
let itemId: string;
let ids: Map<string, string>;
let restore: (() => void)[];

function toolNamed(toolset: ToolsetId, name: string): { toolset: Toolset; tool: CatalogTool } {
  const found = getToolset(toolset);
  const tool = found.tools.find((row) => row.name === name);
  if (tool === undefined) throw new Error(`no ${toolset}.${name}`);
  return { toolset: found, tool };
}

type Invoke = (toolset: ToolsetId, name: string, args: Record<string, unknown>) => Promise<unknown>;

function named(id: string, name: string): string {
  ids.set(id, name);
  return id;
}

function through(way: GuardWay): Invoke {
  return async (id, name, args) => {
    const { toolset, tool } = toolNamed(id, name);
    const offered = await offeredTools(ADA, way, [{ toolset: id, tool }]);
    if (offered.length === 0) ids.set('offered', 'no');
    return callGuarded(toolset, tool, args, {
      way,
      callerOf: () => ADA,
      book: new PeopleBook(ADA),
    });
  };
}

function chat(access?: 'full' | 'confined' | 'site'): Invoke {
  return through({
    way: 'conversation',
    conversationId: named(randomUUID(), 'CHAT'),
    customerId,
    model: 'm',
    ...(access !== undefined && { access }),
  });
}

function step(readOnly: boolean): Invoke {
  const runId = named(randomUUID(), 'RUN');
  const tools = new CatalogRogoTools();
  return (toolset, name, args) =>
    tools.call(
      { runId, changeRequestId: runCr, customerId: null, readOnly },
      `${toolset}.${name}`,
      args,
    );
}

function system(customer: string | null): Invoke {
  const caller: SystemActor = {
    kind: 'system',
    systemId: 'bot',
    name: 'Bot',
    customerId: customer,
  };
  return (id, name, args) => toolNamed(id, name).tool.run(caller, args, systemCall(caller));
}

const CALLERS: readonly [string, () => Invoke][] = [
  ['chat', () => chat()],
  ['full Ask', () => chat('full')],
  ['site Ask', () => chat('site')],
  ['editor', () => through({ way: 'editor', client: 'claude_code' })],
  ['step', () => step(false)],
  ['read-only run', () => step(true)],
  ['customer System', () => system(customerId)],
  ['operations System', () => system(null)],
];

const STEP_KEY = 'default-cr-5--release_planner/cycle-1';

async function deliverableTicket(crId: string): Promise<void> {
  const row = h.store.changeRequests.get(crId);
  if (row === undefined) throw new Error('no change request');
  const worktree = `/fake/repos/${row.repositoryId}/worktrees/cr-${crId}`;
  const branch = crBranch(row.crNumber, row.slug);
  await getGitService().createWorktree(row.repositoryId, crId, branch, 'main');
  const recordId = randomUUID();
  const ticketId = randomUUID();
  const now = new Date();
  h.store.interactiveTickets.set(ticketId, {
    id: ticketId,
    changeRequestId: crId,
    phaseId: null,
    activityType: 'phase_planner',
    activityRecordId: recordId,
    kind: 'human',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: row.crNumber,
    crSlug: row.slug,
    repositoryId: row.repositoryId,
    worktreePath: worktree,
    branch,
    stepKey: STEP_KEY,
    promptSeed: null,
    priorComments: [],
    assigneeUserId: null,
    correlationId: 'corr-1',
    createdAt: now,
    resolvedAt: null,
    resolvedByUserId: null,
  });
  h.store.activityRecords.set(recordId, {
    id: recordId,
    changeRequestId: crId,
    phaseId: null,
    activityType: 'phase_planner',
    agentId: null,
    status: 'waiting',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: { shape: 'human_task', summary: 'waiting', ticketId, waitingFor: 'x' },
    errorMessage: null,
    correlationId: 'corr-1',
    deliveredSha: null,
    startedAt: now,
    completedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  setProjectedControlFixture(h.store, crId, {
    status: 'blocked',
    stepIndex: 5,
    activityType: 'phase_planner',
    park: {
      kind: 'verdict_wait',
      sourceRef: { kind: 'ticket', id: ticketId },
      recordIds: [recordId],
    },
  });
  const path = stepFileRel(row.crNumber, row.slug, STEP_KEY, RESULT_MD);
  await getCrDocumentRetention().retain({
    changeRequestId: crId,
    activityRecordId: recordId,
    path,
    content: 'VERDICT: completed\n',
  });
  await getGitService().writeFile(worktree, path, 'VERDICT: completed\n');
}

function onlyAPerson(): void {
  const { tool } = toolNamed('rogo-work', 'edit_work_item');
  if (tool.act === undefined) throw new Error('no act');
  const { act } = tool;
  act.personOnly = () => Promise.resolve(true);
  restore.push(() => {
    delete act.personOnly;
  });
}

interface Row {
  readonly toolset: ToolsetId;
  readonly name: string;
  readonly args: () => Record<string, unknown>;
  readonly before?: () => Promise<void> | void;
}

const editTitle = () => ({
  customerId,
  workItemId: itemId,
  title: 'Show the VAT number on every invoice',
  reason: REASON,
});

const ROWS: Readonly<Record<string, Row>> = {
  'a read': {
    toolset: 'rogo-work',
    name: 'explain_work_item',
    args: () => ({ customerId, id: itemId }),
  },
  'an editor-only read': {
    toolset: 'rogo-ops',
    name: 'org_list',
    args: () => ({}),
  },
  'a read across customers': { toolset: 'rogo-ops', name: 'subscriptions_list', args: () => ({}) },
  'an act its policy lets run alone': {
    toolset: 'rogo-cr',
    name: 'reconcile_cr',
    args: () => ({ changeRequestId: otherCr, reason: REASON }),
    before: () => deliverableTicket(otherCr),
  },
  'the same act on the step’s own change request': {
    toolset: 'rogo-cr',
    name: 'reconcile_cr',
    args: () => ({ changeRequestId: runCr, reason: REASON }),
    before: () => deliverableTicket(runCr),
  },
  'an act that needs approval': {
    toolset: 'rogo-work',
    name: 'edit_work_item',
    args: editTitle,
  },
  'an act only a person can make': {
    toolset: 'rogo-work',
    name: 'edit_work_item',
    args: editTitle,
    before: onlyAPerson,
  },
  'an act run as the person': {
    toolset: 'rogo',
    name: 'work_item_create',
    args: () => ({
      kind: 'request',
      title: 'Rounding is off by a cent',
      description: 'Totals are rounded per line.',
      acceptanceCriteria: 'Totals match the invoice',
      changeRequestId: otherCr,
      projectIds: [projectId],
    }),
  },
  'a reversible product act': {
    toolset: 'product',
    name: 'idea_capture',
    args: () => ({ customerId, opId: 'op-1', projectId, title: 'Dark invoices' }),
  },
  'an act with no card': {
    toolset: 'rogo-ops',
    name: 'client_create',
    args: () => ({ name: 'Initech' }),
  },
  'an act a site Ask has': {
    toolset: 'product',
    name: 'area_create',
    args: () => ({ customerId, opId: 'op-2', productId, title: 'Billing' }),
  },
};

const wordOf = (value: unknown): string => {
  let text = typeof value === 'string' ? value : String(value);
  for (const [id, name] of ids) text = text.replaceAll(id, name);
  return text;
};

function auditLines(): string[] {
  const lines = h.audit.events.flatMap((event) => {
    const agent = (event.payload as { agent?: Record<string, unknown> }).agent;
    if (agent === undefined) return [];
    const access = agent['access'] === undefined ? '' : ` access=${wordOf(agent['access'])}`;
    return [
      `${event.type} ${wordOf(agent['tool'])} ${wordOf(agent['decision'])} by=${wordOf(agent['requestedBy'])} approvedBy=${wordOf(agent['approvedBy'])}${access}`,
    ];
  });
  h.audit.clear();
  return lines;
}

function outcomeOf(answer: unknown): string {
  const status = (answer as { status?: unknown } | null)?.status;
  return status === 'needs_approval' ? 'request' : 'ran';
}

function codeOf(error: unknown): string {
  const { code, message } = error as { code?: unknown; message: string };
  return `refused ${typeof code === 'string' ? code : message}`;
}

async function cell(row: Row, invoke: Invoke): Promise<Record<string, unknown>> {
  const outcome = await invoke(row.toolset, row.name, row.args()).then(outcomeOf, codeOf);
  const requests = await h.approvals.list({ limit: 10 });
  const seen: Record<string, unknown> = { outcome };
  const lines = auditLines();
  if (lines.length > 0) seen['audit'] = lines;
  const [filed] = requests;
  if (filed === undefined) return seen;
  seen['request'] = `${filed.status} by=${wordOf(filed.requestedBy)}`;
  if (filed.status !== 'pending') return seen;
  const approved = await request(h.app)
    .post(`/api/agent-approvals/${filed.id}/approve`)
    .set(AS_ADA);
  const decided = approved.body.data?.request as
    | { status: string; result?: { code?: string } | null }
    | undefined;
  seen['approved'] = decided?.status ?? `HTTP ${String(approved.status)}`;
  const after = auditLines();
  if (after.length > 0) seen['approvedAudit'] = after;
  return seen;
}

async function recordedBy(): Promise<string[]> {
  const listed = await request(h.app).get(`/api/work-items?customerId=${customerId}`).set(AS_ADA);
  const { data } = listed.body as { data: unknown };
  const page = (Array.isArray(data) ? data : (data as { items: unknown[] }).items) as {
    id: string;
    createdBy: unknown;
  }[];
  return [
    ...page
      .filter(({ id }) => id !== itemId)
      .map((item) => `work item by=${wordOf(JSON.stringify(item.createdBy))}`),
    ...[...h.product.memory.state.ideas.values()].map((idea) => `idea ${idea.title}`),
    ...[...h.product.memory.state.areas.values()].map((area) => `area ${area.title}`),
  ];
}

describe('who may call what, and what is left behind', () => {
  beforeEach(async () => {
    restore = [];
    ids = new Map();
    h = buildTestApp();
    installProjectedInputUpdates(h.store);
    registerGrants(new FakeGrants().grant(ADA, 'super_admin', '*'));
    runCr = (await seedChangeRequest(h, { title: 'The run', status: 'blocked' })).id;
    otherCr = (await seedChangeRequest(h, { title: 'Another', status: 'blocked' })).id;
    const res = await request(h.app)
      .post('/api/work-items')
      .set(AS_ADA)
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
    itemId = (res.body.data as { id: string }).id;
    h.audit.clear();
  });

  afterEach(() => {
    for (const undo of restore) undo();
    vi.restoreAllMocks();
    resetAllPorts();
  });

  it('names tools the catalog has', () => {
    const rows = toolsets(true).flatMap(({ id, tools }) =>
      tools.map(({ name }) => `${id}.${name}`),
    );
    for (const { toolset, name } of Object.values(ROWS)) {
      expect(rows).toContain(`${toolset}.${name}`);
    }
  });

  describe.each(Object.keys(ROWS))('%s', (label) => {
    it.each(CALLERS)('%s', async (_caller, open) => {
      const row = new Map(Object.entries(ROWS)).get(label);
      if (row === undefined) throw new Error(label);
      await row.before?.();
      h.audit.clear();
      const seen = await cell(row, open());
      const by = await recordedBy();
      expect({ ...seen, ...(by.length > 0 && { recorded: by }) }).toMatchSnapshot();
    });
  });
});
