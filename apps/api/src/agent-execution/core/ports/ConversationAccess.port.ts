// Who may do what in a conversation (_plans/mvp-rework/12-authorize-by-permissions.md, A2, "The
// `ConversationAccess` port"): open one of a purpose, read it, write in it, join its room, step
// into a run, and which Rogo tools a model is offered and may call for a person. One port, so the
// switch from today's rules (`EveryoneGrants`: every person holds every permission) to the
// authorization grants is one line in `wiring.ts` — which `Grants` adapter is registered.
//
// Each purpose declares its rules (`ConversationPurpose.access`); the core implementation
// (`core/conversations/access.ts`) evaluates them over `Grants`. No feature keeps its own check.
// Systems never pass through here: a System's write is the purpose's `others` answer, its tools the
// HTTP MCPs' systems middleware.
//
// R7.2: out of scope and missing answer alike (`NOT_FOUND`); a permission refusal says only "You
// don't have permission to do that here." A `Grants` read that throws refuses (`UNAVAILABLE`, 503
// on a route) and is logged — fail closed.

import { getLogger } from '../../../logger.js';
import {
  decisionFor,
  type GrantView,
  getGrants,
  recordDecision,
} from '../../../organization/core/ports/Grants.port.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { getSubjectCustomers } from '../../../platform/core/ports/SubjectCustomers.port.js';
import { type AccessView, Viewer } from '../../../shared/core/domain/access-scope.js';
import type { PersonActor } from '../../../shared/core/domain/actor.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import type { Place } from '../../../shared/core/domain/permission.js';
import type { ConversationScope, ToolRef } from './ConversationPurposes.port.js';
import { ConversationRefusedError, type ConversationView } from './Conversations.port.js';

async function sessionGrants(read: () => Promise<GrantView>): Promise<GrantView> {
  try {
    return await read();
  } catch (error) {
    recordDecision(503);
    getLogger().error({ err: error }, 'conversation.grants_unreadable');
    throw new ConversationRefusedError(
      'UNAVAILABLE',
      'Permissions could not be read just now.',
      503,
    );
  }
}

export async function sessionViewer(sub: string): Promise<Viewer> {
  return Viewer.person(sub, await sessionGrants(() => getGrants().read(sub)));
}

type Holder = AccessView & { readonly personId?: string | undefined };

export async function sessionScope(
  grants: Holder,
  customerId: string,
): Promise<string | undefined> {
  if (await grants.can('rogo.admin', 'everything'))
    return grants.personId ? 'everything' : undefined;
  if (await grants.can('work.view', { customerId })) return 'customer';
  const places = new Set<string>();
  for (const grant of grants.placesWith('work.view')) {
    if (grant.kind !== 'project' && grant.kind !== 'product') continue;
    const place = await getOrgDirectory().placeOf(grant.kind, grant.id);
    if (place?.customerId === customerId) places.add(`${grant.kind}:${grant.id}`);
  }
  return sha256(JSON.stringify([...places].toSorted((a, b) => a.localeCompare(b))));
}

export async function sessionSubjectPlace(
  customerId: string,
  arg: string,
  id: string,
): Promise<Place | null> {
  const place = await getSubjectCustomers().placeOf(arg, id);
  return place?.customerId === customerId ? place : null;
}

export async function visibleSessionFile(
  grants: AccessView,
  customerId: string,
  id: string,
): Promise<boolean> {
  const place = await sessionSubjectPlace(customerId, 'attachmentId', id);
  return (await decisionFor(grants, 'work.view', place)) === 200;
}

export type AccessCode =
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'NOT_OPENER'
  | 'CLOSED'
  | 'PERSON_ONLY'
  | 'VALIDATION_FAILED'
  | 'UNAVAILABLE';

export type AccessDecision = { ok: true } | { ok: false; code: AccessCode; says: string };

// A conversation by its id (a row of any purpose, else a ticket's), or the view a caller already
// resolved — the base has it in hand, and a `plain` key has no row to find it by.
export type ConversationRef = string | ConversationView;

// The editor client a person's own editor names (14), for `editorTools`.
export type EditorClientName = 'claude_code' | 'codex';

export interface IConversationAccess {
  // A conversation of this purpose may be opened on this scope (its customer, its subject type).
  canOpen(person: PersonActor, purpose: string, scope: ConversationScope): Promise<AccessDecision>;
  canRead(person: PersonActor, conversation: ConversationRef): Promise<AccessDecision>;
  // Order: NOT_FOUND → CLOSED → the purpose's write rule (NOT_OPENER / FORBIDDEN).
  canWrite(person: PersonActor, conversation: ConversationRef): Promise<AccessDecision>;
  // The purpose's join rule, by the room's key. Whether the conversation is open stays the feature's
  // own join test (its `joinAllowed`), asked first by the join rule registered for its key.
  canJoinRoom(person: PersonActor, sessionKey: string): Promise<AccessDecision>;
  // The socket's `permission` answer and `interrupt` (they reach the host straight): the purpose's
  // write rule, by the room's key, open or not.
  canSteer(person: PersonActor, sessionKey: string): Promise<AccessDecision>;
  // 04: a person steps into a run (`cr.process` on its customer).
  canStepIn(person: PersonActor, sessionKey: string): Promise<AccessDecision>;
  // The tools a model is offered for this person at a session’s open, of the candidates (the
  // conversation's candidates): 12's tool guard, `offeredTools`.
  offeredTools(
    person: PersonActor,
    conversation: ConversationRef,
    candidates: readonly ToolRef[],
  ): Promise<ToolRef[]>;
  // One call (and, at B5, one click): the guard's `checkToolCall`. Null: the editor (14).
  canCallTool(
    person: PersonActor,
    conversation: ConversationRef | null,
    tool: ToolRef,
    args: unknown,
  ): Promise<AccessDecision>;
  // 14's offered set: reads and acts, the person's grants.
  editorTools(
    person: PersonActor,
    candidates: readonly ToolRef[],
    client?: EditorClientName,
  ): Promise<ToolRef[]>;
}

let _impl: IConversationAccess | undefined;

export function registerConversationAccess(impl: IConversationAccess): void {
  _impl = impl;
}

export function getConversationAccess(): IConversationAccess {
  if (!_impl) {
    throw new Error('ConversationAccess not wired. Call wireApiPorts() first.');
  }
  return _impl;
}

// The registered one, or none (an infrastructure spec that wires no conversations): the socket's
// join and steer ask it per call.
export function findConversationAccess(): IConversationAccess | undefined {
  return _impl;
}

export function resetConversationAccess(): void {
  _impl = undefined;
}
