import {
  type Actor,
  type PersonViaConversation,
  type PersonViaEditor,
  person,
  type RecordedActor,
  type ToolCaller,
} from './actor.js';

export type ToolAuthor =
  | { readonly kind: 'system'; readonly id: string }
  | { readonly kind: 'person'; readonly sub: string };

export function customerOfCaller(caller: ToolCaller): string | null {
  return caller.customerId ?? null;
}

export async function customerOfSubject(
  caller: ToolCaller,
  read: () => Promise<string | null>,
): Promise<string | null> {
  return caller.kind === 'system' ? caller.customerId : read();
}

export function recordedAs(actor: RecordedActor): Actor {
  return actor.kind === 'person_via_model' ? person(actor.sub) : actor;
}

export function authorOf(caller: ToolCaller): ToolAuthor {
  return caller.kind === 'system'
    ? { kind: 'system', id: caller.systemId }
    : { kind: 'person', sub: caller.sub };
}

export function systemNameOf(caller: ToolCaller): string | undefined {
  return caller.kind === 'system' && caller.name !== caller.systemId ? caller.name : undefined;
}

export function inConversation(caller: ToolCaller): caller is PersonViaConversation {
  return caller.kind === 'person_via_model' && caller.way === 'conversation';
}

export function inEditor(caller: ToolCaller): caller is PersonViaEditor {
  return caller.kind === 'person_via_model' && caller.way === 'editor';
}
