// Target chat as the base conversation's first purpose (_plans/mvp-rework/02-base-conversation.md,
// A4): what it adds to the base. The base owns the message's path — check, echo, delivery, hold,
// re-open — and target chat plugs in what is its own:
//
// - its row (`find`, from its own store, filtered on its purpose) and its access rules (12): a
//   viewer of the scope reads, only the opener writes (`NOT_OPENER`) and joins its room;
// - `context`: the form's state and descriptor every message carries;
// - `accept`: the state and descriptor read, the assistant checked, the files linked and copied —
//   before the echo, so a refused message leaves nothing in the thread;
// - the turn's text (the words, the files, the decisions since, the state in a fenced block),
//   queued behind the turn in progress (`defaultPriority: 'next'`);
// - `reopen`: its session opened with the message as the first prompt;
// - `onParked` and `onClosed`: the session flag, the folder and the files' links;
// - `workspace`: the code its target names (`repositoriesOf`), which the base checks out and
//   releases.
//
// `ChatTarget` stays target chat's own port under this purpose, never the base's.

import { z } from 'zod';
import { personTools } from '../../../agent-execution/core/assist/person-tools.js';
import { PICTURE_EVENTS } from '../../../agent-execution/core/assist/picture-events.js';

import type {
  ConversationPurpose,
  ConversationScope,
  PurposeAccess,
  ToolRef,
} from '../../../agent-execution/core/ports/ConversationPurposes.port.js';
import type { ConversationView } from '../../../agent-execution/core/ports/Conversations.port.js';
import type { SessionHost } from '../../../agent-execution/core/ports/SessionHost.port.js';
import type { Permission } from '../../../shared/core/domain/permission.js';

import { asConversationRefusal } from './errors.js';
import { TARGET_CHAT_FEATURE, TARGET_CHAT_PURPOSE } from './feature.js';
import type {
  TargetChatAccepted,
  TargetChatContext,
  TargetChatService,
} from './TargetChatService.js';

// What a message carries of the target; the target's own schemas check it in `accept`.
const targetChatContextSchema: z.ZodType<TargetChatContext> = z.object({
  state: z.unknown(),
  descriptor: z.unknown().optional(),
});

// A merge conflict's chat (`merge_conflict`, change-requests' target) is about a CR: Engineer work.
// The other targets (a form, a work item) are a Requester's.
const MERGE_CONFLICT = 'merge_conflict';
const editOf = (scope: ConversationScope): Permission =>
  scope.type === MERGE_CONFLICT ? 'cr.process' : 'work.edit';
const viewOf = (scope: ConversationScope): Permission =>
  scope.type === MERGE_CONFLICT ? 'cr.view' : 'work.view';
const NOT_OPENER = { code: 'NOT_OPENER', message: 'Only its opener talks in a conversation.' };

// 12's purpose rules (A2): a viewer of the scope reads; its opener, holding the scope's edit
// permission, writes; its opener alone joins the room until C1 (scope viewers from C1).
export const TARGET_CHAT_ACCESS: PurposeAccess = {
  open: editOf,
  read: viewOf,
  write: { opener: true, holding: editOf },
  join: { opener: true, holding: viewOf },
  notOpener: NOT_OPENER,
  others: NOT_OPENER,
};

// The Rogo tools a target chat reads through (11, "Offered by" T): a form's or a work item's chat
// reads the work items and their chain (its own `similar_work` is the target's, not doubled); a
// merge conflict's chat reads its CR and the conflict. Reads only (`chat-proposes-never-writes`).
const WORK_TARGET_TOOLS: readonly ToolRef[] = [
  'list_work_items',
  'explain_work_item',
  'work_chain',
].map((tool) => ({ toolset: 'rogo-work', tool }));
const CONFLICT_TARGET_TOOLS: readonly ToolRef[] = [
  'explain_cr',
  'cr_changes',
  'cr_documents',
  'conflict_status',
].map((tool) => ({ toolset: 'rogo-cr', tool }));

export function targetChatToolsets(conv: ConversationView): readonly ToolRef[] {
  if (conv.type === 'work_item') return personTools();
  return conv.type === MERGE_CONFLICT ? CONFLICT_TARGET_TOOLS : WORK_TARGET_TOOLS;
}

export function buildTargetChatPurpose(
  service: TargetChatService,
  host: () => SessionHost,
): ConversationPurpose<TargetChatContext, TargetChatAccepted> {
  return {
    id: TARGET_CHAT_PURPOSE,
    events: PICTURE_EVENTS,
    keyPrefix: TARGET_CHAT_FEATURE,

    async find(id: string): Promise<ConversationView | null> {
      const view = await service.get(id);
      if (view === null) return null;
      const { conversation } = view;
      return {
        id: conversation.id,
        purpose: TARGET_CHAT_PURPOSE,
        type: conversation.type,
        ref: conversation.ref,
        customerId: conversation.customerId,
        openedBy: conversation.openedBy,
        state: conversation.state,
        sessionKey: conversation.sessionKey,
        live: host().isOpen(conversation.sessionKey),
      };
    },

    access: { ...TARGET_CHAT_ACCESS, subjectPlace: (scope) => service.placeOf(scope) },

    toolsets: targetChatToolsets,

    // The code its target names (_plans/chats-read-code.md 2.1), read with the latest state; the
    // base checks it out, mounts it and releases it (conversations.md Constraint 9).
    workspace: (conv, viewer) => service.workspaceOf(conv.id, viewer),

    contextSchema: targetChatContextSchema,
    defaultPriority: 'next',

    accept: (conv, input) =>
      asConversationRefusal(() =>
        service.accept(
          conv.id,
          input.text,
          input.context ?? { state: null },
          input.attachmentIds ?? [],
        ),
      ),

    turnText: (conv, input, accepted) =>
      Promise.resolve(service.textOf(conv.id, input.text, accepted)),

    reopen: (conv, firstMessage) => service.reopen(conv.id, firstMessage),

    onParked: (key, why) => service.parked(key, why),

    onClosed: (conv) => service.closed(conv.id),
  };
}
