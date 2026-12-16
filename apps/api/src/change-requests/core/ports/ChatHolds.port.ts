// What keeps a stopped run's chat writable (_plans/mvp-rework/04-join-any-session.md, "The shared
// core"): the composer is on while any registered hold is open on the run's conversation, and the
// chat's end rule is its hold's. 04 registers `step_in` (a stopped steer); 05 registers `ask` (a
// pending question ticket). Registered by name from the composition root; core reads them here.

export interface ChatHoldTarget {
  readonly changeRequestId: string;
  // The run's `headless_run` conversation.
  readonly conversationId: string;
  // The record that started the conversation's chain.
  readonly activityRecordId: string;
}

export type ChatHold = (target: ChatHoldTarget) => Promise<boolean>;

const _holds = new Map<string, ChatHold>();

export function registerChatHold(name: string, isOpen: ChatHold): void {
  _holds.set(name, isOpen);
}

// The names of the holds open on the target, in registration order.
export async function openChatHolds(target: ChatHoldTarget): Promise<string[]> {
  const open: string[] = [];
  for (const [name, isOpen] of _holds) {
    if (await isOpen(target)) open.push(name);
  }
  return open;
}

export function resetChatHolds(): void {
  _holds.clear();
}
