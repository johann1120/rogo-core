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
import {
  approval,
  executionProject,
  fields,
} from '../../../platform/core/agent-toolsets/command-access.js';
import type {
  CatalogTool,
  ToolCall,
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
import { actorId } from '../../../shared/core/domain/actor.js';
import type { AskAccess } from '../../../shared/core/domain/ask-access.js';
import type { Permission, Place } from '../../../shared/core/domain/permission.js';
import { type AskAccessPolicy, askAccessPolicy } from '../assist/access-policy.js';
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

const conversationCustomer = (way: GuardWay): string | null =>
  way.way === 'conversation' ? way.customerId : null;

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
  return way.way === 'conversation' && fullAsk(way) && !(await view.can('rogo.admin', 'everything'))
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
  way: GuardWay,
  access: ToolAccess,
  byPermission: Map<Permission, Place[]>,
): Promise<boolean> {
  if (permission.startsWith('rogo.') || access.scope.includes('rogo-x')) {
    return (await decisionFor(view, permission, 'everything')) === 200;
  }
  const customerId = conversationCustomer(way);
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

function fullAsk(way: GuardWay): boolean {
  return way.way === 'conversation' && askAccessPolicy(way.access).everyTool;
}

function accessForWay(
  toolset: ToolsetId,
  tool: CatalogTool,
  way: GuardWay,
): ToolAccess | undefined {
  if (tool.siteOnly && (way.way !== 'conversation' || way.access !== 'site')) return undefined;
  const access = accessOf(toolset, tool.name);
  return fullAsk(way) && access?.scope.includes('sys') ? accessOf('rogo', tool.name) : access;
}

function offList(way: GuardWay, toolset: ToolsetId, tool: string): boolean {
  if (way.way !== 'conversation') return false;
  const list = askAccessPolicy(way.access).tools;
  return list !== undefined && !list.some((ref) => ref.toolset === toolset && ref.tool === tool);
}

function fitsScope(access: ToolAccess, way: GuardWay): boolean {
  // Facts across customers only where no customer is pinned.
  return fullAsk(way) || !access.scope.includes('rogo-x') || conversationCustomer(way) === null;
}

export interface ToolCandidate {
  readonly toolset: ToolsetId;
  readonly tool: CatalogTool;
}

// The tools a model is offered for this person, of the candidates (the purpose's allow-list, or 14's
// editor list). Computed at every session open, and per POST in the editor.
function notForConversation(way: GuardWay, tool: CatalogTool): boolean {
  return (
    way.way === 'conversation' &&
    !fullAsk(way) &&
    (tool.editorOnly === true || (tool.effect === 'act' && !tool.card))
  );
}

export async function offeredTools(
  sub: string | null,
  way: GuardWay,
  candidates: readonly ToolCandidate[],
): Promise<ToolRef[]> {
  if (sub === null) return [];
  const view = await viewerFor(sub);
  way = await effectiveWay(view, way);
  const byPermission = new Map<Permission, Place[]>();
  const offered: ToolRef[] = [];
  for (const { toolset, tool } of candidates) {
    const access = accessForWay(toolset, tool, way);
    if (access === undefined || !offerable(access) || (!fullAsk(way) && tool.callers !== 'any'))
      continue;
    if (offList(way, toolset, tool.name) || notForConversation(way, tool)) continue;
    if (!fitsScope(access, way)) continue;
    const permission = offeredPermission(access);
    if (permission === null) continue;
    if (
      await held(() => holdsForScope(view, permission, way, access, byPermission), { permission })
    ) {
      offered.push({ toolset, tool: tool.name });
    }
  }
  return offered;
}

// The input shape the model is shown: a `cust` tool's `customerId` removed where the conversation
// pins one; optional where it does not (the editor, a conversation of no customer), so the guard
// can fill it; the `rogo` toolset's optional `customerId` added where no customer is implied.
export function exposedShape(toolset: ToolsetId, tool: CatalogTool, way: GuardWay): ZodRawShape {
  const access = accessOf(toolset, tool.name);
  const shape: Record<string, ZodType> = { ...(tool.inputShape as Record<string, ZodType>) };
  if (access?.scope.includes('cust') !== true) return shape;
  const pinned = conversationCustomer(way) !== null;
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
  way: GuardWay,
  named: unknown,
): Promise<string | null> {
  const pinned = conversationCustomer(way);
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

// The tool may reach a person at all, here: an entry that is offerable, a row the catalog serves
// people, a scope that fits.
function accessFor(toolset: ToolsetId, tool: CatalogTool, way: GuardWay): ToolAccess {
  const access = accessForWay(toolset, tool, way);
  if (access === undefined || !offerable(access) || (!fullAsk(way) && tool.callers !== 'any')) {
    throw refuse('FORBIDDEN');
  }
  if (offList(way, toolset, tool.name)) throw refuse('FORBIDDEN');
  if (
    way.way === 'conversation' &&
    !fullAsk(way) &&
    (tool.editorOnly || (tool.effect === 'act' && !tool.card))
  ) {
    throw refuse('FORBIDDEN');
  }
  if (!fitsScope(access, way)) throw refuse('FORBIDDEN');
  return access;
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
): Promise<void> {
  let forbidden = false;
  for (const place of places) {
    const decision = await decisionFor(view, permission, place);
    if (decision === 404) throw refuse('NOT_FOUND');
    if (decision === 403) forbidden = true;
  }
  if (access.customerWide || (places.length === 0 && !access.filtered)) {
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
  way: GuardWay,
  toolset: ToolsetId,
  tool: CatalogTool,
  input: Record<string, unknown>,
): Promise<CheckedCall> {
  const access = accessFor(toolset, tool, way);
  const args = { ...input };
  const permission = await permissionOf(access, args);
  let customerId = conversationCustomer(way);
  if (
    access.scope.includes('rogo') ||
    access.scope.includes('rogo-x') ||
    access.scope.includes('own') ||
    (access.filtered && toolset === 'rogo-cr')
  ) {
    if (!(await holdsForScope(view, permission, way, access, new Map()))) throw refuse('FORBIDDEN');
    return { args, customerId, viewer: view };
  }
  if (
    access.scope.includes('cust') &&
    (IMPLIED_CUSTOMER.has(toolset) || 'customerId' in tool.inputShape)
  ) {
    customerId = await customerOfCall(view, permission, way, args['customerId']);
    if (access.filtered) await checkFilteredCustomer(view, permission, customerId);
    if (IMPLIED_CUSTOMER.has(toolset) || customerId === null) delete args['customerId'];
    else args['customerId'] = customerId;
  }
  const places = await targetPlaces(tool.name, access, args, customerId);
  await checkApprovalSubject(view, toolset, tool, args);
  await authorizePlaces(view, permission, places, customerId, access);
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
  readonly way: GuardWay;
  // The sender of the running turn (A3's `ConversationCallers.current`), or the editor's person;
  // null: nobody, and every call is refused.
  readonly callerOf: () => string | null;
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

function logRefusal(way: GuardWay, toolset: ToolsetId, tool: string, code: string): void {
  getLogger().info(
    {
      conversationId: way.way === 'conversation' ? way.conversationId : null,
      tool: `${toolset}.${tool}`,
      code,
      ...(way.way === 'conversation' && way.access !== undefined && { access: way.access }),
    },
    'conversation.tool_refused',
  );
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

function cardedBy(ask: AskAccessPolicy, reversibleAlone: boolean): boolean {
  return ask.cards && (!reversibleAlone || ask.cardEveryAct);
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

async function runActTool(
  toolset: Toolset,
  tool: CatalogTool,
  act: NonNullable<CatalogTool['act']>,
  caller: PersonViaModelActor,
  args: Record<string, unknown>,
  ctx: GuardContext,
  viewer: Viewer,
  session?: SessionToolContext,
): Promise<unknown> {
  const policy = await act.decide(caller, args, viewer);
  const reversibleAlone = act.reversible === true && policy.decision === 'alone';
  const ask = askAccessPolicy(caller.way === 'conversation' ? caller.access : undefined);
  if (
    caller.way === 'conversation' &&
    (cardedBy(ask, reversibleAlone) || (await act.personOnly?.(caller, args)))
  ) {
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
  if (caller.way === 'conversation' && reversibleAlone && session !== undefined)
    emitAloneAct(toolset, tool, output, session);
  return output;
}

function callOf(viewer: Viewer, signal: AbortSignal | undefined): ToolCall {
  return signal === undefined ? { viewer } : { viewer, signal };
}

async function runCheckedTool(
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
  if (tool.effect === 'act' && fullAsk(ctx.way) && caller.way === 'conversation') {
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
  const sub = ctx.callerOf();
  const ref = { toolset: toolset.id, tool: tool.name };
  let personId: string | undefined;
  try {
    if (sub === null) throw refuse('FORBIDDEN');
    const view = await viewerFor(sub);
    personId = view.personId;
    const way = await effectiveWay(view, ctx.way);
    const checked = await checkAgainst(view, way, toolset.id, tool, input);
    const caller = viaCaller(sub, way, checked.customerId);
    const result = await runCheckedTool(
      toolset,
      tool,
      caller,
      view,
      checked.args,
      { ...ctx, way },
      session,
    );
    getLogger().info(
      {
        conversationId: ctx.way.way === 'conversation' ? ctx.way.conversationId : null,
        tool: `${toolset.id}.${tool.name}`,
        ...(ctx.way.way === 'conversation' &&
          ctx.way.access !== undefined && { access: ctx.way.access }),
      },
      'conversation.tool_called',
    );
    return redactForModel(ref, result, ctx.book, ctx.roomPeople?.() ?? []);
  } catch (error) {
    if (error instanceof ToolRefusedError) {
      recordToolRefusal(error.code, personId);
      logRefusal(ctx.way, toolset.id, tool.name, error.code);
      throw error;
    }
    // A subject lookup that threw, a tool's own refusal: the toolset's mapping, then redacted.
    const refusal = toolset.errorOf(error);
    const shown = redactRefusalForModel(refusal, ctx.book);
    if (shown.message !== refusal.message) {
      getLogger().warn(
        { tool: `${toolset.id}.${tool.name}`, code: refusal.code, original: refusal.message },
        'conversation.tool_error_redacted',
      );
    }
    throw new ToolErrorForModel(shown.code, shown.message);
  }
}

// A tool's own refusal as the model reads it: the code first, so a model can tell them apart.
export class ToolErrorForModel extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(`${code}: ${message}`);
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
