// The analyst's tools (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "The tools"), the contract `cr_intake@1`'s on both paths: served
// as the MCP server `rogo_cr_intake` in a hosted session and to the headless
// runner otherwise, so the gate, the repair, the submit count and the audit
// facts are the same on both.
//
// Each tool writes the intake's store and says what it did in the session:
// `update_proposal` keeps a new version and emits `deliverable.drafted`;
// `ask_owner` keeps a batch, emits `agent.questions` and waits for the
// answers; `record_decision` keeps decisions; `record_owner_shape` keeps the
// shape the owner asked for in their words (`D-shape`,
// _plans/intake-reruns-and-ask-about-intake.md 3.5); `submit_proposal` — reached only
// once the gate (composed by the engine from `contract.gate`) has accepted the
// payload — keeps the version as submitted. The engine's crash-proof draft
// (tool-call log, rejections, the submission) goes through the run's sink.

import {
  askIntakeOwnerSchema,
  type IntakeQuestionInput,
  type Proposal,
  proposalDraftSchema,
  proposalSchema,
  type RecordDecisionInput,
  recordDecisionSchema,
  type SubmitRejection,
} from '@rogo/api-schemas';
import { collapseWhitespace, truncate } from '@rogo/api-schemas/primitives';
import type { ZodType } from 'zod';
import { z } from 'zod';
import type {
  SessionToolContext,
  SessionToolDefinition,
} from '../../../agent-execution/core/ports/session-tools.js';
import { buildSubmitTool } from '../structured-contract/build-config.js';
import { acceptedSubmitCount } from '../structured-contract/gate-defect.js';
import type { ContractSessionConfig, FeatureToolsInput } from '../structured-contract/index.js';
import { DraftState } from '../structured-contract/index.js';
import { withNeeds } from './needs.js';
import { getIntakeStore, type IIntakeStore } from './ports/IntakeStore.port.js';
import { changedParts } from './proposal-diff.js';
import { judgeQuestions } from './question-judge.js';
import {
  advertisedProposalDraftSchema,
  advertisedProposalSchema,
  notesSchemaOf,
  numberProposalCriteria,
} from './server-filled.js';
import { OWNER_SHAPES, SHAPE_DECISION_ID, shapeDecision } from './shape.js';

export const CR_INTAKE_CONTRACT_ID = 'cr_intake@1';
export const CR_INTAKE_SERVER = 'rogo_cr_intake';
export const UPDATE_PROPOSAL = 'update_proposal';
export const ASK_OWNER = 'ask_owner';
export const RECORD_DECISION = 'record_decision';
export const RECORD_OWNER_SHAPE = 'record_owner_shape';
export const SUBMIT_PROPOSAL = 'submit_proposal';

// What the person's "Skip these questions" leaves as each answer: the tool
// tells the analyst the batch was skipped, with the person's words. The base
// conversation's skip words (_plans/mvp-rework/03-move-chats-onto-base.md, 1.1):
// a skip answers every open question `Skipped: <the words>`.
export const SKIPPED_ANSWER_PREFIX = 'Skipped: ';

// The step parameter a headless pass carries the owner revision it read in, for the submit to
// record (_plans/intake-reruns-and-ask-about-intake.md, 1.7). Set by the run, never by a caller; a
// hosted session carries none and submits unguarded.
export const CONSUMED_REVISION_PARAMETER = 'intakeOwnerRevision';

function consumedRevisionOf(input: FeatureToolsInput): number | undefined {
  // eslint-disable-next-line security/detect-object-injection -- a fixed key of this module
  const value = input.stepParameters[CONSUMED_REVISION_PARAMETER];
  return typeof value === 'number' ? value : undefined;
}

// The engine's draft, plus what the gate reads live: the questions asked and
// the decisions recorded in this run (the store holds the earlier ones).
export class IntakeDraftState extends DraftState<Proposal> {
  readonly askedQuestionIds = new Set<string>();
  readonly recordedDecisionIds = new Set<string>();

  constructor() {
    super(CR_INTAKE_CONTRACT_ID);
  }

  override recordRejection(rejection: SubmitRejection): void {
    super.recordRejection({
      ...rejection,
      acceptedSubmitsBefore: acceptedSubmitCount(this, SUBMIT_PROPOSAL),
    });
  }

  refusedSubmits(): number {
    const accepted = acceptedSubmitCount(this, SUBMIT_PROPOSAL);
    return this.rejections().filter((entry) => (entry.acceptedSubmitsBefore ?? 0) === accepted)
      .length;
  }
}

export function buildIntakeTools(input: FeatureToolsInput): ContractSessionConfig<Proposal> {
  const state = new IntakeDraftState();
  const intakeId = input.owner.id;
  const persistDraft = (): Promise<void> => input.mergeDraft(state.draftPatch());

  const tools: SessionToolDefinition[] = [
    updateProposalTool(intakeId, state, persistDraft, notesSchemaOf(input)),
    askOwnerTool(intakeId, state, persistDraft),
    recordDecisionTool(intakeId, state, persistDraft),
    recordOwnerShapeTool(intakeId, state, input, persistDraft),
    submitProposalTool(intakeId, state, input),
  ];
  return { sessionTools: { serverName: CR_INTAKE_SERVER, tools }, state };
}

function store(): IIntakeStore {
  return getIntakeStore();
}

function updateProposalTool(
  intakeId: string,
  state: IntakeDraftState,
  persistDraft: () => Promise<void>,
  notes: ZodType,
): SessionToolDefinition {
  return {
    name: UPDATE_PROPOSAL,
    description:
      'Post your current draft of the proposal — the verdict, the work item as understood, the change requests, the decisions, and for an Epic its plan. Post a first draft as soon as you have read the code, and a new one after every batch of answers, comment or message. Every field is optional: send what you have. It is not checked; submit_proposal is.',
    // No criterion ids, the kind's own notes (model-step-tools 2.2); Rogo numbers the criteria.
    inputSchema: advertisedProposalDraftSchema(notes).shape,
    handler: async (raw, ctx) => {
      const parsed = proposalDraftSchema.safeParse(numberProposalCriteria(raw));
      if (!parsed.success) {
        throw new Error(`${UPDATE_PROPOSAL} input invalid: ${parsed.error.message}`);
      }
      state.recordToolCall(UPDATE_PROPOSAL, raw);
      const previous = await store().latestProposal(intakeId);
      const changed = changedParts(previous?.proposal, parsed.data);
      const { version } = await store().addProposal(intakeId, {
        proposal: parsed.data,
        changed,
        submitted: false,
      });
      await store().setStatus(intakeId, 'drafting', { from: ['reading', 'submitted'] });
      await persistDraft();
      ctx.emitEvent({
        kind: 'deliverable.drafted',
        actor: 'agent',
        refId: `proposal-v${String(version)}`,
        deliverableType: 'cr_intake_proposal',
        version,
        changed,
      });
      return { version, changed };
    },
  };
}

function askOwnerTool(
  intakeId: string,
  state: IntakeDraftState,
  persistDraft: () => Promise<void>,
): SessionToolDefinition {
  return {
    name: ASK_OWNER,
    description:
      'Ask the product owner what only they can settle, in plain product words: one batch of as few questions as needed (at most 5), each with why it matters, what it affects, and 2–4 options with one recommended and its reason. Never anything technical (files, functions, data, APIs, libraries, architecture, code paths): leave technical choices to the architect. Never the shape (Request or Epic, how many change requests): decide that yourself and record it as a decision. Waits for the answers.',
    inputSchema: askIntakeOwnerSchema.shape,
    handler: async (raw, ctx) => {
      const parsed = askIntakeOwnerSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(`${ASK_OWNER} input invalid: ${parsed.error.message}`);
      }
      const asked = await store().questions(intakeId);
      const decided = await store().decisions(intakeId);
      const refusal = judgeQuestions(parsed.data.questions, {
        answered: asked.filter((q) => q.answer !== null),
        decided,
      });
      if (refusal !== null) throw new Error(refusal);

      state.recordToolCall(ASK_OWNER, raw);
      const batch = asked.reduce((max, q) => Math.max(max, q.batch), 0) + 1;
      const numbered = parsed.data.questions.map((question, i) => ({
        id: `Q${String(asked.length + i + 1)}`,
        batch,
        ...question,
      }));
      await store().upsertQuestions(
        intakeId,
        numbered.map((q) => ({
          id: q.id,
          batch,
          question: q.question,
          why: q.why,
          affects: q.affects,
          location: q.location ?? null,
          options: q.options,
          ...(q.level === undefined ? {} : { level: q.level, levelSetBy: 'analyst' }),
          // The session hands the answers back to this call.
          callId: ctx.callId,
        })),
      );
      for (const q of numbered) state.askedQuestionIds.add(q.id);
      await store().setStatus(intakeId, 'asking');
      await persistDraft();
      ctx.emitEvent({
        kind: 'agent.questions',
        actor: 'agent',
        refId: ctx.callId,
        questions: numbered.map((q) => questionEventShape(q)),
        status: 'asked',
      });
      return await waitForAnswers(intakeId, numbered, ctx);
    },
  };
}

// What the tool returns: the answers in words, the person's messages since
// the batch was asked, or — when the session pauses while it waits — that it
// is pausing, not a request to ask again.
async function waitForAnswers(
  intakeId: string,
  batch: (IntakeQuestionInput & { id: string })[],
  ctx: SessionToolContext,
): Promise<Record<string, unknown>> {
  const outcome = await ctx.awaitOwnerAnswer(
    ctx.callId,
    batch.map((q) => q.id),
  );
  if (outcome.pending) {
    return {
      pausing: true,
      note: 'The session is pausing while the person answers. Their answers reach you as your next message when it resumes — do not ask again.',
    };
  }
  await store().setStatus(intakeId, 'drafting', { from: ['asking'] });
  const skipped = outcome.answers.find((a) => a.text?.startsWith(SKIPPED_ANSWER_PREFIX));
  if (skipped?.text !== undefined) {
    return {
      skipped: true,
      message: skipped.text.slice(SKIPPED_ANSWER_PREFIX.length),
      note: 'The person skipped these questions. Record what you assume for each as a decision with source default, update the draft, and go on.',
    };
  }
  return {
    answers: outcome.answers.map((answer) => {
      const question = batch.find((q) => q.id === answer.questionId);
      const option = question?.options.find((o) => o.id === answer.optionId);
      return {
        questionId: answer.questionId,
        question: question?.question,
        answer: option === undefined ? answer.text : optionWords(option.label, answer.text),
      };
    }),
    note: 'Record each answer as a decision with source owner, update the draft, and go on.',
  };
}

function questionEventShape(q: IntakeQuestionInput & { id: string }): Record<string, unknown> {
  const recommended = q.options.find((o) => o.recommended === true);
  return {
    id: q.id,
    question: q.question,
    context: q.why,
    affects: q.affects,
    ...(q.location !== undefined && { location: q.location }),
    options: q.options.map((o) => ({
      id: o.id,
      label: o.label,
      detail: o.detail,
      ...(o.recommended === true && { recommended: true, reason: o.reason }),
    })),
    ...(recommended !== undefined && { suggested: recommended.id }),
  };
}

const recordDecisionsSchema = z.object({
  decisions: z.array(recordDecisionSchema).min(1).max(20),
});

function recordDecisionTool(
  intakeId: string,
  state: IntakeDraftState,
  persistDraft: () => Promise<void>,
): SessionToolDefinition {
  return {
    name: RECORD_DECISION,
    description:
      'Record what was decided, one or a batch: the decision, what was chosen, why, and where the answer came from (owner, code, default, carried). Every assumption you make is a decision with source default — the person sees each one and can challenge it.',
    inputSchema: recordDecisionsSchema.shape,
    handler: async (raw, ctx) => {
      const parsed = recordDecisionsSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(`${RECORD_DECISION} input invalid: ${parsed.error.message}`);
      }
      const decisions: RecordDecisionInput[] = parsed.data.decisions;
      // The owner's shape is theirs: written by their act, or quoted from their words.
      if (decisions.some((d) => d.id === SHAPE_DECISION_ID)) {
        throw new Error(
          `${SHAPE_DECISION_ID} is the owner's shape: ${RECORD_DECISION} never writes it. When the owner said which shape they want, record it with ${RECORD_OWNER_SHAPE}, quoting their words.`,
        );
      }
      state.recordToolCall(RECORD_DECISION, raw);
      await store().upsertDecisions(
        intakeId,
        decisions.map((d) => ({
          id: d.id,
          decision: d.decision,
          chosen: d.chosen,
          reason: d.reason,
          source: d.source,
          questionId: d.questionId ?? null,
          location: d.location ?? null,
        })),
      );
      for (const d of decisions) state.recordedDecisionIds.add(d.id);
      await store().setStatus(intakeId, 'drafting', { from: ['submitted'] });
      await persistDraft();
      const all = await store().decisions(intakeId);
      const total = all.length;
      for (const decision of decisions) {
        ctx.emitEvent({
          kind: 'decision.recorded',
          actor: 'agent',
          refId: decision.id,
          decision: decision as unknown as Record<string, unknown>,
          total,
        });
      }
      return { recorded: decisions.map((d) => d.id), total };
    },
  };
}

const recordOwnerShapeSchema = z.object({
  shape: z
    .enum(OWNER_SHAPES)
    .describe('one: keep it as one change request. epic: it goes on as an Epic.'),
  quote: z
    .string()
    .trim()
    .min(3)
    .max(400)
    .describe(
      'The owner’s own words that say it, copied exactly from one of their messages, comments or answers.',
    ),
});

// The owner said which shape they want in a write (3.5, decision 2): recorded as `D-shape`, source
// `owner`, with the owner revision it was based on. The quote must be in one of their writes, word
// for word; a submit after they wrote again is refused until it is recorded again.
function recordOwnerShapeTool(
  intakeId: string,
  state: IntakeDraftState,
  input: FeatureToolsInput,
  persistDraft: () => Promise<void>,
): SessionToolDefinition {
  return {
    name: RECORD_OWNER_SHAPE,
    description:
      'Record the shape the owner asked for — one change request, or an Epic — when they said it in a message, a comment or an answer. Quote their words exactly. Their shape binds your verdict: one means proceed with one change request, epic means needs_epic. Only for what the owner said: your own view of the shape is the verdict, a suggestion.',
    inputSchema: recordOwnerShapeSchema.shape,
    handler: async (raw, ctx) => {
      const parsed = recordOwnerShapeSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(`${RECORD_OWNER_SHAPE} input invalid: ${parsed.error.message}`);
      }
      const { shape, quote } = parsed.data;
      const intake = await store().get(intakeId);
      if (intake === null) throw new Error(`intake ${intakeId} not found`);
      if (!(await ownerWrote(intakeId, quote))) {
        throw new Error(
          `"${quote}" is not in anything the owner wrote in this intake. Quote their words exactly, from one message, comment or answer; when they did not say which shape they want, the shape is your verdict's to suggest.`,
        );
      }
      state.recordToolCall(RECORD_OWNER_SHAPE, raw);
      const decision = shapeDecision(
        shape,
        'owner',
        truncate(`The owner wrote: "${quote}"`, 400),
        consumedRevisionOf(input) ?? intake.ownerRevision,
      );
      await store().upsertDecisions(intakeId, [decision]);
      state.recordedDecisionIds.add(SHAPE_DECISION_ID);
      await store().setStatus(intakeId, 'drafting', { from: ['submitted'] });
      await persistDraft();
      const all = await store().decisions(intakeId);
      ctx.emitEvent({
        kind: 'decision.recorded',
        actor: 'agent',
        refId: SHAPE_DECISION_ID,
        decision: decision as unknown as Record<string, unknown>,
        total: all.length,
      });
      return {
        recorded: SHAPE_DECISION_ID,
        shape,
        note: `Keep ${SHAPE_DECISION_ID} in the proposal's decisions, and answer ${shape === 'one' ? 'proceed with one change request' : 'needs_epic'}.`,
      };
    },
  };
}

// Whether the words are in one of the owner's writes: a message, comment or skip, or an answer in
// their own words. Spacing is not the owner's words, so it is compared collapsed.
async function ownerWrote(intakeId: string, quote: string): Promise<boolean> {
  const words = collapseWhitespace(quote);
  const comments = await store().comments(intakeId);
  const questions = await store().questions(intakeId);
  const texts = [
    ...comments.map((c) => c.text),
    ...questions.flatMap((q) =>
      [q.answer, ...q.history.map((h) => h.answer)].flatMap((a) =>
        a !== null && 'text' in a ? [a.text] : [],
      ),
    ),
  ];
  return texts.some((text) => collapseWhitespace(text).includes(words));
}

// The engine wraps this with the gate (schema, `normalise`, the contract's
// rules): the handler runs only for a proposal the gate accepted.
function submitProposalTool(
  intakeId: string,
  state: IntakeDraftState,
  input: FeatureToolsInput,
): SessionToolDefinition {
  const base = buildSubmitTool<Proposal>({
    contract: { schema: proposalSchema, submitTool: SUBMIT_PROPOSAL },
    description:
      'Submit the proposal for the person to approve. The deliverable is THIS call. Submit when nothing blocking is open; the gate returns every finding at once if something is missing.',
    // Less what `normalise` fills, with the kind's own notes (model-step-tools 2.2).
    inputSchemaShape: advertisedProposalSchema(notesSchemaOf(input)).shape,
    state,
    mergeDraft: input.mergeDraft,
  });
  return {
    ...base,
    handler: async (raw, ctx) => {
      const result = await base.handler(raw, ctx);
      const accepted = state.submitted();
      if (accepted === undefined) return result;
      const intake = await store().get(intakeId);
      if (intake === null) throw new Error(`intake ${intakeId} not found`);
      const proposal = withNeeds(intake, accepted);
      const previous = await store().latestProposal(intakeId);
      const changed = changedParts(previous?.proposal, proposal);
      const consumedRevision = consumedRevisionOf(input);
      const { version } = await store().addProposal(intakeId, {
        proposal,
        changed,
        submitted: true,
        verdict: proposal.verdict.outcome,
        ...(consumedRevision !== undefined && { consumedRevision }),
      });
      ctx.emitEvent({
        kind: 'deliverable.submitted',
        actor: 'agent',
        refId: `proposal-v${String(version)}`,
        deliverableType: 'cr_intake_proposal',
        version,
      });
      return {
        submitted: true,
        version,
        note: 'The person is reviewing. Stay idle; what they write reaches you as your next message. A question needs only a reply: this version stays theirs to approve. Once you record a decision or post a draft, they cannot approve until you submit again.',
      };
    },
  };
}

// An option's label, with the person's own words when they added some.
function optionWords(label: string, text: string | undefined): string {
  return text === undefined ? label : `${label} — ${text}`;
}
