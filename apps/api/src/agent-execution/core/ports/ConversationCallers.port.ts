// Whose turn a hosted session is running (_plans/mvp-rework/12-authorize-by-permissions.md, A3,
// "The sender of a turn"): in a shared room the model acts under the grants of the person who sent
// the message it is answering — bound to the turn that runs, not to the latest send. The harness
// sets it when it CONSUMES a message (ACP when it runs the next prompt; Claude when the SDK pulls
// the message from its input queue, a `now` steer included), from the `by` each queued message
// carries; an answer to the model's questions sets it when it is delivered (the waiting tool takes
// it at once).
//
// In memory, per api process (hosted sessions live in the api). After a restart a key starts from
// `restore`: the latest delivered (not held) person's `by` in the transcript; none, the
// conversation's opener; none, nobody — and the tool guard then refuses every Rogo tool (a
// `cr_step` has no opener: with no `by` everything is refused there).

export interface ConversationCallers {
  // The harness consumed a message (or a delivered answer) this person sent.
  consumed(sessionKey: string, sub: string): void;
  // The sender of the running turn; null for nobody.
  current(sessionKey: string): string | null;
  // At a session's open (first or resume): the caller read back from the transcript, else the
  // opener; kept for `current`.
  restore(sessionKey: string, opener: string | null): Promise<string | null>;
  forget(sessionKey: string): void;
}

let _impl: ConversationCallers | undefined;

export function registerConversationCallers(impl: ConversationCallers): void {
  _impl = impl;
}

export function getConversationCallers(): ConversationCallers {
  if (!_impl) {
    throw new Error('ConversationCallers not wired. Call wireApiPorts() first.');
  }
  return _impl;
}

// The registered one, or none (a spec or the worker): a harness then records no caller.
export function findConversationCallers(): ConversationCallers | undefined {
  return _impl;
}

export function resetConversationCallers(): void {
  _impl = undefined;
}
