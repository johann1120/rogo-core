import { type SessionEvent, wireframeViewSchema } from '@rogo/api-schemas';
import {
  type SiteAnswer,
  type SiteConversationEvent,
  type SiteConversationState,
  type SiteProposalOutcome,
  type SiteQuestion,
  siteAgentFileFormatSchema,
  siteDiagramSchema,
  siteMockupSchema,
  siteWorkActivitySchema,
} from '@rogo/site-api';
import { z } from 'zod';
import { TURN_STOPPED_KEY } from '../ports/Conversations.port.js';
import { ASSIST_PURPOSE } from './feature.js';
import { onSiteList } from './site-tools.js';

export const APPROVED_ACT_PREFIX = 'approved:';

type Of<K extends SessionEvent['kind']> = Extract<SessionEvent, { kind: K }>;
type Builder<K extends SessionEvent['kind']> = (event: Of<K>) => SiteConversationEvent | null;

export const SITE_COMPARISON_EVENT = 'site.comparison';
export const SITE_IMAGE_EVENT = 'site.image';
export const SITE_SUMMARISED_EVENT = 'site.summarised';
export const SUMMARISED_TEXT = 'I continue from a summary of our earlier conversation.';
export const SITE_FILE_EVENT = 'site.file';
export const SITE_ACTIVITY_EVENT = 'site.activity';
export const SITE_DIAGRAM_EVENT = 'site.diagram';
export const SITE_MOCKUP_EVENT = 'site.mockup';
export const siteFilePayloadSchema = z.object({
  fileId: z.string().min(1),
  fileKey: z.string().min(1),
  name: z.string().min(1).max(120),
  format: siteAgentFileFormatSchema,
  version: z.number().int().positive(),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().length(64),
  sourceSha256: z.string().length(64).optional(),
});
export type SiteFilePayload = z.infer<typeof siteFilePayloadSchema>;
export const siteImagePayloadSchema = z.object({
  fileId: z.uuid(),
  label: z.string().trim().max(200),
});

const FENCED = /^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm;

export function withoutCodeBlocks(text: string): string {
  return text
    .replaceAll(FENCED, '')
    .replaceAll(/\n{3,}/g, '\n\n')
    .trim();
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function field(record: unknown, name: string): unknown {
  if (record === null || typeof record !== 'object') return undefined;
  return new Map(Object.entries(record)).get(name);
}

type Words = (args: Record<string, unknown>) => string;

const quoted = (value: unknown, otherwise: string): string => {
  const said = text(value);
  return said === null ? otherwise : `“${said.slice(0, 200)}”`;
};

const WORK_NOUNS = new Map<string, string>([
  ['request', 'request'],
  ['bug', 'bug'],
  ['epic', 'request'],
  ['tech_debt', 'request'],
]);

const PROPOSAL_WORDS: ReadonlyMap<string, Words> = new Map<string, Words>([
  ['area_create', (args) => `Add the area ${quoted(args['title'], 'with no name')}`],
  ['area_rename', (args) => `Rename an area to ${quoted(args['title'], 'a new name')}`],
  ['area_reparent', () => 'Move an area to another place in the tree'],
  ['area_archive', (args) => (args['archived'] === false ? 'Restore an area' : 'Archive an area')],
  [
    'product_work_create',
    (args) => {
      const draft = field(args, 'draft') ?? args;
      const noun = WORK_NOUNS.get(String(field(draft, 'kind'))) ?? 'request';
      const lead = `Create the ${noun} ${quoted(field(draft, 'title'), 'with no title')}`;
      const parts = args['parts'];
      if (!Array.isArray(parts)) return lead;
      const labels = new Map(
        parts.map((part) => [field(part, 'projectId'), quoted(field(part, 'title'), 'part')]),
      );
      const lines = parts.map((part) => {
        const after = field(part, 'after');
        const waits = Array.isArray(after) ? after.flatMap((id) => labels.get(id) ?? []) : [];
        return (
          quoted(field(part, 'title'), 'part') +
          (waits.length > 0 ? ' waits for ' + waits.join(', ') : '')
        );
      });
      return [lead, ...lines].join(' · ');
    },
  ],
  ['product_work_edit', (args) => `Update the request to ${quoted(args['title'], 'a new title')}`],
  ['note_add', () => 'Add a note'],
  [
    'site_file_attach',
    (args) =>
      `Attach ${quoted(args['fileName'], 'a file')} to ${text(args['destination']) ?? 'it'}`,
  ],
  [
    'site_file_detach',
    (args) => `Take ${quoted(args['fileName'], 'a file')} off ${text(args['destination']) ?? 'it'}`,
  ],
  [
    'site_note_add',
    (args) =>
      `Add the note ${quoted(args['text'], 'with no text')} to ${text(args['destination']) ?? 'the request'}`,
  ],
  [
    'site_note_remove',
    (args) => `Remove a note from ${text(args['destination']) ?? 'the request'}`,
  ],
  ['site_request_start', (args) => `Start ${text(args['destination']) ?? 'the request'}`],
  ['site_request_hold', (args) => `Put ${text(args['destination']) ?? 'the request'} on hold`],
  ['site_request_resume', (args) => `Resume ${text(args['destination']) ?? 'the request'}`],
  [
    'site_request_cancel',
    (args) => `Cancel ${text(args['destination']) ?? 'the request'}. This cannot be undone`,
  ],
  [
    'site_request_release',
    (args) => `Release ${text(args['destination']) ?? 'the request'}. This cannot be undone`,
  ],
  ['site_proposal_accept', (args) => `Accept ${text(args['destination']) ?? 'the proposal'}`],
  [
    'site_proposal_decline',
    (args) => `Decline ${text(args['destination']) ?? 'the proposal'}. This cannot be undone`,
  ],
]);

const STATES: ReadonlyMap<string, SiteConversationState> = new Map<string, SiteConversationState>([
  ['started', 'thinking'],
  ['thinking', 'thinking'],
  ['streaming', 'thinking'],
  ['received', 'thinking'],
  ['reopening', 'thinking'],
  ['resumed', 'thinking'],
  ['waiting_owner', 'waiting_for_you'],
  ['idle', 'waiting_for_you'],
  ['paused', 'waiting_for_you'],
  ['error', 'waiting_for_you'],
  ['ended', 'waiting_for_you'],
]);

const OUTCOMES: ReadonlyMap<string, SiteProposalOutcome> = new Map<string, SiteProposalOutcome>([
  ['approved', 'accepted'],
  ['rejected', 'dismissed'],
  ['withdrawn', 'dismissed'],
  ['expired', 'expired'],
  ['failed', 'failed'],
]);

function questionOf(stored: Record<string, unknown>): SiteQuestion | null {
  const id = text(stored['id']);
  const asked = text(stored['question']);
  if (id === null || asked === null) return null;
  const options = Array.isArray(stored['options']) ? (stored['options'] as unknown[]) : [];
  const choices = options.flatMap((option) => {
    const choiceId = text(field(option, 'id'));
    const label = text(field(option, 'label'));
    return choiceId === null || label === null ? [] : [{ id: choiceId, label }];
  });
  return { id, text: asked, choices };
}

function answerOf(stored: {
  questionId: string;
  optionId?: string | undefined;
  text?: string | undefined;
}): SiteAnswer {
  return {
    questionId: stored.questionId,
    ...(stored.optionId !== undefined && { choiceId: stored.optionId }),
    ...(stored.text !== undefined && { text: stored.text }),
  };
}

export function proposalIdOfAct(refId: string): string | null {
  return refId.startsWith(APPROVED_ACT_PREFIX) ? refId.slice(APPROVED_ACT_PREFIX.length) : null;
}

const message: Builder<'owner.text'> = (event) => ({
  type: 'message',
  seq: event.seq,
  at: event.ts,
  id: event.id,
  text: event.text,
  ...(event.clientId !== undefined && { clientId: event.clientId }),
  ...(event.contextLabels !== undefined && { viewing: event.contextLabels }),
});

const answer: Builder<'agent.text'> = (event) => {
  if (event.state === 'streaming') return null;
  const said = withoutCodeBlocks(event.text);
  if (said === '') return null;
  return { type: 'answer', seq: event.seq, at: event.ts, id: event.refId, text: said };
};

type PurposeEvent = Of<'purpose.event'>;
type PurposeBuilder = (event: PurposeEvent) => SiteConversationEvent | null;

const placedAnswer = (event: PurposeEvent, text: string) =>
  ({ type: 'answer', seq: event.seq, at: event.ts, id: event.id, text }) as const;

const comparisonAnswer: PurposeBuilder = (event) => {
  const view = wireframeViewSchema.safeParse(event.payload);
  if (!view.success) return null;
  const { title, surface, why, before, after } = view.data;
  return { ...placedAnswer(event, title), comparison: { title, surface, why, before, after } };
};

const summarisedAnswer: PurposeBuilder = (event) => {
  const upToSeq = field(event.payload, 'upToSeq');
  if (typeof upToSeq !== 'number' || !Number.isInteger(upToSeq) || upToSeq < 0) return null;
  return { ...placedAnswer(event, SUMMARISED_TEXT), summarised: { upToSeq } };
};

const fileAnswer: PurposeBuilder = (event) => {
  const made = siteFilePayloadSchema.safeParse(event.payload);
  if (!made.success) return null;
  const { fileId, fileKey, name, format, version, bytes } = made.data;
  return {
    ...placedAnswer(event, name),
    file: { id: fileId, key: fileKey, name, format, version, bytes },
  };
};

const activityAnswer: PurposeBuilder = (event) => {
  const shown = siteWorkActivitySchema.safeParse(event.payload);
  if (!shown.success) return null;
  return { ...placedAnswer(event, shown.data.title), activity: shown.data };
};

const diagramAnswer: PurposeBuilder = (event) => {
  const shown = siteDiagramSchema.safeParse(event.payload);
  if (!shown.success) return null;
  return { ...placedAnswer(event, shown.data.title), diagram: shown.data };
};

const mockupAnswer: PurposeBuilder = (event) => {
  const shown = siteMockupSchema.safeParse(event.payload);
  if (!shown.success) return null;
  const { fileId, title } = shown.data;
  return { ...placedAnswer(event, title), mockup: { fileId, title } };
};

const imageTurn: PurposeBuilder = (event) => {
  const payload = siteImagePayloadSchema.safeParse(event.payload);
  if (!payload.success) return null;
  return {
    type: 'image',
    seq: event.seq,
    at: event.ts,
    id: event.id,
    fileId: payload.data.fileId,
    label: payload.data.label,
  };
};

const PURPOSE_BUILDERS: ReadonlyMap<string, PurposeBuilder> = new Map([
  [SITE_COMPARISON_EVENT, comparisonAnswer],
  [SITE_SUMMARISED_EVENT, summarisedAnswer],
  [SITE_FILE_EVENT, fileAnswer],
  [SITE_ACTIVITY_EVENT, activityAnswer],
  [SITE_DIAGRAM_EVENT, diagramAnswer],
  [SITE_MOCKUP_EVENT, mockupAnswer],
  [SITE_IMAGE_EVENT, imageTurn],
]);

const purposeEvent: Builder<'purpose.event'> = (event) => {
  if (event.purpose !== ASSIST_PURPOSE) return null;
  return PURPOSE_BUILDERS.get(event.name)?.(event) ?? null;
};

const question: Builder<'agent.questions'> = (event) => {
  if (event.status !== 'asked') return null;
  const questions = event.questions.flatMap((stored) => {
    const built = questionOf(stored);
    return built === null ? [] : [built];
  });
  if (questions.length === 0) return null;
  return { type: 'question', seq: event.seq, at: event.ts, id: event.refId, questions };
};

const answered: Builder<'owner.answer'> = (event) => ({
  type: 'question.answered',
  seq: event.seq,
  at: event.ts,
  id: event.questionBatchId,
  answers: event.answers.map((stored) => answerOf(stored)),
  complete: !event.partial,
});

const proposal: Builder<'approval.requested'> = (event) => {
  const words = PROPOSAL_WORDS.get(event.tool);
  if (words === undefined) return null;
  return {
    type: 'proposal',
    seq: event.seq,
    at: event.ts,
    id: event.requestId,
    summary: words(event.args),
    reason: withoutCodeBlocks(event.reason),
    ...(event.preview !== undefined && {
      before: event.preview.before,
      after: event.preview.after,
    }),
  };
};

const decided: Builder<'approval.decided'> = (event) => {
  const outcome = OUTCOMES.get(event.status);
  if (outcome === undefined) return null;
  return { type: 'proposal.decided', seq: event.seq, at: event.ts, id: event.refId, outcome };
};

const completed: Builder<'act.completed'> = (event) => {
  if (event.undoOf !== undefined) {
    const undone = proposalIdOfAct(event.undoOf);
    if (undone === null) return null;
    return {
      type: 'proposal.decided',
      seq: event.seq,
      at: event.ts,
      id: undone,
      outcome: 'undone',
    };
  }
  const id = proposalIdOfAct(event.refId);
  if (id === null || event.undo === undefined || !PROPOSAL_WORDS.has(event.tool)) return null;
  if (!onSiteList(event.toolset, event.undo.tool)) return null;
  return { type: 'proposal.undoable', seq: event.seq, at: event.ts, id };
};

const status: Builder<'session.status'> = (event) => {
  const state = STATES.get(event.status);
  if (state === undefined) return null;
  return { type: 'state', seq: event.seq, at: event.ts, state };
};

const working: Builder<'tool.started'> = (event) => ({
  type: 'state',
  seq: event.seq,
  at: event.ts,
  state: 'working',
});

const stopped: Builder<'system.note'> = (event) =>
  event.key?.startsWith(TURN_STOPPED_KEY) === true
    ? {
        type: 'answer',
        seq: event.seq,
        at: event.ts,
        id: `stopped-${String(event.seq)}`,
        text: 'Stopped',
        notAnswered: true,
      }
    : null;

const BUILDERS = {
  'owner.text': message,
  'agent.text': answer,
  'agent.questions': question,
  'owner.answer': answered,
  'approval.requested': proposal,
  'approval.decided': decided,
  'act.completed': completed,
  'session.status': status,
  'tool.started': working,
  'purpose.event': purposeEvent,
  'system.note': stopped,
} satisfies { [K in SessionEvent['kind']]?: Builder<K> };

type AnyBuilder = (event: SessionEvent) => SiteConversationEvent | null;

const BUILDER_OF = new Map<string, AnyBuilder>(Object.entries(BUILDERS) as [string, AnyBuilder][]);

export const SITE_EVENT_KINDS: readonly string[] = [...BUILDER_OF.keys()];

function built(event: SessionEvent): SiteConversationEvent | null {
  const builder = BUILDER_OF.get(event.kind);
  if (builder === undefined || event.seq === 0) return null;
  return builder(event);
}

export const SITE_NOT_ANSWERED =
  'The agent could not answer just now. Your message is kept: it goes with the next one you send.';

export function siteEventsOf(stored: readonly SessionEvent[]): SiteConversationEvent[] {
  const out: SiteConversationEvent[] = [];
  let state: SiteConversationState | null = null;
  for (const event of stored) {
    const next = built(event);
    if (next === null) continue;
    if (event.kind === 'session.status' && event.status === 'error') {
      out.push({
        type: 'answer',
        seq: event.seq,
        at: event.ts,
        id: `not-answered-${String(event.seq)}`,
        text: SITE_NOT_ANSWERED,
        notAnswered: true,
      });
    }
    if (next.type === 'state') {
      if (next.state === state) continue;
      state = next.state;
    }
    out.push(next);
  }
  return out;
}

export function siteStateOf(
  stored: readonly SessionEvent[],
  closed: boolean,
): SiteConversationState {
  if (closed) return 'ended';
  const last = siteEventsOf(stored).findLast((event) => event.type === 'state');
  return last?.type === 'state' ? last.state : 'waiting_for_you';
}
