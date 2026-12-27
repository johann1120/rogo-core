// What a person's two chats with a headless run share (_plans/mvp-rework/04-join-any-session.md,
// "The chat (steer) and the copy"): the steer chat on a stopped run (`StepInChat`) and the copy of
// a running one (`RunCopyChat`). Both talk to the run's own session — resumed, or forked — on its
// anchor's harness, model, agent and cwd, with read-only built-ins only, and both hold a slot of
// the subscription while their session is live. Core: ports only.

import type { Logger } from 'pino';
import type { AgentConfig } from '../../../agent-execution/core/domain/agent.js';
import type { HarnessId } from '../../../agent-execution/core/domain/execution-profile.js';
import { agentConfigForAssignment } from '../../../agent-execution/core/domain/mapAgentToConfig.js';
import { fastForRun } from '../../../agent-execution/core/domain/run-effort.js';
import {
  sessionCapScope,
  sessionTurnCapAt,
} from '../../../agent-execution/core/domain/session-caps.js';
import type {
  PurposeAccess,
  ToolRef,
} from '../../../agent-execution/core/ports/ConversationPurposes.port.js';
import { ConversationRefusedError } from '../../../agent-execution/core/ports/Conversations.port.js';
import type { HostedSessionRow } from '../../../agent-execution/core/ports/HostedSessionStore.port.js';
import type { OpenHostedSessionInput } from '../../../agent-execution/core/ports/SessionHost.port.js';
import type { Agent } from '../../../shared/core/domain/types.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../structured-contract/index.js';

// The chat's tools: read the worktree, nothing else.
export const STEP_IN_CHAT_TOOLS = ['Read', 'Grep', 'Glob'] as const;

// A slot of a subscription a chat holds while its session is live.
export interface ChatSlots {
  // A release, or null when none is free now.
  take(harness: HarnessId, holder: string): Promise<(() => Promise<void>) | null>;
}

// The tuple an anchor ran on, when it names a session and everything an open needs.
export interface ChatTuple {
  readonly providerSessionId: string;
  readonly harness: string;
  readonly model: string;
  readonly cwd: string;
  readonly agentId: string;
}

export function resumableTuple(anchor: HostedSessionRow | null | undefined): ChatTuple | null {
  if (anchor?.providerSessionId == null) return null;
  const { harness, model, cwd, agentId } = anchor.tuple;
  if (harness === null || model === null || cwd === null || agentId === null) return null;
  return { providerSessionId: anchor.providerSessionId, harness, model, cwd, agentId };
}

// The agent's run config a chat session opens with; refused when the agent cannot hold one.
export async function chatAgentConfig(
  agentOf: (id: string) => Promise<Agent | null>,
  agentId: string,
): Promise<AgentConfig & { authMode: NonNullable<AgentConfig['authMode']> }> {
  const agent = await agentOf(agentId);
  const config = agent === null ? null : agentConfigForAssignment(agent);
  if (config?.authMode == null) {
    throw new ConversationRefusedError('NO_AGENT', 'The run’s agent cannot hold a session', 409);
  }
  return { ...config, authMode: config.authMode };
}

// A chat's turn cap: the session settings at the conversation's customer (else global), in the
// unit of the harness the run's anchor ran on — never the agent row's maxTurns
// (_plans/agent-run-caps-as-settings.md 2.4).
export function chatTurnCap(
  tuple: ChatTuple,
  config: Pick<AgentConfig, 'mode'>,
  customerId: string | null,
): Promise<number | null> {
  return sessionTurnCapAt(
    { mode: config.mode, harness: tuple.harness as HarnessId },
    sessionCapScope(null, customerId),
  );
}

// The runner's params of a read-only chat on the run's tuple, held to `maxTurns` (`chatTurnCap`).
export function readOnlyChatParams(
  tuple: ChatTuple,
  config: Pick<AgentConfig, 'authMode' | 'effort' | 'fast'> & { authMode: string },
  key: string,
  firstMessage: string,
  maxTurns: number | null,
): OpenHostedSessionInput['params'] {
  return {
    cwd: tuple.cwd,
    initialPrompt: firstMessage,
    model: tuple.model,
    authMode: config.authMode,
    // A step-in or a run copy is the change request's work (claude-api-key-per-use, 2.5).
    apiKeyUse: 'cr_work',
    permissionMode: 'default',
    correlationId: key,
    sessionKey: key,
    tools: [...STEP_IN_CHAT_TOOLS],
    allowedTools: [...STEP_IN_CHAT_TOOLS],
    disallowedTools: [...READ_ONLY_DISALLOWED_TOOLS],
    settingSources: ['project'],
    ...(maxTurns !== null && { maxTurns }),
    ...(config.effort != null && { effort: config.effort }),
    ...fastForRun(config),
  };
}

// The Rogo tools a run's chats read through (11, "Offered by" S): a stepped-in run's chat reads its
// CR as a CR step does, and what a redo would re-run; a copy of a run reads the same, bar the redo
// preview (it never redoes). No act. The editor's answer blocks, the recorded checks and the
// settings registry too (model-step-tools 10.1, 10.2): the same composed answers the operator's
// skills print, in place of chaining the raw reads.
const RUN_CHAT_READS = [
  'explain_cr',
  'cr_changes',
  'cr_documents',
  'cr_events',
  'cr_transcript',
  'cr_logs',
  'cr_checks',
  'answer_cr_now',
  'answer_cr_reviews',
  'answer_cr_timing',
  'answer_cr_changes',
  'answer_cr_errors',
];
const RUN_CHAT_OPS = ['system_status', 'settings_read'];
export const STEP_IN_TOOLSETS: readonly ToolRef[] = [
  ...[...RUN_CHAT_READS, 'redo_preview'].map((tool) => ({ toolset: 'rogo-cr', tool })),
  ...RUN_CHAT_OPS.map((tool) => ({ toolset: 'rogo-ops', tool })),
];
export const RUN_COPY_TOOLSETS: readonly ToolRef[] = [
  ...RUN_CHAT_READS.map((tool) => ({ toolset: 'rogo-cr', tool })),
  ...RUN_CHAT_OPS.map((tool) => ({ toolset: 'rogo-ops', tool })),
];

// Who talks to a run (12's purpose rules, A2, "Stepped in"): a person who may process CRs opens and
// writes, a viewer of CRs reads and joins; never a System. A copy of a run follows the same rules.
export const RUN_CHAT_ACCESS: PurposeAccess = {
  open: 'cr.process',
  read: 'cr.view',
  write: 'cr.process',
  join: 'cr.view',
  others: { code: 'PERSON_ONLY', message: 'Only a person talks to a run' },
};

// The subscription slots a process's chats hold, by conversation. A subscription harness's chat
// takes one before its session opens (none free → refused, the message kept for the next open);
// an API-keyed one takes none.
export class ChatSlotHolder {
  private readonly held = new Map<string, () => Promise<void>>();

  constructor(
    private readonly slots: () => ChatSlots | undefined,
    private readonly logger: Pick<Logger, 'warn'>,
    private readonly holderPrefix: string,
  ) {}

  // True when a slot is held (or none is needed); false when none was free.
  async take(conversationId: string, harness: HarnessId, authMode: string): Promise<boolean> {
    const slots = this.slots();
    if (slots === undefined || authMode !== 'subscription' || this.held.has(conversationId)) {
      return true;
    }
    const release = await slots.take(harness, `${this.holderPrefix}:${conversationId}`);
    if (release === null) return false;
    this.held.set(conversationId, release);
    return true;
  }

  async release(conversationId: string): Promise<void> {
    const release = this.held.get(conversationId);
    if (release === undefined) return;
    this.held.delete(conversationId);
    await release().catch((error: unknown) => {
      this.logger.warn({ conversationId, err: error }, 'step_in.chat.slot_release_failed');
    });
  }
}
