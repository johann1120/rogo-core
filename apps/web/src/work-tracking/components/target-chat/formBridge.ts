'use client';

// Target chat's form bridge across windows (_plans/mvp-rework/02-base-conversation.md, U4). A
// message carries the form's current, unsaved state and its descriptor
// (`_rogo/architecture/target-chat.md`, constraint 3), which a pop-out loaded by conversation id
// does not have. So the window that holds the form answers the pop-out over the conversation's
// BroadcastChannel (the one its pop-out hints use, `popout.ts`):
//
//   pop-out → form   `context-request { requestId }`   before each send
//   form → pop-out   `context { requestId, state, descriptor? }`
//   pop-out → form   `apply { proposalId, changes }`    a proposal accepted in the pop-out
//
// The form applies an `apply` as the docked panel does — through its own write path, so its dirty
// state and its save stay its own; the decision itself was recorded by the pop-out. No answer
// within a second means the form is closed: the pop-out shows the thread and says "Open the form
// to keep talking" where the composer was.
//
// Every message is a hint; a channel that cannot open (an old browser) is a form that never
// answers.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { useEffect, useEffectEvent } from 'react';

import { openConversationChannel } from '@/agent-execution/components/agent-session/popout';

export const FORM_ANSWER_MS = 1000;

export interface FormContext {
  readonly state: unknown;
  readonly descriptor?: unknown;
}

type BridgeMessage =
  | { readonly kind: 'context-request'; readonly requestId: string }
  | ({ readonly kind: 'context'; readonly requestId: string } & FormContext)
  | {
      readonly kind: 'apply';
      readonly proposalId: string;
      readonly requestId: string;
      readonly changes: Record<string, unknown>;
    }
  | { readonly kind: 'applied'; readonly requestId: string; readonly error?: string };

function isBridgeMessage(data: unknown): data is BridgeMessage {
  const kind = (data as { kind?: unknown } | null)?.kind;
  return kind === 'context-request' || kind === 'context' || kind === 'apply' || kind === 'applied';
}

export interface BridgedForm {
  // The form as the person sees it now.
  readonly context: () => FormContext;
  // An accepted proposal's fields, applied through the form's own write path.
  readonly apply: (changes: Record<string, unknown>) => void | Promise<void>;
}

// The form's side: answers the pop-out's requests and applies what it accepted. Returns the call
// that stops answering.
export function answerFormBridge(conversationId: string, form: BridgedForm): () => void {
  const channel = openConversationChannel(conversationId);
  if (channel === null) {
    return () => {
      // Nothing opened.
    };
  }
  channel.addEventListener('message', (event: MessageEvent<unknown>) => {
    const message = event.data;
    if (!isBridgeMessage(message)) return;
    if (message.kind === 'context-request') {
      const now = form.context();
      channel.postMessage({
        kind: 'context',
        requestId: message.requestId,
        state: now.state,
        ...(now.descriptor !== undefined && { descriptor: now.descriptor }),
      } satisfies BridgeMessage);
    }
    if (message.kind === 'apply') {
      // A mockup upload must finish before the pop-out records acceptance.
      Promise.resolve()
        .then(() => form.apply(message.changes))
        .then(
          () => {
            channel.postMessage({
              kind: 'applied',
              requestId: message.requestId,
            } satisfies BridgeMessage);
          },
          (error: unknown) => {
            channel.postMessage({
              kind: 'applied',
              requestId: message.requestId,
              error: errorMessage(error, 'The suggestion could not be applied.'),
            } satisfies BridgeMessage);
          },
        );
    }
  });
  return () => {
    channel.close();
  };
}

// The pop-out's side: the form's state now, or null when no form answered within the wait.
export function requestFormContext(
  conversationId: string,
  waitMs: number = FORM_ANSWER_MS,
): Promise<FormContext | null> {
  const channel = openConversationChannel(conversationId);
  if (channel === null) return Promise.resolve(null);
  const requestId = crypto.randomUUID();
  return new Promise((resolve) => {
    const wait: { timer?: ReturnType<typeof setTimeout> } = {};
    const done = (context: FormContext | null): void => {
      clearTimeout(wait.timer);
      channel.close();
      resolve(context);
    };
    wait.timer = setTimeout(() => {
      done(null);
    }, waitMs);
    channel.addEventListener('message', (event: MessageEvent<unknown>) => {
      const message = event.data;
      if (!isBridgeMessage(message) || message.kind !== 'context') return;
      if (message.requestId !== requestId) return;
      done({
        state: message.state,
        ...(message.descriptor !== undefined && { descriptor: message.descriptor }),
      });
    });
    channel.postMessage({ kind: 'context-request', requestId } satisfies BridgeMessage);
  });
}

// The pop-out's side: hands an accepted proposal's fields to the form.
export function sendFormApply(
  conversationId: string,
  proposalId: string,
  changes: Record<string, unknown>,
  waitMs = 30_000,
): Promise<void> {
  const channel = openConversationChannel(conversationId);
  if (channel === null)
    return Promise.reject(new Error('Open the form to accept this suggestion.'));
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      channel.close();
      reject(new Error('The form did not finish applying the suggestion.'));
    }, waitMs);
    channel.addEventListener('message', (event: MessageEvent<unknown>) => {
      const message = event.data;
      if (
        !isBridgeMessage(message) ||
        message.kind !== 'applied' ||
        message.requestId !== requestId
      )
        return;
      clearTimeout(timer);
      channel.close();
      if (message.error === undefined) resolve();
      else reject(new Error(message.error));
    });
    channel.postMessage({ kind: 'apply', requestId, proposalId, changes } satisfies BridgeMessage);
  });
}

// The form window's hook: answers while it holds a conversation.
export function useFormBridge(conversationId: string | null, form: BridgedForm): void {
  const context = useEffectEvent(() => form.context());
  const apply = useEffectEvent((changes: Record<string, unknown>) => {
    return form.apply(changes);
  });
  useEffect(() => {
    if (conversationId === null) return;
    return answerFormBridge(conversationId, {
      context: () => context(),
      apply: (changes) => {
        return apply(changes);
      },
    });
  }, [conversationId]);
}
