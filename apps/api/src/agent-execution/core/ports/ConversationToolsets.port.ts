// The Rogo toolsets a conversation's session mounts (_plans/mvp-rework/11-rogo-toolsets.md, R5,
// "Mounting into a conversation"): at every open — first or resume — a purpose's open path asks
// here for the servers to hand the session. What is mounted is the purpose's allow-list
// (`ConversationPurpose.toolsets`) ∩ what `ConversationAccess` offers the person whose action opened
// it (12: their grants ∩ the conversation's scope; never a System's tool), each tool wrapped by 12's
// guard (the caller read again on every call, the customer filled in, subjects held to it, the
// answer redacted). Implemented in core (`core/conversations/toolsets.ts`), registered from the
// composition root; a purpose's open path reaches it through this port.
//
// Hosted sessions only: a headless run's `RunParams` has no toolsets, by type.

import { getLogger } from '../../../logger.js';
import { type ConversationView, findConversations } from './Conversations.port.js';
import type { SessionToolServer } from './session-tools.js';

export interface MountToolsetsInput {
  readonly conversation: ConversationView;
  // The person whose action opens the session (a ticket's start); absent: the latest delivered
  // sender in the transcript, else the conversation's opener (`ConversationCallers.restore`).
  readonly opener?: string | null;
  // The session's model, on the caller a tool sees.
  readonly model: string | null;
}

export interface MountedToolsets {
  // One server per toolset with an offered tool; empty when nothing is offered.
  readonly toolsets: SessionToolServer[];
  // Their wire names (`mcp__rogo-cr__explain_cr`): added to the session's `allowedTools`.
  readonly allowedTools: string[];
  // One line naming them for the system prompt; null when nothing is mounted.
  readonly promptLine: string | null;
}

export interface ConversationToolsets {
  mount(input: MountToolsetsInput): Promise<MountedToolsets>;
}

export const NOTHING_MOUNTED: MountedToolsets = {
  toolsets: [],
  allowedTools: [],
  promptLine: null,
};

let _impl: ConversationToolsets | undefined;

export function registerConversationToolsets(impl: ConversationToolsets): void {
  _impl = impl;
}

// The registered one, or none (a spec, the worker): an open path then mounts nothing, as before.
export function findConversationToolsets(): ConversationToolsets | undefined {
  return _impl;
}

// Whether a mount is registered: an open path checks it before it awaits anything, so a process
// that mounts nothing opens its sessions exactly as before (no extra turn of the event loop).
export function toolsetsWired(): boolean {
  return _impl !== undefined;
}

export function resetConversationToolsets(): void {
  _impl = undefined;
}

// What an open path hands its session: its own params with the mounted toolsets added — the
// servers, their wire names in `allowedTools`, the prompt line appended. Nothing mounted leaves the
// params exactly as they were.
export function withToolsets<
  P extends {
    allowedTools?: string[];
    systemPromptAppend?: string;
    toolsets?: readonly SessionToolServer[];
  },
>(params: P, mounted: MountedToolsets): P {
  if (mounted.toolsets.length === 0) return params;
  return {
    ...params,
    toolsets: [...(params.toolsets ?? []), ...mounted.toolsets],
    allowedTools: [...(params.allowedTools ?? []), ...mounted.allowedTools],
    ...(mounted.promptLine !== null && {
      systemPromptAppend:
        params.systemPromptAppend === undefined || params.systemPromptAppend === ''
          ? mounted.promptLine
          : `${params.systemPromptAppend}\n\n${mounted.promptLine}`,
    }),
  };
}

// A failed mount when the caller names no `onError` of its own: logged with `err` (run-logging 9.3),
// the same nothing mounted.
function logMountFailed(error: unknown): void {
  getLogger().warn({ err: error }, 'conversation.toolsets.mount_failed');
}

// The mount for a conversation, or nothing where none is registered or it fails: a toolset never
// stops a session from opening (the person still talks to it; its Rogo tools are absent).
export async function mountFor(
  input: MountToolsetsInput,
  onError: (error: unknown) => void = logMountFailed,
): Promise<MountedToolsets> {
  const toolsets = findConversationToolsets();
  if (toolsets === undefined) return NOTHING_MOUNTED;
  try {
    return await toolsets.mount(input);
  } catch (error) {
    onError(error);
    return NOTHING_MOUNTED;
  }
}

// The mount for a conversation known by its id (a ticket's, an intake's, a run conversation's): its
// view through the base, then `mountFor`. No base, no view, or a lookup that fails: nothing.
export async function mountForId(
  conversationId: string,
  input: Omit<MountToolsetsInput, 'conversation'>,
  onError: (error: unknown) => void = logMountFailed,
): Promise<MountedToolsets> {
  const base = findConversations();
  if (base === undefined || findConversationToolsets() === undefined) return NOTHING_MOUNTED;
  let conversation: ConversationView | null;
  try {
    conversation = await base.find(conversationId);
  } catch (error) {
    onError(error);
    return NOTHING_MOUNTED;
  }
  return conversation === null ? NOTHING_MOUNTED : mountFor({ ...input, conversation }, onError);
}
