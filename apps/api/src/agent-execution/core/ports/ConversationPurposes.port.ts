// What a conversation is for (_plans/mvp-rework/02-base-conversation.md, "The base's interface"):
// a purpose plugs into the base conversation and adds only its own — when it opens and what ends
// it, its records, its per-turn context, its tools, its access rule. The base owns the rest
// (`Conversations.port.ts`). Purposes are registered from the composition root; agent-execution
// never imports one.
//
// A purpose is found by its id (a row's `purpose` column) or by a session key's prefix
// (`featureOfSessionKey`): the purpose with that `keyPrefix` (or that among its
// `legacyKeyPrefixes`); a key with no prefix (a CR ticket's)
// → the purpose whose `keyPrefix` is null (`cr_step`); a prefix no purpose claims → `plain`.

import type { ZodType } from 'zod';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { Permission, Place } from '../../../shared/core/domain/permission.js';
import { featureOfSessionKey, featureSessionKey } from '../domain/session-key.js';
import type {
  ConversationView,
  DeliverInput,
  HeldMessage,
  QuestionBatch,
} from './Conversations.port.js';
import type { WorkspaceNeed } from './ConversationWorkspaces.port.js';
import type { SessionParkReason } from './SessionHost.port.js';
import type { OwnerAnswerItem } from './session-tools.js';

export interface Refusal {
  code: string;
  message: string;
}

// A tool of a toolset a purpose may offer (11 fills these).
export interface ToolRef {
  toolset: string;
  tool: string;
}

// What a conversation is about, as an access rule reads it: its subject's type and its customer
// (null: none — an operator's retro, a ticket's step until its CR is resolved).
export interface ConversationScope {
  readonly ref?: unknown;
  readonly type: string | null;
  readonly customerId: string | null;
}

// A permission, or one read off the scope (target chat's merge conflict needs `cr.process`).
export type PermissionRule = Permission | ((scope: ConversationScope) => Permission);

// One rule of a purpose (_plans/mvp-rework/12-authorize-by-permissions.md, "Purpose rules"):
// - `'any'`: any person;
// - a permission: held on the conversation's customer (Rogo-wide when it has none);
// - `{ opener: true, holding? }`: the conversation's opener, holding the permission when one is
//   named. Evaluated by `ConversationAccess` (`core/conversations/access.ts`), the one place.
export type AccessRule =
  | 'any'
  | PermissionRule
  | { readonly opener: true; readonly holding?: PermissionRule };

export interface PurposeAccess {
  subjectPlace?(scope: ConversationScope): Promise<Place | null>;
  readonly open: AccessRule;
  readonly read: AccessRule;
  readonly write: AccessRule;
  // Who may join the room; whether the conversation is open is the feature's own join test.
  readonly join: AccessRule;
  // A writer who is not a person (a System, a step, a service — 03's askers): null lets them
  // write (the purpose's own routes and acts check them), a refusal is what they are told.
  readonly others: Refusal | null;
  // What an `opener` rule answers anyone else (target chat: NOT_OPENER); FORBIDDEN by default.
  readonly notOpener?: Refusal;
  // Where a conversation is, when its view's customer does not say it (a ticket's step: its CR's;
  // an intake: its work item's).
  placeOf?(conv: ConversationView): Promise<Place | null>;
}

export interface ConversationPurpose<Context = unknown, Accepted = unknown> {
  id: string;
  // The session key's prefix; null = a ticket key (the key is the ticket id).
  keyPrefix: string | null;
  // Prefixes its older conversations' keys still carry (Ask's `cr-assist:`, from before the CR
  // assistant became an Ask): resolved to this purpose as its own prefix is, so an older key keeps
  // its session, its resume anchor and its transcript. A new conversation always gets `keyPrefix`.
  legacyKeyPrefixes?: readonly string[];
  // The conversation by its id; a row purpose reads `ConversationStore`.
  find(id: string): Promise<ConversationView | null>;
  // Its rules, evaluated by `ConversationAccess` (12, A2): who opens, reads, writes, joins.
  access: PurposeAccess;
  // The REST `context` (target chat: the form's state and descriptor).
  contextSchema?: ZodType<Context>;
  contextLabels?(context: Context): string[];
  replyLength?(context: Context): 'short' | 'detailed' | undefined;
  // 'next' = queued behind the turn in progress (target chat).
  defaultPriority?: 'now' | 'next';
  // Its own checks and records, before any echo; throws `ConversationRefusedError` to refuse.
  // 'stored' = record only: echoed and kept, nothing sent, no session opened.
  accept?(conv: ConversationView, input: DeliverInput<Context>): Promise<Accepted | 'stored'>;
  // After the echo of a write `accept` answered 'stored': the purpose's own follow-on, once the
  // message is in the transcript — a headless intake launches its run here, so nothing starts on
  // a message whose echo failed (conversations.md, Constraint 2). A failure is logged by the base,
  // never the writer's: the message is kept. Not called for a duplicate.
  afterStored?(conv: ConversationView, input: DeliverInput<Context>): Promise<void>;
  // The same after the echo of answers (or a skip) `acceptAnswer` answered 'stored'.
  afterStoredAnswer?(
    conv: ConversationView,
    batch: QuestionBatch,
    answers: OwnerAnswerItem[],
    by: string,
    skipReason?: string,
  ): Promise<void>;
  // `skipReason` is set for a skip (03): `answers` are then the base's `Skipped: …` words.
  acceptAnswer?(
    conv: ConversationView,
    batch: QuestionBatch,
    answers: OwnerAnswerItem[],
    by: string,
    skipReason?: string,
  ): Promise<'deliver' | 'stored'>;
  // What the model is sent for a message; a held message is flushed through it without `accepted`.
  turnText(
    conv: ConversationView,
    input: DeliverInput<Context> | HeldMessage,
    accepted?: Accepted,
  ): Promise<string>;
  // The held messages as one turn (03's intake framing); absent = each row's `turnText`.
  heldText?(conv: ConversationView, held: readonly HeldMessage[]): Promise<string>;
  // The first prompt when answers re-open a parked session; absent = the questions and answers.
  answerText?(
    conv: ConversationView,
    batch: QuestionBatch,
    answers: OwnerAnswerItem[],
    skipReason?: string,
  ): string;
  // Opens the session again with this first message; absent = never re-opens (`plain`).
  reopen?(conv: ConversationView, firstMessage: string, by?: string): Promise<void>;
  toolsets?(conv: ConversationView): readonly ToolRef[];
  // The code it reads (_plans/chats-read-code.md, 1.1; conversations.md Constraint 9): the
  // repositories and branches the base checks out read-only and mounts at each open, `[]` for none.
  // Read once per open, from the view — a purpose that needs its form state asks its own service.
  // Absent: the conversation reads no code, and the base never checks out or releases for it.
  workspace?(conv: ConversationView, viewer: Viewer): Promise<readonly WorkspaceNeed[]>;
  // Its `purpose.event` names (A5).
  events?: Record<string, ZodType>;
  onParked?(key: string, why: SessionParkReason): Promise<void>;
  // Its own clean-up once the base closed it (target chat: folder, links).
  onClosed?(conv: ConversationView): Promise<void>;
}

// The purpose a key with an unclaimed prefix falls to. Its own `keyPrefix` is never matched.
export const PLAIN_PURPOSE_ID = 'plain';
export const ANY_KEY_PREFIX = '*';

// The registry erases the type parameters: the base parses with a purpose's own context schema,
// so what reaches its hooks is what that schema parsed (as `AnyChatTarget` does).
type AnyConversationPurpose = ConversationPurpose;

const _purposes = new Map<string, AnyConversationPurpose>();

export function registerConversationPurpose(purpose: AnyConversationPurpose): void {
  const held = _purposes.get(purpose.id);
  if (held !== undefined && held !== purpose) {
    throw new Error(`conversation purpose ${purpose.id} is already registered`);
  }
  for (const other of _purposes.values()) {
    if (purpose.id === PLAIN_PURPOSE_ID || other.id === PLAIN_PURPOSE_ID) continue;
    if (other === purpose) continue;
    const shared = prefixesOf(purpose).find((prefix) => prefixesOf(other).includes(prefix));
    if (shared !== undefined) {
      throw new Error(
        `conversation purposes ${other.id} and ${purpose.id} claim one key prefix (${String(shared)})`,
      );
    }
  }
  _purposes.set(purpose.id, purpose);
}

// Every prefix a purpose claims: its own, then its legacy ones.
function prefixesOf(purpose: AnyConversationPurpose): (string | null)[] {
  return [purpose.keyPrefix, ...(purpose.legacyKeyPrefixes ?? [])];
}

export function purposeById(id: string): AnyConversationPurpose | undefined {
  return _purposes.get(id);
}

// Every registered purpose (the workspace's release paths and its sweep ask which define
// `workspace`).
export function listConversationPurposes(): readonly AnyConversationPurpose[] {
  return [..._purposes.values()];
}

// The purpose a session key belongs to, with the conversation id the key names and whether the
// purpose claims the key's prefix (false: the key fell through to `plain`).
export interface KeyPurpose {
  purpose: AnyConversationPurpose;
  id: string;
  claimed: boolean;
}

export function purposeOfKey(key: string): KeyPurpose | undefined {
  const prefix = featureOfSessionKey(key);
  const id = prefix === null ? key : key.slice(prefix.length + 1);
  for (const purpose of _purposes.values()) {
    if (purpose.id !== PLAIN_PURPOSE_ID && prefixesOf(purpose).includes(prefix)) {
      return { purpose, id, claimed: true };
    }
  }
  const plain = _purposes.get(PLAIN_PURPOSE_ID);
  return plain === undefined ? undefined : { purpose: plain, id, claimed: false };
}

// The key of a conversation of this purpose: `<keyPrefix>:<id>`, or the id for a ticket key.
export function sessionKeyOf(purpose: { keyPrefix: string | null }, id: string): string {
  return purpose.keyPrefix === null ? id : featureSessionKey(purpose.keyPrefix, id);
}

export function resetConversationPurposes(): void {
  _purposes.clear();
}
