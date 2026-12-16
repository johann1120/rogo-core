import { z } from 'zod';

export const forwardedChoiceSchema = z.object({
  id: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(200),
  detail: z.string().trim().max(400).default(''),
});

export const forwardQuestionBodySchema = z.object({
  text: z.string().trim().min(1).max(1000),
  why: z.string().trim().max(1000).optional(),
  choices: z.array(forwardedChoiceSchema).max(6).default([]),
});
export type ForwardQuestionBody = z.infer<typeof forwardQuestionBodySchema>;

export interface ForwardedQuestionView {
  id: string;
  workItemId: string;
  text: string;
  why: string | null;
  choices: { id: string; label: string; detail: string }[];
  forwardedBy: string;
  forwardedAt: string;
  answer: { choiceId: string } | { text: string } | null;
  answeredBy: string | null;
  answeredByName: string | null;
  answeredAt: string | null;
}
