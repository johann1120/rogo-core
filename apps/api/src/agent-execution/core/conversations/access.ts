// `ConversationAccess`, the core implementation (_plans/mvp-rework/12-authorize-by-permissions.md,
// A2): every purpose's rules evaluated in one place, over three ports — `Grants` (what a person
// holds, read fresh on every call), the purpose registry (each purpose's `access`) and the base's
// `Conversations` (the conversation, its opener, state and customer). The tool parts delegate to
// 12's tool guard (`tool-guard.ts`: `offeredTools`, `checkToolCall`).
//
// Under `EveryoneGrants` every permission rule is true, so each purpose's answer is today's: intake,
// the CR step, the retro follow-up and a run's chats admit any person; target chat its opener to
// write and to its room, any person to read; a stepped-in run and its copy refuse a System's write.

import { getLogger } from '../../../logger.js';
import { EveryoneGrants } from '../../../organization/core/grants/EveryoneGrants.js';
import {
  type AccessTarget,
  decisionFor,
  findGrants,
  type Grants,
  getGrants,
  recordDecision,
} from '../../../organization/core/ports/Grants.port.js';
import {
  getToolset,
  TOOLSET_IDS,
  type ToolsetId,
} from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import type { PersonActor } from '../../../shared/core/domain/actor.js';
import type { Permission } from '../../../shared/core/domain/permission.js';
import { askAccessPolicy } from '../assist/access-policy.js';
import { featureSessionKey } from '../domain/session-key.js';
import {
  type AccessDecision,
  type ConversationRef,
  type EditorClientName,
  findConversationAccess,
  type IConversationAccess,
  sessionScope,
} from '../ports/ConversationAccess.port.js';
import {
  type AccessRule,
  type ConversationPurpose,
  type ConversationScope,
  PLAIN_PURPOSE_ID,
  type PurposeAccess,
  purposeById,
  purposeOfKey,
  type ToolRef,
} from '../ports/ConversationPurposes.port.js';
import {
  type Conversations,
  type ConversationView,
  getConversations,
} from '../ports/Conversations.port.js';
import type { SessionJoinDecision, SessionJoinRule } from '../ports/SessionJoinRule.port.js';
import { conversationPlace } from './subject-customers.js';
import {
  checkToolCall,
  type GuardWay,
  offeredTools,
  type ToolCandidate,
  ToolRefusedError,
} from './tool-guard.js';

export const ACCESS_SAYS = {
  FORBIDDEN: 'You don’t have permission to do that here.',
  NOT_FOUND: 'Not found.',
  CLOSED: 'The conversation is closed.',
  UNAVAILABLE: 'Permissions could not be read just now. Try again in a moment.',
} as const;

const OK: AccessDecision = { ok: true };

const refused = (
  code: Exclude<AccessDecision, { ok: true }>['code'],
  says: string,
): AccessDecision => ({ ok: false, code, says });

// The person a `by` names: a person's sub — never a System's (`system:`), a step's or a service's
// (03's askers), nor a person through a model (`via:`), which reach a conversation only as tools.
export function personOfBy(by: string): PersonActor | null {
  if (/^(system|step|service|via):/.test(by)) return null;
  return { kind: 'person', sub: by };
}

// What a decision says on a route or a refusal: its HTTP status.
export function accessStatus(decision: AccessDecision): number {
  if (decision.ok) return 200;
  switch (decision.code) {
    case 'NOT_FOUND': {
      return 404;
    }
    case 'CLOSED': {
      return 409;
    }
    case 'UNAVAILABLE': {
      return 503;
    }
    case 'VALIDATION_FAILED': {
      return 422;
    }
    default: {
      return 403;
    }
  }
}

export interface ConversationAccessDeps {
  // The base: a conversation by its id.
  conversations: () => Conversations;
  // What a person holds; the registered `Grants` by default.
  grants?: () => Grants;
}

class GrantsUnreadable extends Error {}

function scopeAllows(key: string | undefined, recorded: unknown, permission: Permission) {
  if ((key ?? 'everything') === (recorded ?? 'everything')) return true;
  if (permission !== 'work.view' && permission !== 'cr.view') return false;
  if (!key || key === 'everything') return true;
  return key === 'customer' && typeof recorded === 'string' && recorded !== 'everything';
}

function hiddenFrom(person: PersonActor, conv: ConversationView | null): boolean {
  if (conv?.askAccess === undefined) return false;
  return askAccessPolicy(conv.askAccess).ownerOnly && conv.openedBy !== person.sub;
}

export class ConversationAccessService implements IConversationAccess {
  constructor(private readonly deps: ConversationAccessDeps) {}

  async canOpen(
    person: PersonActor,
    purposeId: string,
    scope: ConversationScope,
  ): Promise<AccessDecision> {
    const purpose = purposeById(purposeId);
    if (purpose === undefined) return refused('NOT_FOUND', ACCESS_SAYS.NOT_FOUND);
    return this.evaluate(person, purpose.access, purpose.access.open, scope, null);
  }

  async canRead(person: PersonActor, ref: ConversationRef): Promise<AccessDecision> {
    const found = await this.resolve(ref);
    if (found === null) return refused('NOT_FOUND', ACCESS_SAYS.NOT_FOUND);
    const { purpose, conv } = found;
    return this.evaluate(person, purpose.access, purpose.access.read, conv, conv);
  }

  async canWrite(person: PersonActor, ref: ConversationRef): Promise<AccessDecision> {
    const found = await this.resolve(ref);
    if (found === null) return refused('NOT_FOUND', ACCESS_SAYS.NOT_FOUND);
    const { purpose, conv } = found;
    if (conv.state === 'closed') {
      const visible = await this.evaluate(person, purpose.access, purpose.access.read, conv, conv);
      return visible.ok ? refused('CLOSED', ACCESS_SAYS.CLOSED) : visible;
    }
    return this.evaluate(person, purpose.access, purpose.access.write, conv, conv);
  }

  async canJoinRoom(person: PersonActor, sessionKey: string): Promise<AccessDecision> {
    const found = await this.resolveKey(sessionKey);
    if (found === null) return refused('NOT_FOUND', ACCESS_SAYS.NOT_FOUND);
    const { purpose, conv } = found;
    return this.evaluate(person, purpose.access, purpose.access.join, conv, conv);
  }

  async canSteer(person: PersonActor, sessionKey: string): Promise<AccessDecision> {
    const found = await this.resolveKey(sessionKey);
    if (found === null) return refused('NOT_FOUND', ACCESS_SAYS.NOT_FOUND);
    const { purpose, conv } = found;
    return this.evaluate(person, purpose.access, purpose.access.write, conv, conv);
  }

  async canStepIn(person: PersonActor, sessionKey: string): Promise<AccessDecision> {
    const found = await this.resolveKey(sessionKey);
    if (found === null) return refused('NOT_FOUND', ACCESS_SAYS.NOT_FOUND);
    const { purpose, conv } = found;
    return this.evaluate(person, purpose.access, 'cr.process', conv, conv);
  }

  async offeredTools(
    person: PersonActor,
    ref: ConversationRef,
    candidates: readonly ToolRef[],
  ): Promise<ToolRef[]> {
    const found = await this.resolve(ref);
    if (found === null || hiddenFrom(person, found.conv)) return [];
    const way = await this.wayOf(found.purpose, found.conv, null);
    return offeredTools(person.sub, way, candidatesOf(candidates));
  }

  async canCallTool(
    person: PersonActor,
    ref: ConversationRef | null,
    tool: ToolRef,
    args: unknown,
  ): Promise<AccessDecision> {
    let way: GuardWay = { way: 'editor', client: 'claude_code' };
    if (ref !== null) {
      const found = await this.resolve(ref);
      if (found === null || hiddenFrom(person, found.conv))
        return refused('NOT_FOUND', ACCESS_SAYS.NOT_FOUND);
      way = await this.wayOf(found.purpose, found.conv, null);
    }
    const [candidate] = candidatesOf([tool]);
    if (candidate === undefined) return refused('NOT_FOUND', ACCESS_SAYS.NOT_FOUND);
    const input =
      args !== null && typeof args === 'object' ? { ...(args as Record<string, unknown>) } : {};
    try {
      await checkToolCall(person.sub, way, candidate.toolset, candidate.tool, input);
      return OK;
    } catch (error) {
      if (error instanceof ToolRefusedError) return refused(error.code, error.message);
      throw error;
    }
  }

  editorTools(
    person: PersonActor,
    candidates: readonly ToolRef[],
    client: EditorClientName = 'claude_code',
  ): Promise<ToolRef[]> {
    return offeredTools(person.sub, { way: 'editor', client }, candidatesOf(candidates));
  }

  // ── the parts ──

  // The conversation a ref names, with its purpose.
  private async resolve(
    ref: ConversationRef,
  ): Promise<{ purpose: ConversationPurpose; conv: ConversationView } | null> {
    const conv = typeof ref === 'string' ? await this.deps.conversations().find(ref) : ref;
    if (conv === null) return null;
    return { purpose: purposeById(conv.purpose) ?? unregistered(conv.purpose), conv };
  }

  // The conversation a room's key names: its purpose's own view, or (a key no purpose claims)
  // `plain`'s view of it — open, no subject, no opener.
  private async resolveKey(
    key: string,
  ): Promise<{ purpose: ConversationPurpose; conv: ConversationView } | null> {
    const found = purposeOfKey(key);
    if (found === undefined) return null;
    const { purpose, id, claimed } = found;
    if (!claimed) {
      return {
        purpose,
        conv: {
          id: key,
          purpose: purpose.id,
          type: null,
          ref: null,
          customerId: null,
          openedBy: null,
          state: 'open',
          sessionKey: key,
          live: false,
        },
      };
    }
    const conv = await purpose.find(id);
    return conv === null ? null : { purpose, conv };
  }

  // The customer a rule is held on: the conversation's, else the one its purpose names for it.
  private async customerOf(
    access: PurposeAccess,
    scope: ConversationScope,
    conv: ConversationView | null,
  ): Promise<string | null> {
    if (scope.customerId !== null) return scope.customerId;
    return conv === null ? null : scopeCustomerOf(access, conv);
  }

  private async wayOf(
    purpose: ConversationPurpose,
    conv: ConversationView,
    model: string | null,
  ): Promise<GuardWay> {
    return {
      way: 'conversation',
      conversationId: conv.id,
      customerId: await this.customerOf(purpose.access, conv, conv),
      model,
      ...(conv.askAccess !== undefined &&
        askAccessPolicy(conv.askAccess).ownerOnly && { access: conv.askAccess }),
    };
  }

  private openerRefusal(
    status: 200 | 403,
    person: PersonActor,
    wanted: Permission,
    access: PurposeAccess,
  ) {
    if (status === 200) recordDecision(403, person.personId, wanted);
    return access.notOpener === undefined
      ? refused('FORBIDDEN', ACCESS_SAYS.FORBIDDEN)
      : refused('NOT_OPENER', access.notOpener.message);
  }

  private async evaluate(
    person: PersonActor,
    access: PurposeAccess,
    rule: AccessRule,
    scope: ConversationScope,
    conv: ConversationView | null,
  ): Promise<AccessDecision> {
    if (hiddenFrom(person, conv)) return refused('NOT_FOUND', ACCESS_SAYS.NOT_FOUND);
    if (rule === 'any') return OK;
    const notOpener = typeof rule === 'object' && conv?.openedBy !== person.sub;
    const required = typeof rule === 'object' ? rule.holding : rule;
    const permission = notOpener ? 'work.view' : required;
    if (permission === undefined) return OK;
    const wanted: Permission = typeof permission === 'function' ? permission(scope) : permission;
    try {
      const status = await this.statusFor(person.sub, wanted, access, scope, conv);
      if (status === 404) return refused('NOT_FOUND', ACCESS_SAYS.NOT_FOUND);
      if (notOpener) return this.openerRefusal(status, person, wanted, access);
      return status === 200 ? OK : refused('FORBIDDEN', ACCESS_SAYS.FORBIDDEN);
    } catch (error) {
      if (error instanceof GrantsUnreadable) return refused('UNAVAILABLE', ACCESS_SAYS.UNAVAILABLE);
      throw error;
    }
  }

  // Fail closed: a store that throws refuses, and is logged.
  private async statusFor(
    sub: string,
    permission: Permission,
    access: PurposeAccess,
    scope: ConversationScope,
    conv: ConversationView | null,
  ): Promise<200 | 403 | 404> {
    try {
      const view = await (this.deps.grants ?? getGrants)().read(sub);
      let target: AccessTarget = 'everything';
      const place = conv === null ? null : ((await access.placeOf?.(conv)) ?? null);
      if (place !== null) target = place;
      else if (scope.customerId !== null || access.subjectPlace) {
        target = await conversationPlace(access, scope);
        if (target && access.subjectPlace && conv !== null) {
          const key = await sessionScope(view, target.customerId);
          const recorded = (scope.ref as { sessionScope?: unknown } | null)?.sessionScope;
          if (!scopeAllows(key, recorded, permission))
            return recordDecision(404, view.personId, permission);
        }
      } else if (access.placeOf) target = null;
      return recordDecision(await decisionFor(view, permission, target), view.personId, permission);
    } catch (error) {
      getLogger().error(
        {
          permission,
          err: error,
        },
        'conversation.grants_unreadable',
      );
      recordDecision(503, undefined, permission);
      throw new GrantsUnreadable();
    }
  }
}

// A row whose purpose this process has not registered (a harness that wires only some): `plain`'s
// rules, as the base already treats a key no purpose claims. Every purpose is registered in
// `wireApiPorts`.
function unregistered(id: string): ConversationPurpose {
  return (
    purposeById(PLAIN_PURPOSE_ID) ?? {
      id,
      keyPrefix: null,
      find: () => Promise.resolve(null),
      access: { open: 'any', read: 'any', write: 'any', join: 'any', others: null },
      turnText: (_conv, input) => Promise.resolve(input.text),
    }
  );
}

function isToolsetId(value: string): value is ToolsetId {
  return (TOOLSET_IDS as readonly string[]).includes(value);
}

// The catalog's tools the refs name; a ref to no registered tool is left out.
function candidatesOf(refs: readonly ToolRef[]): ToolCandidate[] {
  return refs.flatMap((ref) => {
    if (!isToolsetId(ref.toolset)) return [];
    const tool = getToolset(ref.toolset).tools.find((t) => t.name === ref.tool);
    return tool === undefined ? [] : [{ toolset: ref.toolset, tool }];
  });
}

// A process that registers no `Grants` (a spec): every person holds every permission, as today.
const PARITY = new EveryoneGrants();

// The registered `ConversationAccess`; with none registered (a spec that builds the base or a
// purpose's service by hand), one over the given base and the registered `Grants` — or today's
// parity where none is. Production registers both (`wireApiPorts`).
export function accessOr(conversations: () => Conversations): () => IConversationAccess {
  let own: IConversationAccess | undefined;
  return () => {
    const registered = findConversationAccess();
    if (registered !== undefined) return registered;
    own ??= new ConversationAccessService({
      conversations,
      grants: () => findGrants() ?? PARITY,
    });
    return own;
  };
}

// A feature's room join rule (`registerSessionJoinRule`), on 12's rules (A2): the feature's own test
// that the conversation is open — refused with its own words, as today — then the purpose's join
// rule through `ConversationAccess.canJoinRoom`.
export function purposeJoinRule(
  keyPrefix: string,
  isOpen: (id: string) => Promise<boolean>,
  closedReason: string,
): SessionJoinRule {
  const access = accessOr(getConversations);
  return async ({ id, principal, moment }) => {
    if (moment === 'join' && !(await isOpen(id))) return { ok: false, reason: closedReason };
    const decision = await access().canJoinRoom(
      { kind: 'person', sub: principal.sub },
      featureSessionKey(keyPrefix, id),
    );
    return joinDecisionOf(decision);
  };
}

export function joinDecisionOf(decision: AccessDecision): SessionJoinDecision {
  if (decision.ok) return { ok: true };
  return decision.code === 'UNAVAILABLE'
    ? { ok: false, reason: decision.says, unavailable: true }
    : { ok: false, reason: decision.says };
}

// A conversation's customer as its rules and its tools are held to: the view's, else the one its
// purpose names (a ticket's step: its CR's); null when neither says (Rogo-wide).
export async function scopeCustomerOf(
  access: PurposeAccess,
  conv: ConversationView,
): Promise<string | null> {
  if (conv.customerId !== null) return conv.customerId;
  if (access.placeOf === undefined) return null;
  try {
    const place = await access.placeOf(conv);
    return place?.customerId ?? null;
  } catch (error) {
    getLogger().warn(
      { conversationId: conv.id, err: error },
      'conversation.access.customer_unresolved',
    );
    return null;
  }
}
