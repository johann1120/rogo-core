// The Run Analysis Service's routes (_plans/cr-retro/run-analysis-service.md, 7.3, 8.1): a
// question about a CR's run and its answer, for a person or a System; a conversation about runs,
// for a person.

import { z } from 'zod';

// Which of a CR's records a question reads: its final record, a snapshot taken now, or the latest
// it has (the final one, else the newest snapshot).
export const runRecordChoiceSchema = z.enum(['final', 'now', 'latest']);

export const runCrParamSchema = z.object({ crId: z.uuid() });
export const runAnalysisParamSchema = z.object({ analysisId: z.uuid() });
export const runConversationParamSchema = z.object({ conversationId: z.uuid() });

export const askRunQuestionBodySchema = z
  .object({
    // A System names its own customer, as on every route it may call.
    customerId: z.uuid().optional(),
    question: z.string().trim().min(1).max(4000),
    as: runRecordChoiceSchema.default('latest'),
    // An analysis kind other than a free question (a retrospective type registers its own).
    kind: z.string().max(80).optional(),
  })
  .strict();
export type AskRunQuestionBody = z.infer<typeof askRunQuestionBodySchema>;

export const runAnalysisStateSchema = z.enum([
  'queued',
  'running',
  'answered',
  'failed',
  'unavailable',
]);

export const runAnalysisSchema = z.object({
  id: z.string(),
  state: runAnalysisStateSchema,
  analyst: z.enum(['rules', 'model']),
  kind: z.string().nullable(),
  question: z.string().nullable(),
  answerText: z.string().nullable(),
  answer: z.record(z.string(), z.unknown()).nullable(),
  evidence: z.array(z.unknown()).nullable(),
  error: z.string().nullable(),
  changeRequestId: z.string().nullable(),
  conversationId: z.string().nullable(),
  recordIds: z.array(z.string()),
  model: z.string().nullable(),
  harness: z.string().nullable(),
  costUsd: z.number().nullable(),
  durationMs: z.number().nullable(),
  createdAt: z.string(),
  endedAt: z.string().nullable(),
});
export type RunAnalysisWire = z.infer<typeof runAnalysisSchema>;

export const openRunConversationBodySchema = z
  .object({
    primer: z.string().trim().max(4000).optional(),
    as: runRecordChoiceSchema.default('latest'),
  })
  .strict();
export type OpenRunConversationBody = z.infer<typeof openRunConversationBodySchema>;

export const tellRunConversationBodySchema = z
  .object({ question: z.string().trim().min(1).max(4000) })
  .strict();
export type TellRunConversationBody = z.infer<typeof tellRunConversationBodySchema>;

export const runConversationSchema = z.object({
  id: z.string(),
  sessionKey: z.string(),
  state: z.enum(['open', 'closed']),
  changeRequestId: z.string().nullable(),
  recordIds: z.array(z.string()),
  primer: z.string().nullable(),
  createdAt: z.string(),
  closedAt: z.string().nullable(),
});
export type RunConversationWire = z.infer<typeof runConversationSchema>;
