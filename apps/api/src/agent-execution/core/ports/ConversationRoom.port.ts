// The room a conversation's viewers are in (_plans/mvp-rework/02-base-conversation.md, "Ports,
// adapters, wiring"): what the base needs of the realtime relay without reaching into
// infrastructure. The relay (`AgentSessionBridge`) is registered as it from the composition root
// (A3); until then the base finds none and leaves the room as the relay leaves it.

export interface ConversationRoom {
  // Relays a key's session to its room (a ticket's re-open attaches as its start route does).
  attach(key: string, correlationId: string): void;
  // Ends the key's room: the conversation is closed.
  endRoom(key: string): void;
}

let _impl: ConversationRoom | undefined;

export function registerConversationRoom(impl: ConversationRoom): void {
  _impl = impl;
}

export function findConversationRoom(): ConversationRoom | undefined {
  return _impl;
}

export function resetConversationRoom(): void {
  _impl = undefined;
}
