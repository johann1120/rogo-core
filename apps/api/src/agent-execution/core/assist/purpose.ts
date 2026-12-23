import { PICTURE_EVENTS } from './picture-events.js';
// Ask as a purpose of the base conversation (_plans/intake-reruns-and-ask-about-intake.md, 4.4):
// one purpose, `assist`, for every start. A person asks about a subject (or about nothing in
// particular), and the model may ask to act — every act a card. What it adds to the base:
//
// - its row (`find`, the base store's row filtered on its purpose), and 12's rules for it: a
//   Requester opens and writes (it spends model calls), and who reads and joins is the kind's own
//   (`AskStartKind.read`: a CR Ask under `cr.view`, an intake Ask under `work.view`), read off the
//   conversation's `type` by the rule's scope function. A System, a step or a service never writes;
// - its key prefix, `assist:`, and the CR assistant's `cr-assist:` as a legacy one (decision 1: a
//   conversation opened before keeps its key, its hosted resume anchor and its transcript);
// - the turn's text: the words as they are, the current time before them, queued behind the turn in
//   progress;
// - `reopen`: its session opened again with the message as the first prompt;
// - its toolsets: every tool a person may be offered (`personTools`, 4.5). Each reaches the model
//   only if the opener holds its permission (12), and each act is a card the clicker approves with
//   their own grants;
// - its workspace: the start's code (`AskStartKind.codeOf`), while it is the conversation's
//   customer's — read with Read, Grep and Glob, nothing else.

import { z } from 'zod';
import type { PersonActor } from '../../../shared/core/domain/actor.js';
import { askSiteOf } from '../../../shared/core/domain/ask-access.js';
import type { Permission } from '../../../shared/core/domain/permission.js';
import {
  AttachmentRefusedError,
  askConversationOwner,
  getAttachments,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import { getConversationAccess, sessionSubjectPlace } from '../ports/ConversationAccess.port.js';
import type {
  ConversationPurpose,
  ConversationScope,
  PurposeAccess,
} from '../ports/ConversationPurposes.port.js';
import { getConversationStore } from '../ports/ConversationStore.port.js';
import {
  ConversationRefusedError,
  type ConversationView,
  type DeliverInput,
  type HeldMessage,
} from '../ports/Conversations.port.js';
import type { AskService } from './AskService.js';
import { askAccessPolicy } from './access-policy.js';
import { ASSIST_FEATURE, ASSIST_LEGACY_FEATURE, ASSIST_PURPOSE } from './feature.js';
import { personTools } from './person-tools.js';
import { filesBlock, findSiteFiles, SiteFileRefused } from './site-files.js';
import { SITE_FILE_EVENT, SITE_SUMMARISED_EVENT, siteFilePayloadSchema } from './site-filter.js';
import { siteSummarisedPayloadSchema } from './site-primer.js';
import { type AskStarts, askRefOf } from './starts.js';

// 12's purpose rules: open and write `work.edit`; read and join the kind's permission (`cr.view`
// for a kind the registry does not know, as the CR assistant's always was).
export function assistAccess(starts: AskStarts): PurposeAccess {
  const readOf = (scope: ConversationScope): Permission =>
    starts.byType(scope.type)?.read ?? 'cr.view';
  return {
    async subjectPlace(scope) {
      if (!scope.customerId) return null;
      const ref = askRefOf(scope.ref);
      const kind = starts.byType(scope.type);
      if (!kind || (ref && ref.kind !== kind.kind)) return null;
      if (!kind.hasSubject) return { customerId: scope.customerId };
      if (!kind.subjectArg || !ref?.subjectId) return null;
      return sessionSubjectPlace(scope.customerId, kind.subjectArg, ref.subjectId);
    },
    open: 'work.edit',
    read: readOf,
    write: 'work.edit',
    join: readOf,
    others: { code: 'PERSON_ONLY', message: 'Only a person talks to an Ask.' },
  };
}

export const assistContextSchema = z
  .object({
    viewing: z
      .array(
        z.object({
          kind: z.enum(['area', 'request']),
          id: z.string().min(1),
          label: z.string().min(1).max(300),
        }),
      )
      .max(3)
      .optional(),
    replyLength: z.enum(['short', 'detailed']).optional(),
  })
  .optional();
export type AssistContext = z.infer<typeof assistContextSchema>;

export function viewingBlock(labels: readonly string[]): string {
  return [
    '<viewing>',
    'What the person has open as they write:',
    ...labels.map((label) => `- ${label}`),
    '</viewing>',
  ].join('\n');
}

const REPLY_LENGTH_LINES: ReadonlyMap<'short' | 'detailed', string> = new Map([
  ['short', 'Answer in at most 5 short lines or bullets. Details only when asked.'],
  ['detailed', 'Answer fully, with reasons and examples.'],
]);

export function replyLengthBlock(length: 'short' | 'detailed'): string {
  return ['<reply-length>', REPLY_LENGTH_LINES.get(length) ?? '', '</reply-length>'].join('\n');
}

function turnReplyLength(
  input: DeliverInput<AssistContext> | HeldMessage,
): 'short' | 'detailed' | undefined {
  if ('context' in input) return input.context?.replyLength;
  return 'replyLength' in input ? input.replyLength : undefined;
}

function turnLabels(input: DeliverInput<AssistContext> | HeldMessage): readonly string[] {
  if ('contextLabels' in input) return input.contextLabels ?? [];
  return 'context' in input ? labelsOf(input.context) : [];
}

function labelsOf(context: AssistContext): string[] {
  return context?.viewing?.map((entry) => entry.label) ?? [];
}

export async function askAttachmentCustomer(id: string, reader?: PersonActor) {
  if (!reader) return null;
  const row = await getConversationStore().get(id);
  if (row?.purpose !== ASSIST_PURPOSE || askSiteOf(row.ref) !== null || !row.customerId)
    return null;
  const access = await getConversationAccess().canRead(reader, id);
  return access.ok ? row.customerId : null;
}

export function buildAssistPurpose(service: AskService): ConversationPurpose<AssistContext> {
  return {
    id: ASSIST_PURPOSE,
    keyPrefix: ASSIST_FEATURE,
    legacyKeyPrefixes: [ASSIST_LEGACY_FEATURE],
    find: (id: string): Promise<ConversationView | null> => service.conversationOf(id),
    access: assistAccess(service.starts),
    toolsets: (conv) => askAccessPolicy(conv.askAccess).tools ?? personTools(),
    // The start's code: after the customer check, the base checks it out, mounts it and releases it.
    workspace: (conv, viewer) => service.workspaceOf(conv, viewer),
    onClosed: async (conv) => {
      if (askSiteOf(conv.ref) === null && conv.customerId)
        await getAttachments().unlink(askConversationOwner(conv.id));
    },
    events: {
      ...PICTURE_EVENTS,
      [SITE_SUMMARISED_EVENT]: siteSummarisedPayloadSchema,
      [SITE_FILE_EVENT]: siteFilePayloadSchema,
    },
    defaultPriority: 'next',
    // The words as they are, the current time before them; the echo, written before this, stays
    // the person's own words.
    contextSchema: assistContextSchema,
    contextLabels: labelsOf,
    replyLength: (context) => context?.replyLength,
    accept: async (conv, input) => {
      const ids = input.attachmentIds ?? [];
      const files = findSiteFiles();
      if (ids.length === 0 || files === undefined) return;
      try {
        await files.accept(conv, input.by, ids);
      } catch (error) {
        if (error instanceof SiteFileRefused)
          throw new ConversationRefusedError('NOT_FOUND', 'Not found.', 404);
        if (error instanceof AttachmentRefusedError)
          throw new ConversationRefusedError(`ATTACHMENT_${error.refusal}`, error.message, 422);
        throw error;
      }
    },
    turnText: async (conv, input) => {
      const timed = service.timed(input.text);
      const files = (await findSiteFiles()?.named(input.attachmentIds ?? [])) ?? [];
      const attached = files.length > 0 ? [filesBlock(files)] : [];
      if (askSiteOf(conv.ref) === null) {
        const ref = askRefOf(conv.ref);
        if (
          (ref?.kind === 'cr' || ref?.kind === 'ask') &&
          /^\/cr(?:\s+|-)why(?:\s|$)/i.test(input.text.trimStart())
        ) {
          const target =
            ref.kind === 'cr' && ref.subjectId
              ? `With no explicit target, use the selected changeRequestId ${ref.subjectId}.`
              : 'Ask for the CR number if missing.';
          return [
            ...attached,
            timed,
            'Diagnose with cr_why using only the current Rogo instance and the reads offered here. Do not take action.',
            target,
            'For an explicit number use find_cr and ask which repository if ambiguous. Never substitute the selected CR for a different request.',
          ].join('\n');
        }
        return [...attached, timed].join('\n');
      }
      const labels = turnLabels(input);
      const length = turnReplyLength(input);
      return [
        ...(length === undefined ? [] : [replyLengthBlock(length)]),
        ...(labels.length > 0 ? [viewingBlock(labels)] : []),
        ...attached,
        timed,
      ].join('\n');
    },
    reopen: (conv, firstMessage, by) => service.reopen(conv.id, firstMessage, by),
  };
}
