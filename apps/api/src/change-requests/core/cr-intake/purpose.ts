// Change request intake as a purpose of the base conversation
// (_plans/mvp-rework/03-move-chats-onto-base.md, step 1): what intake adds to the base. The base
// owns the person's path — check, echo, delivery, hold and flush, re-open — and intake plugs in
// what is its own:
//
// - its row (`find`, open only while the intake is: its join rule's test) and its access rules
//   (12: `work.edit` writes, `work.view` reads; a System reaches it only through `IntakeActions`,
//   which checks the customer);
// - `context`: what a write is besides a message — a comment's anchor, a changed answer, or the
//   person's shape decision;
// - `accept`: the comment (or the changed answer) kept and a submitted proposal sent back to
//   drafting, before the echo; a headless intake answers `'stored'`, record only, so a message never
//   opens a hosted session there — and `afterStored` runs its analyst again once the base echoed it;
// - `acceptAnswer`: an incomplete batch refused (`ANSWERS_INCOMPLETE`) before the echo, the answers
//   (or the skip) kept and the status moved;
// - the analyst's words for each (`turnText`, `heldText` — "While you waited…" —, `answerText`);
// - `reopen`: the session opened again with the first message.
//
// The end is intake's: approve, close and cancel close the conversation through the base. The join
// rule stays `registerSessionJoinRule('cr-intake', …)`, as today.

import { z } from 'zod';

import { featureSessionKey } from '../../../agent-execution/core/domain/session-key.js';
import type {
  ConversationPurpose,
  PurposeAccess,
  ToolRef,
} from '../../../agent-execution/core/ports/ConversationPurposes.port.js';
import { getConversationStore } from '../../../agent-execution/core/ports/ConversationStore.port.js';
import {
  ConversationRefusedError,
  type ConversationView,
} from '../../../agent-execution/core/ports/Conversations.port.js';
import type { SessionHost } from '../../../agent-execution/core/ports/SessionHost.port.js';
import { getSubjectCustomers } from '../../../platform/core/ports/SubjectCustomers.port.js';

import { IntakeRefusedError } from './errors.js';
import type { IntakeAccepted, IntakeContext, IntakeService } from './IntakeService.js';
import { CR_INTAKE_PURPOSE } from './purpose-id.js';
import { CR_INTAKE_FEATURE } from './run.js';
import { OWNER_SHAPES } from './shape.js';

const answerSchema = z.union([
  z.object({ optionId: z.string().min(1).max(40) }),
  z.object({ text: z.string().min(1).max(4000) }),
  z.object({ useRecommendation: z.literal(true) }),
]);

// A write besides a message: a comment on a part of the proposal, or a changed earlier answer.
// Absent = a message.
const intakeContextSchema: z.ZodType<IntakeContext> = z
  .union([
    z.object({
      comment: z.object({
        // 'C1.scope', 'decisions.D5', 'understood'.
        anchor: z.string().min(1).max(80),
        text: z.string().min(1).max(4000),
      }),
    }),
    z.object({
      change: z.object({ questionId: z.string().regex(/^Q\d+$/), answer: answerSchema }),
    }),
    // The person's shape decision (_plans/intake-reruns-and-ask-about-intake.md, 3.4).
    z.object({ shape: z.enum(OWNER_SHAPES) }),
  ])
  .optional();

// Intake's refusal as the base passes it on: its code, status and details kept.
async function asRefusal<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof IntakeRefusedError) {
      throw new ConversationRefusedError(error.code, error.message, error.status, error.details);
    }
    throw error;
  }
}

// 12's purpose rules (A2), evaluated by `ConversationAccess`: a Requester opens and writes, a Viewer
// reads and joins (while open: the join rule's own test). A System's write is the intake routes'
// and `IntakeActions`' to check (its customer), so it passes here.
export const CR_INTAKE_ACCESS: PurposeAccess = {
  open: 'work.edit',
  read: 'work.view',
  write: 'work.edit',
  join: 'work.view',
  others: null,
};

// The Rogo tools intake's analyst reads through (11, "Offered by" I): work in flight, the CRs it
// touches, the work items and their chain, similar work, and how far behind its own intake is. No
// act: the analyst would decide its own intake.
export const CR_INTAKE_TOOLSETS: readonly ToolRef[] = [
  ...['list_crs', 'explain_cr', 'cr_changes', 'cr_documents', 'intake_behind'].map((tool) => ({
    toolset: 'rogo-cr',
    tool,
  })),
  ...['list_work_items', 'explain_work_item', 'work_chain', 'similar_work'].map((tool) => ({
    toolset: 'rogo-work',
    tool,
  })),
];

export function buildIntakePurpose(
  service: IntakeService,
  host: () => SessionHost,
): ConversationPurpose<IntakeContext, IntakeAccepted> {
  return {
    id: CR_INTAKE_PURPOSE,
    keyPrefix: CR_INTAKE_FEATURE,

    async find(id: string): Promise<ConversationView | null> {
      const row = await getConversationStore().get(id);
      if (row?.purpose !== CR_INTAKE_PURPOSE) return null;
      const sessionKey = row.sessionKey ?? featureSessionKey(CR_INTAKE_FEATURE, row.id);
      // Open while the row is and the intake has not ended (approved, closed, cancelled, failed):
      // a headless run that failed in the worker leaves its row open.
      const open = row.state === 'open' && (await service.joinAllowed(row.id));
      return {
        id: row.id,
        purpose: CR_INTAKE_PURPOSE,
        type: row.type,
        ref: row.ref,
        customerId: row.customerId,
        openedBy: row.openedBy,
        state: open ? 'open' : 'closed',
        sessionKey,
        live: host().isOpen(sessionKey),
      };
    },

    access: {
      ...CR_INTAKE_ACCESS,
      placeOf: (conv) => getSubjectCustomers().placeOf('intakeId', conv.id),
    },

    toolsets: () => CR_INTAKE_TOOLSETS,

    contextSchema: intakeContextSchema,

    accept: (conv, input) => asRefusal(() => service.acceptWrite(conv.id, input)),

    acceptAnswer: (conv, _batch, answers, by, skipReason) =>
      asRefusal(() => service.acceptAnswers(conv.id, answers, by, skipReason)),

    // A headless intake's write, once echoed: the analyst runs again
    // (_plans/intake-reruns-and-ask-about-intake.md, 1.3).
    afterStored: (conv, input) => service.afterStoredWrite(conv.id, input),

    afterStoredAnswer: (conv, batch, answers, _by, skipReason) =>
      service.afterStoredAnswers(conv.id, batch, answers, skipReason),

    turnText: (_conv, input, accepted) => Promise.resolve(service.turnText(input, accepted)),

    heldText: (_conv, held) => Promise.resolve(service.heldText(held)),

    answerText: (_conv, batch, answers, skipReason) =>
      service.answerText(batch, answers, skipReason),

    reopen: (conv, firstMessage) => service.reopenWith(conv.id, firstMessage),
  };
}
