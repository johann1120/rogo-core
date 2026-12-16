// The rogo_assessment dialogue tools (request-intake design §5): ask_owner and
// record_decision, with the rules-only question judge (§5.1). The
// `request_intake@1` contract hosts them beside its submit tool.
//
// Crash-proof rule: every structured mutation is upserted into
// ActivityRecord.outputData the moment it happens — the gate and any restart
// rebuild from that draft, never from memory alone.

import type { AskOwnerQuestion, RecordDecisionInput } from '@rogo/api-schemas';
import { askOwnerSchema, recordDecisionSchema } from '@rogo/api-schemas';
import { z } from 'zod';

import type { SessionToolDefinition } from '../../../../agent-execution/core/ports/AgentSessionRunner.port.js';
import { isGrounded, normalise } from '../../human-loop/asks/ask-rules.js';

import type { AssessmentSessionState } from './state.js';

export const ASSESSMENT_SERVER_NAME = 'rogo_assessment';
export const ASK_OWNER_WIRE = `mcp__${ASSESSMENT_SERVER_NAME}__ask_owner`;
export const RECORD_DECISION_WIRE = `mcp__${ASSESSMENT_SERVER_NAME}__record_decision`;

// ── Question judge (rules-only, §5.1) ──────────────────────────────────────

export interface JudgeVerdict {
  surviving: AskOwnerQuestion[];
  droppedDuplicates: string[];
}

// (c)-violations reject the WHOLE call with a corrective error; duplicates
// are dropped; a missing suggested default is also a whole-call rejection
// (the prompt demands one — rejection lets Claude self-repair losslessly,
// where a silent drop would lose the question).
export function judgeQuestions(
  questions: AskOwnerQuestion[],
  state: AssessmentSessionState,
): JudgeVerdict {
  const ungrounded = questions.filter((q) => !isGrounded(q));
  if (ungrounded.length > 0) {
    throw new Error(
      `Every question needs grounding: add a \`location\` (file:line or path) or \`context\` to ${ungrounded
        .map((q) => q.id)
        .join(', ')} and call ask_owner again.`,
    );
  }
  const missingDefault = questions.filter((q) => q.suggested === undefined);
  if (missingDefault.length > 0) {
    throw new Error(
      `Every question ships a suggested default. Add \`suggested\` to ${missingDefault
        .map((q) => q.id)
        .join(', ')} and call ask_owner again.`,
    );
  }

  const surviving: AskOwnerQuestion[] = [];
  const droppedDuplicates: string[] = [];
  // Only ANSWERED questions are duplicates. This used to match on everything
  // ever asked, which quietly made an unanswered question unaskable forever:
  // the owner walks away from a batch (or the session is reclaimed mid-wait),
  // and from then on every attempt to put those questions again came back
  // "duplicates — do not re-ask them". The agent, with no channel left to
  // reach the owner, gives up: "the clarification isn't coming through the
  // owner channel". That is the opposite of what the guard is for — it exists
  // to stop the agent re-litigating what the owner already SETTLED, not to
  // stop it asking again for something it never got.
  const answeredText = new Set(
    state
      .askedQuestions()
      .filter((q) => q.answered)
      .map((q) => normalise(q.question)),
  );
  // Within ONE batch, the same question twice is still a duplicate — that is
  // the agent drip-asking, which the guard should catch regardless.
  const batchText = new Set<string>();
  for (const question of questions) {
    const text = normalise(question.question);
    const isDuplicate =
      state.hasAnsweredQuestion(question.id) ||
      state.hasDecision(question.id) ||
      answeredText.has(text) ||
      batchText.has(text);
    if (isDuplicate) {
      droppedDuplicates.push(question.id);
    } else {
      surviving.push(question);
      batchText.add(text);
    }
  }
  return { surviving, droppedDuplicates };
}

// ── Tool definitions ───────────────────────────────────────────────────────

// `record_decision`'s input: a batch (`decisions`) or one decision's own
// fields, the form every run before pipeline-efficiency #17 used. CR-3's
// intake spent 10 calls in 5 requests recording decisions one at a time; a
// batch is one call. Registered as ONE object shape (a tool's input schema is
// a shape, not a union), so every field is optional here and the handler
// holds the call to exactly one of the two forms, as corrective text.
const RECORD_DECISION_BATCH_MAX = 30;
const recordDecisionInputShape = {
  decisions: z
    .array(recordDecisionSchema)
    .min(1)
    .max(RECORD_DECISION_BATCH_MAX)
    .optional()
    .describe(
      'Every decision you have resolved, in one call. Each entry has the fields a single ' +
        'decision has.',
    ),
  ...recordDecisionSchema.partial().shape,
};

function parseRecordDecision(raw: Record<string, unknown>): {
  decisions: RecordDecisionInput[];
  batch: boolean;
} {
  if (raw['decisions'] === undefined) {
    const one = recordDecisionSchema.safeParse(raw);
    if (!one.success) {
      throw new Error(
        `record_decision input invalid: ${one.error.message}. Send \`decisions: [...]\` with one entry per decision, or one decision's fields.`,
      );
    }
    return { decisions: [one.data], batch: false };
  }
  const stray = Object.entries(raw)
    .filter(([key, value]) => key !== 'decisions' && value !== undefined)
    .map(([key]) => key);
  if (stray.length > 0) {
    throw new Error(
      `record_decision: send either \`decisions: [...]\` or one decision's fields, not both — ${stray.join(', ')} sit beside decisions. Move them into an entry of decisions.`,
    );
  }
  const many = z
    .array(recordDecisionSchema)
    .min(1)
    .max(RECORD_DECISION_BATCH_MAX)
    .safeParse(raw['decisions']);
  if (!many.success) {
    throw new Error(`record_decision input invalid: ${many.error.message}`);
  }
  return { decisions: many.data, batch: true };
}

// The two DIALOGUE tools of the assessment (§5.1–5.2), which the
// request-intake CONTRACT hosts (architecture-review Phase 12).
export function buildAssessmentDialogueTools(
  state: AssessmentSessionState,
  persistDraft: () => Promise<void>,
): SessionToolDefinition[] {
  const askOwner: SessionToolDefinition = {
    name: 'ask_owner',
    description:
      'Ask the change-request owner the FULL batch of questions you have right now (never drip them across calls) and wait for the answers. Each question must carry grounding (location or context) and a suggested default.',
    inputSchema: askOwnerSchema.shape,
    handler: async (raw, ctx) => {
      const parsed = askOwnerSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(`ask_owner input invalid: ${parsed.error.message}`);
      }
      const { surviving, droppedDuplicates } = judgeQuestions(parsed.data.questions, state);
      if (surviving.length === 0) {
        return {
          answers: [],
          note: `All questions were duplicates of questions the owner already answered, or of recorded decisions (${droppedDuplicates.join(', ')}). Do not re-ask them.`,
        };
      }
      // Persist the asked set BEFORE the wait — a crash between ask and
      // answer must lose nothing (§5.2).
      for (const question of surviving) state.recordAsked(question);
      await persistDraft();

      ctx.emitEvent({
        kind: 'agent.questions',
        actor: 'agent',
        refId: ctx.callId,
        questions: surviving as unknown as Record<string, unknown>[],
        status: 'asked',
      });
      const result = await ctx.awaitOwnerAnswer(
        ctx.callId,
        surviving.map((q) => q.id),
      );
      if (result.pending) {
        // The session closed while the owner was answering. Nothing is marked
        // answered; the model is told which ids are outstanding and, on
        // resume, asks again — the answers are read from the ticket then.
        return {
          pending: true,
          questionIds: result.questionIds,
          note: 'The session was interrupted before the owner answered these questions. Ask them again when the session resumes.',
        };
      }
      for (const answer of result.answers) state.markAnswered(answer.questionId);
      await persistDraft();
      return {
        answers: result.answers,
        ...(droppedDuplicates.length > 0 && { droppedDuplicates }),
      };
    },
  };

  const recordDecision: SessionToolDefinition = {
    name: 'record_decision',
    description:
      'Record resolved decisions (owner-answered, code-answered, or an accepted suggested default). Record every decision you have resolved in ONE call: `decisions: [...]`. One decision may also be sent as its own fields.',
    inputSchema: recordDecisionInputShape,
    handler: async (raw, ctx) => {
      const { decisions, batch } = parseRecordDecision(raw);
      for (const decision of decisions) {
        state.recordDecision(decision);
        if (decision.questionId !== undefined) state.markAnswered(decision.questionId);
      }
      // One durable write for the whole batch, before any event says so.
      await persistDraft();
      const total = state.decisions().length;
      for (const decision of decisions) {
        ctx.emitEvent({
          kind: 'decision.recorded',
          actor: 'agent',
          refId: decision.id,
          decision: decision as unknown as Record<string, unknown>,
          total,
        });
      }
      return batch
        ? { recorded: true, ids: decisions.map((d) => d.id), total }
        : { recorded: true, total };
    },
  };

  return [askOwner, recordDecision];
}
