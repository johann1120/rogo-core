// Who is calling (_plans/initiatives-and-epics/detailed-design-stage4.md, decision 16): a person,
// by the verified token's subject, or a system. `middleware/actor.ts` reads it once per request
// into `req.actor`; every "who" a row records comes from it.
//
// The value type lives in the domain, not in `core/identity/`, because the ports carry it
// (`startLinked(id, { by })`, the gateway's `start`): identity's resolver is its own line, the
// word for who did something is everyone's.

import {
  type EditorClient,
  parseViaActorId,
  type ViaActorRef,
  viaActorId,
  viaActorWords,
} from '@rogo/api-schemas';
import type { AskAccess } from './ask-access.js';

export interface ActorSite {
  id: string;
  customerId: string;
}

export interface PersonActor {
  kind: 'person';
  sub: string;
  personId?: string;
  site?: ActorSite;
}

export interface SystemActor {
  kind: 'system';
  systemId: string;
  name: string;
  // The one customer it files for; null for Rogo's own.
  customerId: string | null;
  // An operations System's proposals customer: where its work item proposals go
  // (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.2). Absent or null on every other.
  proposesForCustomerId?: string | null;
}

export type Actor = PersonActor | SystemActor;

// A person acting through a model (_plans/mvp-rework/11-rogo-toolsets.md): one kind in two forms.
// Never what a request carries (`Actor` stays two-way: `req.actor` is a person or a System); it is
// what a Rogo tool is called by from a conversation or an editor, and what a recorded id names.
//
// Via a conversation: the person whose message the model was answering, the conversation, the
// session's model and the conversation's customer (null for a conversation of no customer, and
// for an id read back: `actorFromId` knows only the conversation and the person).
export interface PersonViaConversation {
  // Resolved by the Ask boundary only; other conversations leave it absent.
  access?: AskAccess;
  kind: 'person_via_model';
  way: 'conversation';
  sub: string;
  conversationId: string;
  model: string | null;
  customerId: string | null;
}

// Via the person's own editor (14's `POST /api/agent-tools/mcp`): the client is the
// bridge's `--client` argument.
export interface PersonViaEditor {
  kind: 'person_via_model';
  way: 'editor';
  sub: string;
  client: EditorClient;
  // The customer the tool guard pinned this one call to (12-authorize-by-permissions, B4): the
  // `rogo` toolset's reads take their customer from the caller, and an editor implies none, so the
  // guard passes the one the call named. Absent or null: none (an id read back names none either).
  customerId?: string | null;
}

export interface PersonViaRun {
  kind: 'person_via_model';
  way: 'run';
  sub: string;
  runId: string;
  customerId?: string | null;
}

export type PersonViaModelActor = PersonViaConversation | PersonViaEditor | PersonViaRun;

// Who a recorded id names: a person, a System, or a person through a model. `actorFromId`'s
// return, and the `by` of a service a toolset tool reaches, so a site shaped
// `kind === 'system' ? … : actor.sub` cannot treat a via caller as a person unnoticed.
export type RecordedActor = Actor | PersonViaModelActor;

// Who calls a Rogo tool: a System over HTTP, or a person through a model.
export type ToolCaller = SystemActor | PersonViaModelActor;

export function person(sub: string): PersonActor {
  return { kind: 'person', sub };
}

// Rogo's own system that starts a draft whose turn has come (stage 4, chunk 8).
export const DISPATCHER: SystemActor = {
  kind: 'system',
  systemId: 'dispatcher',
  name: 'Dispatcher',
  customerId: null,
};

const HEADLESS_RUN = 'run:';

export function headlessRunActor(runId: string, customerId: string | null): SystemActor {
  return {
    kind: 'system',
    systemId: `${HEADLESS_RUN}${runId}`,
    name: 'A Rogo step',
    customerId,
  };
}

export function headlessRunIdOf(actor: SystemActor): string | null {
  return actor.systemId.startsWith(HEADLESS_RUN) ? actor.systemId.slice(HEADLESS_RUN.length) : null;
}

// What a row records for who did something: a person's `sub`, `system:<id>`, or for a person
// through a model `via:<conversationId>:<sub>` / `via:editor:<client>:<sub>` (`@rogo/api-schemas`'
// `viaActorId`, the one encoding).
export function actorId(actor: RecordedActor): string {
  if (actor.kind === 'person') return actor.sub;
  if (actor.kind === 'system') return `system:${actor.systemId}`;
  return viaActorId(viaRefOf(actor));
}

function viaRefOf(actor: PersonViaModelActor): ViaActorRef {
  if (actor.way === 'conversation') {
    return { way: 'conversation', conversationId: actor.conversationId, sub: actor.sub };
  }
  return actor.way === 'run'
    ? { way: 'run', runId: actor.runId, sub: actor.sub }
    : { way: 'editor', client: actor.client, sub: actor.sub };
}

// The actor an id recorded by `actorId` names, for a caller that was handed the id: a system's
// name is its id there; a via conversation's model and customer are not in the id (null).
export function actorFromId(id: string): RecordedActor {
  const via = parseViaActorId(id);
  if (via !== null) {
    if (via.way === 'run') {
      return { kind: 'person_via_model', way: 'run', sub: via.sub, runId: via.runId };
    }
    return via.way === 'conversation'
      ? {
          kind: 'person_via_model',
          way: 'conversation',
          sub: via.sub,
          conversationId: via.conversationId,
          model: null,
          customerId: null,
        }
      : { kind: 'person_via_model', way: 'editor', sub: via.sub, client: via.client };
  }
  if (!id.startsWith('system:')) return person(id);
  const systemId = id.slice('system:'.length);
  if (systemId === DISPATCHER.systemId) return DISPATCHER;
  return systemId.startsWith(HEADLESS_RUN)
    ? headlessRunActor(systemId.slice(HEADLESS_RUN.length), null)
    : { kind: 'system', systemId, name: systemId, customerId: null };
}

// How a line or a page names who did it: a person's sub, a System's name, "<person> via chat".
export function actorName(actor: RecordedActor): string {
  if (actor.kind === 'person') return actor.sub;
  if (actor.kind === 'system') return actor.name;
  return viaActorWords(viaRefOf(actor));
}
