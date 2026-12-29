import { randomUUID } from 'node:crypto';

import { type EditorClient, reversibleActResultSchema } from '@rogo/api-schemas';
import { type ZodRawShape, type ZodType, z } from 'zod';
import { getLogger } from '../../../logger.js';
import {
  decisionFor,
  type GrantView,
  getGrants,
  recordDecision,
} from '../../../organization/core/ports/Grants.port.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { actRoute } from '../../../platform/core/agent-approvals/act-route.js';
import {
  approval,
  executionProject,
  fields,
} from '../../../platform/core/agent-toolsets/command-access.js';
import type {
  CatalogAct,
  CatalogTool,
  ToolCall,
  ToolRefusal,
  Toolset,
  ToolsetId,
} from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import {
  accessOf,
  offerable,
  offeredPermission,
  subjectArgument,
  type ToolAccess,
} from '../../../platform/core/agent-toolsets/tool-access.js';
import { agentActionFact } from '../../../platform/core/audit/action.js';
import { emitAudit } from '../../../platform/core/ports/AuditEmitter.port.js';
import { getSubjectCustomers } from '../../../platform/core/ports/SubjectCustomers.port.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type {
  PersonViaConversation,
  PersonViaModelActor,
} from '../../../shared/core/domain/actor.js';
import { actorId, headlessRunActor } from '../../../shared/core/domain/actor.js';
import type { AskAccess } from '../../../shared/core/domain/ask-access.js';
import type { Permission, Place } from '../../../shared/core/domain/permission.js';
import { inConversation } from '../../../shared/core/domain/tool-caller.js';
import { askAccessPolicy } from '../assist/access-policy.js';
import {
  type PeopleBook,
  redactForModel,
  redactRefusalForModel,
} from '../domain/model-redaction.js';
import type { ToolRef } from '../ports/ConversationPurposes.port.js';
import type {
  SessionToolContext,
  SessionToolDefinition,
  SessionToolServer,
} from '../ports/session-tools.js';

import { actThroughCard } from './act-card.js';

// Where the call comes from: a conversation (its customer, null for one of no customer) or the
// person's own editor.
export type GuardWay =
  | {
      readonly way: 'conversation';
      readonly access?: AskAccess;
      readonly conversationId: string;
      readonly customerId: string | null;
      readonly model: string | null;
    }
  | { readonly way: 'editor'; readonly client: EditorClient };

export interface RunWay {
  readonly way: 'run';
  readonly runId: string;
  readonly changeRequestId: string | null;
  readonly customerId: string;
  readonly readOnly: boolean;
}

export type CallWay = GuardWay | RunWay;

export type GuardCode = 'FORBIDDEN' | 'NOT_FOUND' | 'VALIDATION_FAILED' | 'UNAVAILABLE';

// R7.2: out of scope and missing say the same; a permission refusal says nothing of what is there.
const SAYS: ReadonlyMap<GuardCode, string> = new Map<GuardCode, string>([
  ['FORBIDDEN', 'You don’t have permission to do that here.'],
  ['NOT_FOUND', 'Not found.'],
  ['VALIDATION_FAILED', 'Name a customer: `customerId` is one of the customers you may see.'],
  ['UNAVAILABLE', 'Permissions could not be read just now. Try again in a moment.'],
]);

export class ToolRefusedError extends Error {
  constructor(
    readonly code: GuardCode,
    message: string = SAYS.get(code) ?? code,
  ) {
    super(message);
    this.name = 'ToolRefusedError';
  }
}

const refuse = (code: GuardCode): ToolRefusedError => new ToolRefusedError(code);

// The `rogo` toolset's customer is the caller's, implied: a System's own, a conversation's. Where
// none is implied the guard offers an optional `customerId` and pins the caller by it.
const IMPLIED_CUSTOMER: ReadonlySet<ToolsetId> = new Set(['rogo']);

interface WayRules {
  readonly customer: string | null;
  readonly pinsArgument: boolean;
  readonly everyTool: boolean;
  readonly only?: readonly ToolRef[];
  readonly siteTools: boolean;
  readonly editorTools: boolean;
  readonly acts: boolean;
}

function rulesOf(way: CallWay): WayRules {
  switch (way.way) {
    case 'conversation': {
      const { access, everyTool, tools } = askAccessPolicy(way.access);
      return {
        customer: way.customerId,
        pinsArgument: false,
        everyTool,
        ...(tools !== undefined && { only: tools }),
        siteTools: access === 'site',
        editorTools: everyTool,
        acts: true,
      };
    }
    case 'editor': {
      return {
        customer: null,
        pinsArgument: false,
        everyTool: false,
        siteTools: false,
        editorTools: true,
        acts: true,
      };
    }
    case 'run': {
      return {
        customer: way.customerId,
        pinsArgument: true,
        everyTool: false,
        siteTools: false,
        editorTools: false,
        acts: !way.readOnly,
      };
    }
  }
}

// Every Grants read fails closed: a store that throws refuses the call, and is logged.
async function held<T>(read: () => Promise<T>, what: Record<string, unknown>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    getLogger().error({ ...what, err: error }, 'conversation.grants_unreadable');
    throw refuse('UNAVAILABLE');
  }
}

function grantsFor(sub: string): Promise<GrantView> {
  return held(() => getGrants().read(sub), {});
}

async function viewerFor(sub: string): Promise<Viewer> {
  return Viewer.person(sub, await grantsFor(sub));
}

async function effectiveWay(view: Viewer, way: GuardWay): Promise<GuardWay> {
  return way.way === 'conversation' &&
    rulesOf(way).everyTool &&
    !(await view.can('rogo.admin', 'everything'))
    ? { ...way, access: 'confined' }
    : way;
}

async function narrowPlaces(view: Viewer, permission: Permission): Promise<Place[]> {
  const places: Place[] = [];
  for (const grant of view.placesWith(permission)) {
    if (grant.kind !== 'project' && grant.kind !== 'product') continue;
    const place = await getOrgDirectory().placeOf(grant.kind, grant.id);
    if (place) places.push(place);
  }
  return places;
}

async function holdsForScope(
  view: Viewer,
  permission: Permission,
  customerId: string | null,
  access: ToolAccess,
  byPermission: Map<Permission, Place[]>,
): Promise<boolean> {
  if (permission.startsWith('rogo.') || access.scope.includes('rogo-x')) {
    return (await decisionFor(view, permission, 'everything')) === 200;
  }
  const needsCustomer =
    access.customerWide ??
    (!access.subjects?.length && !access.filtered && access.scope.includes('cust'));
  if (customerId === null) {
    if (!needsCustomer) return (await decisionFor(view, permission, 'anywhere')) === 200;
    return view.placesWith(permission).some(({ kind }) => kind !== 'project' && kind !== 'product');
  }
  if ((await decisionFor(view, permission, { customerId })) === 200) return true;
  if (needsCustomer) return false;
  const scoped = byPermission.get(permission) ?? (await narrowPlaces(view, permission));
  byPermission.set(permission, scoped);
  return scoped.some((place) => place.customerId === customerId);
}

function accessHere(
  toolset: ToolsetId,
  tool: CatalogTool,
  rules: WayRules,
): ToolAccess | undefined {
  if (tool.siteOnly && !rules.siteTools) return undefined;
  if (!rules.everyTool && tool.callers !== 'any') return undefined;
  if (rules.only?.some((ref) => ref.toolset === toolset && ref.tool === tool.name) === false)
    return undefined;
  if (!rules.editorTools && (tool.editorOnly === true || (tool.effect === 'act' && !tool.card)))
    return undefined;
  if (!rules.acts && tool.effect === 'act') return undefined;
  const own = accessOf(toolset, tool.name);
  const access = rules.everyTool && own?.scope.includes('sys') ? accessOf('rogo', tool.name) : own;
  if (access === undefined || !offerable(access)) return undefined;
  const acrossCustomers = access.scope.includes('rogo-x');
  return acrossCustomers && !rules.everyTool && rules.customer !== null ? undefined : access;
}

export interface ToolCandidate {
  readonly toolset: ToolsetId;
  readonly tool: CatalogTool;
}

// The tools a model is offered for this person, of the candidates (`personTools`, or 14's
// editor list). Computed at every session open, and per POST in the editor.
export async function offeredTools(
  sub: string | null,
  way: GuardWay,
  candidates: readonly ToolCandidate[],
): Promise<ToolRef[]> {
  if (sub === null) return [];
  const view = await viewerFor(sub);
  return offeredFor(view, await effectiveWay(view, way), candidates);
}

export function offeredToRun(
  way: RunWay,
  candidates: readonly ToolCandidate[],
): Promise<ToolRef[]> {
  return offeredFor(Viewer.system(way.customerId), way, candidates);
}

async function offeredFor(
  view: Viewer,
  way: CallWay,
  candidates: readonly ToolCandidate[],
): Promise<ToolRef[]> {
  const byPermission = new Map<Permission, Place[]>();
  const offered: ToolRef[] = [];
  const rules = rulesOf(way);
  for (const { toolset, tool } of candidates) {
    const access = accessHere(toolset, tool, rules);
    if (access === undefined) continue;
    const permission = offeredPermission(access);
    if (permission === null) continue;
    if (
      await held(() => holdsForScope(view, permission, rules.customer, access, byPermission), {
        permission,
      })
    ) {
      offered.push({ toolset, tool: tool.name });
    }
  }
  return offered;
}

// The input shape the model is shown: a `cust` tool's `customerId` removed where the conversation
// pins one; optional where it does not (the editor, a conversation of no customer), so the guard
// can fill it; the `rogo` toolset's optional `customerId` added where no customer is implied.
export function exposedShape(toolset: ToolsetId, tool: CatalogTool, way: CallWay): ZodRawShape {
  const access = accessOf(toolset, tool.name);
  const shape: Record<string, ZodType> = { ...(tool.inputShape as Record<string, ZodType>) };
  if (access?.scope.includes('cust') !== true) return shape;
  const pinned = rulesOf(way).customer !== null;
  if (IMPLIED_CUSTOMER.has(toolset)) {
    if (!pinned) {
      shape['customerId'] = z
        .string()
        .min(1)
        .optional()
        .describe('The customer this is about; leave it out when you may see only one.');
    }
    return shape;
  }
  const own = new Map(Object.entries(shape)).get('customerId');
  if (pinned) {
    return Object.fromEntries(Object.entries(shape).filter(([key]) => key !== 'customerId'));
  }
  if (own !== undefined) shape['customerId'] = own.optional();
  return shape;
}

// The permission a call needs: read over its subject where it depends on one (`intake_approve`).
async function permissionOf(
  access: ToolAccess,
  args: Record<string, unknown>,
): Promise<Permission> {
  const { permission } = access;
  if (permission === null) throw refuse('FORBIDDEN');
  if (typeof permission === 'string') return permission;
  const id = new Map(Object.entries(args)).get(permission.arg);
  const value =
    typeof id === 'string' ? await getSubjectCustomers().fact(permission.fact, id) : null;
  return permission.of(value);
}

// Every id an argument path holds: `changeRequestId`, `edge.afterId`, `after[]`.
function valuesAt(args: unknown, path: string): string[] {
  const [head = '', ...rest] = path.split('.');
  const many = head.endsWith('[]');
  const key = many ? head.slice(0, -2) : head;
  if (args === null || typeof args !== 'object') return [];
  const value = new Map(Object.entries(args as Record<string, unknown>)).get(key);
  let items: unknown[] = [value];
  if (many) items = Array.isArray(value) ? (value as unknown[]) : [];
  return items.flatMap((item) => {
    if (rest.length > 0) return valuesAt(item, rest.join('.'));
    if (typeof item === 'string' && item !== '') return [item];
    const ref = subjectRefOf(item);
    return ref === null ? [] : [ref];
  });
}

// A next-actions subject (`{ type, id }`, _docs/features/next-actions.md) as its resolver reads it.
function subjectRefOf(item: unknown): string | null {
  if (item === null || typeof item !== 'object') return null;
  const fields = new Map(Object.entries(item as Record<string, unknown>));
  const type = fields.get('type');
  const id = fields.get('id');
  return typeof type === 'string' && typeof id === 'string' && type !== '' && id !== ''
    ? `${type}:${id}`
    : null;
}

export interface CheckedCall {
  // The arguments the tool parses with its full schema: the customer filled in.
  readonly args: Record<string, unknown>;
  // The customer the caller is pinned to (a conversation's, or the one this call named); null for
  // none.
  readonly customerId: string | null;
  // Who the call was checked for: the same view the tool reads with.
  readonly viewer: Viewer;
}

async function customerOfCall(
  view: Viewer,
  permission: Permission,
  pinned: string | null,
  named: unknown,
): Promise<string | null> {
  if (pinned !== null) return pinned;
  if (typeof named === 'string' && named !== '') return named;
  const customers = await availableCustomers(view, permission);
  if (customers === null) return null;
  const [only, ...more] = customers;
  if (only === undefined) throw refuse('FORBIDDEN');
  if (more.length > 0) throw refuse('VALIDATION_FAILED');
  return only;
}

async function availableCustomers(
  view: Viewer,
  permission: Permission,
): Promise<Set<string> | null> {
  const customers = new Set<string>();
  for (const place of view.placesWith(permission)) {
    if (place.kind === 'everything') return null;
    if (place.kind === 'customer') customers.add(place.id);
    if (place.kind === 'client') {
      for (const customer of await getOrgDirectory().customers(place.id))
        customers.add(customer.id);
    }
  }
  for (const place of await narrowPlaces(view, permission)) customers.add(place.customerId);
  return customers;
}

async function targetPlaces(
  tool: string,
  access: ToolAccess,
  args: Record<string, unknown>,
  customerId: string | null,
): Promise<Place[]> {
  const places: Place[] = [];
  for (const path of access.subjects ?? []) {
    if (tool === 'product_work_create' && path === 'productId') {
      if (!(await executionProject(args['productId'], args['projectId'])))
        throw refuse('NOT_FOUND');
      continue;
    }
    for (const id of valuesAt(args, path)) {
      const place = await getSubjectCustomers().placeOf(subjectArgument(path), id);
      if (!place || (customerId !== null && place.customerId !== customerId))
        throw refuse('NOT_FOUND');
      places.push(place);
    }
  }
  return places;
}

async function authorizePlaces(
  view: Viewer,
  permission: Permission,
  places: readonly Place[],
  customerId: string | null,
  access: ToolAccess,
  args: Readonly<Record<string, unknown>>,
): Promise<void> {
  let forbidden = false;
  for (const place of places) {
    const decision = await decisionFor(view, permission, place);
    if (decision === 404) throw refuse('NOT_FOUND');
    if (decision === 403) forbidden = true;
  }
  if (
    access.customerWide ||
    access.customerWideWhen?.(args) ||
    (places.length === 0 && !access.filtered)
  ) {
    const decision = await decisionFor(
      view,
      permission,
      customerId ? { customerId } : 'everything',
    );
    if (decision === 404) throw refuse('NOT_FOUND');
    if (decision === 403) forbidden = true;
  }
  if (forbidden) throw refuse('FORBIDDEN');
}

async function checkFilteredCustomer(
  view: Viewer,
  permission: Permission,
  customerId: string | null,
) {
  if (customerId === null) return;
  const allowed = await availableCustomers(view, permission);
  if (allowed !== null && !allowed.has(customerId)) throw refuse('NOT_FOUND');
}

async function checkApprovalSubject(
  view: Viewer,
  toolset: ToolsetId,
  tool: CatalogTool,
  args: Record<string, unknown>,
) {
  const subject = fields(args['subject']);
  if (
    toolset === 'rogo-cr' &&
    subject['type'] === 'approval' &&
    (tool.name === 'act' || tool.name === 'next_actions')
  ) {
    const status = await approval(view, subject['id'], tool.name === 'next_actions');
    if (status !== 200) throw refuse(status === 403 ? 'FORBIDDEN' : 'NOT_FOUND');
  }
}

async function checkAgainst(
  view: Viewer,
  way: CallWay,
  toolset: ToolsetId,
  tool: CatalogTool,
  input: Record<string, unknown>,
): Promise<CheckedCall> {
  const rules = rulesOf(way);
  const access = accessHere(toolset, tool, rules);
  if (access === undefined) throw refuse('FORBIDDEN');
  const args = { ...input };
  if (rules.pinsArgument && 'customerId' in tool.inputShape) args['customerId'] = rules.customer;
  const permission = await permissionOf(access, args);
  let customerId = rules.customer;
  if (
    access.scope.includes('rogo') ||
    access.scope.includes('rogo-x') ||
    access.scope.includes('own') ||
    (access.filtered && toolset === 'rogo-cr')
  ) {
    if (!(await holdsForScope(view, permission, customerId, access, new Map())))
      throw refuse('FORBIDDEN');
    return { args, customerId, viewer: view };
  }
  if (
    access.scope.includes('cust') &&
    (IMPLIED_CUSTOMER.has(toolset) || 'customerId' in tool.inputShape)
  ) {
    customerId = await customerOfCall(view, permission, rules.customer, args['customerId']);
    if (access.filtered) await checkFilteredCustomer(view, permission, customerId);
    if (IMPLIED_CUSTOMER.has(toolset) || customerId === null) delete args['customerId'];
    else args['customerId'] = customerId;
  }
  const places = await targetPlaces(tool.name, access, args, customerId);
  await checkApprovalSubject(view, toolset, tool, args);
  await authorizePlaces(view, permission, places, customerId, access, args);
  return { args, customerId, viewer: view };
}

export async function checkToolCall(
  sub: string | null,
  way: GuardWay,
  toolset: ToolsetId,
  tool: CatalogTool,
  input: Record<string, unknown>,
): Promise<CheckedCall> {
  if (sub === null) throw refuse('FORBIDDEN');
  const view = await viewerFor(sub);
  return checkAgainst(view, await effectiveWay(view, way), toolset, tool, input);
}

type Caller =
  | { readonly sub: string; readonly view: Viewer; readonly way: GuardWay }
  | { readonly sub: null; readonly view: Viewer; readonly way: RunWay };

async function callerOf(ctx: GuardContext): Promise<Caller> {
  const { way } = ctx;
  if (way.way === 'run') return { sub: null, view: Viewer.system(way.customerId), way };
  const sub = ctx.callerOf?.() ?? null;
  if (sub === null) throw refuse('FORBIDDEN');
  const view = await viewerFor(sub);
  return { sub, view, way: await effectiveWay(view, way) };
}

// Who the tool is called by: the person through this conversation's model, or their editor.
function viaCaller(sub: string, way: GuardWay, customerId: string | null): PersonViaModelActor {
  return way.way === 'conversation'
    ? {
        kind: 'person_via_model',
        way: 'conversation',
        sub,
        conversationId: way.conversationId,
        model: way.model,
        customerId: way.customerId ?? customerId,
        ...(way.access !== undefined && { access: way.access }),
      }
    : { kind: 'person_via_model', way: 'editor', sub, client: way.client, customerId };
}

export interface GuardContext {
  readonly way: CallWay;
  // The sender of the running turn (A3's `ConversationCallers.current`), or the editor's person;
  // null: nobody, and every call is refused. A headless run has none: its way names it.
  readonly callerOf?: () => string | null;
  // The names the model has been shown, carried across calls (`redactForModel`).
  readonly book: PeopleBook;
  // The room's people, whose subs are replaced in free text.
  readonly roomPeople?: () => readonly string[];
  // How long an act's card holds the model's call at most (11 A2); `CARD_WAIT_MAX_MS` by default.
  readonly cardWaitMs?: number;
  // The MCP call's abort signal (the editor's), passed on to a read's `run`.
  readonly signal?: AbortSignal;
}

function recordToolRefusal(code: GuardCode, personId?: string) {
  if (code === 'UNAVAILABLE') recordDecision(503, personId);
  if (code === 'FORBIDDEN') recordDecision(403, personId);
  if (code === 'NOT_FOUND') recordDecision(404, personId);
}

interface CallLog {
  readonly ids: Record<string, unknown>;
  readonly called: string;
  readonly refused: string;
}

function logOf(way: CallWay): CallLog {
  if (way.way === 'run') {
    return {
      ids: {
        runId: way.runId,
        ...(way.changeRequestId !== null && { changeRequestId: way.changeRequestId }),
      },
      called: 'run.rogo_tool_called',
      refused: 'run.rogo_tool_refused',
    };
  }
  return {
    ids: {
      conversationId: way.way === 'conversation' ? way.conversationId : null,
      ...(way.way === 'conversation' && way.access !== undefined && { access: way.access }),
    },
    called: 'conversation.tool_called',
    refused: 'conversation.tool_refused',
  };
}

function logToolError(
  way: CallWay,
  tool: string,
  refusal: ToolRefusal,
  rewritten: boolean,
  error: unknown,
): void {
  if (way.way === 'run') {
    const { ids, refused } = logOf(way);
    const line = { ...ids, tool, code: refusal.code };
    if (refusal.status >= 500) getLogger().error({ ...line, err: error }, 'run.rogo_tool_failed');
    else getLogger().info(line, refused);
  } else if (rewritten) {
    getLogger().warn(
      { tool, code: refusal.code, original: refusal.message },
      'conversation.tool_error_redacted',
    );
  }
}

function auditFullCardlessAct(
  tool: CatalogTool,
  caller: PersonViaConversation,
  args: Record<string, unknown>,
): void {
  const reason =
    typeof args['reason'] === 'string' ? args['reason'] : `Full Ask called ${tool.name}.`;
  emitAudit({
    type: 'agent.action_taken',
    subject: {},
    payload: {
      tool: tool.name,
      subject: { kind: 'conversation', id: caller.conversationId },
      agent: agentActionFact(
        {
          tool: tool.name,
          decision: 'alone',
          access: 'full',
          reason,
          requestedBy: actorId(caller),
          approvedBy: null,
          requestId: null,
          executionId: randomUUID(),
          via: { conversationId: caller.conversationId, model: caller.model },
        },
        'done',
      ),
    },
  });
}

function cardOutcomeOnly(outcome: unknown): unknown {
  if (outcome === null || typeof outcome !== 'object') return outcome;
  const { status, pending, says } = outcome as Record<string, unknown>;
  return {
    status,
    ...(pending === true && { pending }),
    ...(typeof says === 'string' && { says }),
  };
}

function emitAloneAct(
  toolset: Toolset,
  tool: CatalogTool,
  output: unknown,
  session: SessionToolContext,
): void {
  const metadata = reversibleActResultSchema.parse(output);
  session.emitEvent({
    kind: 'act.completed',
    actor: 'system',
    refId: randomUUID(),
    toolset: toolset.id,
    tool: tool.name,
    summary: tool.description.slice(0, 4000),
    undo: metadata.undo,
    ...(metadata.preview !== undefined && { preview: metadata.preview }),
  });
}

async function runForStep(
  toolset: Toolset,
  tool: CatalogTool,
  way: RunWay,
  viewer: Viewer,
  args: Record<string, unknown>,
): Promise<unknown> {
  const caller = headlessRunActor(way.runId, way.customerId);
  if (tool.effect === 'read') return tool.run(caller, args, { viewer });
  const { act } = tool;
  if (act === undefined) throw refuse('FORBIDDEN');
  const { decision } = await act.decide(caller, args, viewer);
  const route = actRoute({
    way: 'step',
    decision,
    reversible: act.reversible === true,
    ownRequest: accessOf(toolset.id, tool.name)?.scope.includes('own') === true,
    onItself: way.changeRequestId !== null && args['changeRequestId'] === way.changeRequestId,
  });
  if (route === 'now') return tool.run(caller, args, { viewer });
  const { status, requestId, summary, approveUrl, policy, expiresAt } = await act.request(
    caller,
    args,
    viewer,
  );
  return { status, requestId, summary, approveUrl, policy, expiresAt };
}

async function runActTool(
  toolset: Toolset,
  tool: CatalogTool,
  act: CatalogAct,
  caller: PersonViaModelActor,
  args: Record<string, unknown>,
  ctx: GuardContext,
  viewer: Viewer,
  session?: SessionToolContext,
): Promise<unknown> {
  const policy = await act.decide(caller, args, viewer);
  if (!inConversation(caller)) return act.perform(caller, args, viewer);
  const reversible = act.reversible === true;
  const ask = askAccessPolicy(caller.access);
  const route = actRoute({
    way: 'conversation',
    decision: policy.decision,
    reversible,
    personOnly: (await act.personOnly?.(caller, args)) === true,
    cards: ask.cards,
    cardEveryAct: ask.cardEveryAct,
  });
  if (route === 'card') {
    const outcome = await actThroughCard(
      {
        toolset: toolset.id,
        tool,
        caller,
        args,
        session,
        waitMs: ctx.cardWaitMs,
      },
      viewer,
    );
    return ask.cardEveryAct ? cardOutcomeOnly(outcome) : outcome;
  }
  const output = await act.perform(caller, args, viewer);
  if (reversible && policy.decision === 'alone' && session !== undefined)
    emitAloneAct(toolset, tool, output, session);
  return output;
}

function callOf(viewer: Viewer, signal: AbortSignal | undefined): ToolCall {
  return signal === undefined ? { viewer } : { viewer, signal };
}

async function runForPerson(
  toolset: Toolset,
  tool: CatalogTool,
  caller: PersonViaModelActor,
  viewer: Viewer,
  args: Record<string, unknown>,
  ctx: GuardContext,
  session?: SessionToolContext,
): Promise<unknown> {
  if (tool.effect === 'act' && tool.act !== undefined)
    return runActTool(toolset, tool, tool.act, caller, args, ctx, viewer, session);
  const result = await tool.run(caller, args, callOf(viewer, ctx.signal));
  if (tool.effect === 'act' && rulesOf(ctx.way).everyTool && inConversation(caller)) {
    auditFullCardlessAct(tool, caller, args);
  }
  return result;
}

// One call, end to end: check, run (conversation card, editor perform, or direct card-less editor
// act), redact. What a refusal throws is the
// model's tool error; the original of a rewritten provider error goes to the log only.
export async function callGuarded(
  toolset: Toolset,
  tool: CatalogTool,
  input: Record<string, unknown>,
  ctx: GuardContext,
  session?: SessionToolContext,
): Promise<unknown> {
  const ref = { toolset: toolset.id, tool: tool.name };
  const name = `${toolset.id}.${tool.name}`;
  const log = logOf(ctx.way);
  let personId: string | undefined;
  try {
    const who = await callerOf(ctx);
    const { view, way } = who;
    personId = view.personId;
    const { args, customerId } = await checkAgainst(view, way, toolset.id, tool, input);
    const result =
      who.sub === null
        ? await runForStep(toolset, tool, who.way, view, args)
        : await runForPerson(
            toolset,
            tool,
            viaCaller(who.sub, who.way, customerId),
            view,
            args,
            { ...ctx, way },
            session,
          );
    getLogger().info({ ...log.ids, tool: name }, log.called);
    return redactForModel(ref, result, ctx.book, ctx.roomPeople?.() ?? []);
  } catch (error) {
    if (error instanceof ToolRefusedError) {
      if (ctx.way.way !== 'run') recordToolRefusal(error.code, personId);
      getLogger().info({ ...log.ids, tool: name, code: error.code }, log.refused);
      throw error;
    }
    // A subject lookup that threw, a tool's own refusal: the toolset's mapping, then redacted.
    const refusal = toolset.errorOf(error);
    const shown = redactRefusalForModel(refusal, ctx.book);
    logToolError(ctx.way, name, refusal, shown.message !== refusal.message, error);
    throw new ToolErrorForModel(shown.code, shown.message);
  }
}

// A tool's own refusal as the model reads it: the code first, so a model can tell them apart.
export class ToolErrorForModel extends Error {
  constructor(
    readonly code: string,
    readonly says: string,
  ) {
    super(`${code}: ${says}`);
    this.name = 'ToolErrorForModel';
  }
}

// The toolset as one mounted server: the offered tools only, each with its exposed shape and its
// handler through the guard. The server name is the toolset id, so the wire names are the HTTP
// MCPs' (`mcp__rogo-cr__explain_cr`).
export function guardedServer(
  toolset: Toolset,
  offered: readonly ToolRef[],
  ctx: GuardContext,
): SessionToolServer {
  const names = new Set(offered.filter((ref) => ref.toolset === toolset.id).map((ref) => ref.tool));
  const tools: SessionToolDefinition[] = toolset.tools
    .filter((tool) => names.has(tool.name))
    .map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: exposedShape(toolset.id, tool, ctx.way),
      ...(tool.looseInput === true && { looseInput: true }),
      handler: (input, session) => callGuarded(toolset, tool, input, ctx, session),
    }));
  return { serverName: toolset.id, tools };
}
