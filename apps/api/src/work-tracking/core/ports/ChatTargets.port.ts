// What a person can talk to a model about (_plans/target-chat-and-attachments.md, 3.1;
// arch.target-chat): the target contract and its registry. A target is one adapter — what it is,
// what the model may read, what it may propose — and lives with its feature, registered from the
// composition root; the target chat engine (`core/target-chat`) does everything else, once: the
// conversation, the hosted session, the transcript, the `propose` tool, a person's decisions.
// No target tool writes (rule.chat-proposes-never-writes): a proposal is applied by the caller.

import type { ZodType } from 'zod';

import type { SessionToolDefinition } from '../../../agent-execution/core/ports/session-tools.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';

// What a target's describe, proposal schema and tools read.
export interface ChatTargetContext<Ref, State, Descriptor> {
  ref: Ref;
  // The conversation's customer, stored at open: every read is for it, never a later request's.
  customerId: string;
  // The state the latest message carried (a form's values as the person sees them).
  state: State;
  descriptor: Descriptor | null;
}

// A repository the conversation's workspace mounts read-only (_plans/chats-read-code.md 2.1): at
// `branch`, else `fallbackBranch`, else its default branch, resolved through origin. Structurally
// the base's `WorkspaceNeed`, declared here so a target does not reach into agent-execution.
export interface TargetRepository {
  repositoryId: string;
  branch?: string;
  fallbackBranch?: string;
}

// A tool's view: the latest state and descriptor at the time it runs.
export interface ChatTargetToolContext<Ref, State, Descriptor> {
  ref: Ref;
  customerId: string;
  state(): State;
  descriptor(): Descriptor | null;
}

export type ChatTargetTool = Omit<SessionToolDefinition, 'handler'> & {
  handler: (input: Record<string, unknown>, viewer: Viewer) => Promise<unknown>;
};

export interface TargetSubject {
  arg: string;
  id: string;
}

export interface ChatTarget<Ref = unknown, State = unknown, Descriptor = unknown> {
  // 'form', 'work_item'; later 'document', 'change_request', 'run'.
  type: string;
  // The default activity; its assignment picks the agent (and so the harness and model).
  activityType: string;
  // A caller may name one of these; any other is refused.
  allowedActivities: readonly string[];
  refSchema: ZodType<Ref>;
  stateSchema: ZodType<State>;
  // A target that is described by its caller (a form's fields); absent, it takes none.
  descriptorSchema?: ZodType<Descriptor>;
  // Its customer; null when there is no such target.
  customerOf(ref: Ref): Promise<string | null>;
  subjects?(ref: Ref, state: State): Promise<readonly TargetSubject[] | null>;
  // The system prompt's account of the target.
  describe(
    ctx: ChatTargetContext<Ref, State, Descriptor>,
  ): Promise<{ title: string; context: string }>;
  // A strict partial patch, checked server-side against the latest state and descriptor.
  proposalSchema(ctx: ChatTargetContext<Ref, State, Descriptor>): ZodType<Record<string, unknown>>;
  // The values a proposal's fields had when it was made, for "changed since".
  seen(state: State, fields: readonly string[]): Record<string, unknown>;
  // Read-only tools beside `propose`.
  tools(ctx: ChatTargetToolContext<Ref, State, Descriptor>): ChatTargetTool[];
  // The repositories the model may search and read, each the conversation's customer's; absent or
  // empty, the chat mounts no code (_plans/chats-read-code.md 2.1).
  repositoriesOf?(
    ctx: ChatTargetContext<Ref, State, Descriptor>,
    viewer: Viewer,
  ): Promise<readonly TargetRepository[]>;
}

// The registry erases the type parameters: the engine parses with the target's own schemas, so
// what reaches a target's methods is what its schemas parsed.
export type AnyChatTarget = ChatTarget;

const _targets = new Map<string, AnyChatTarget>();

export function registerChatTarget(target: AnyChatTarget): void {
  _targets.set(target.type, target);
}

export function getChatTarget(type: string): AnyChatTarget | null {
  return _targets.get(type) ?? null;
}

export function resetChatTargets(): void {
  _targets.clear();
}
