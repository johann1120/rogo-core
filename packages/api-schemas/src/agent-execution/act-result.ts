import { z } from 'zod';

export const actPreviewSchema = z.object({
  before: z.string().max(1_000_000),
  after: z.string().max(1_000_000),
});
export type ActPreview = z.infer<typeof actPreviewSchema>;
export const actUndoSchema = z.object({
  tool: z.string().min(1).max(100),
  args: z.record(z.string(), z.unknown()),
});
export type ActUndo = z.infer<typeof actUndoSchema>;
export const reversibleActResultSchema = z.object({
  result: z.unknown(),
  undo: actUndoSchema,
  preview: actPreviewSchema.optional(),
});
export type ReversibleActResult = z.infer<typeof reversibleActResultSchema>;
export const conversationActSourceSchema = z.object({
  refId: z.string().min(1).max(200),
  seq: z.number().int().positive(),
});
export const conversationCaptureBodySchema = conversationActSourceSchema.extend({
  destinationId: z.string().min(1).max(100),
});
export interface ConversationCaptureDestination {
  id: string;
  label: string;
}

export const ASK_STARTER_PROMPTS = [
  {
    id: 'feature-document',
    label: 'Write the feature document',
    prompt:
      'Write this feature’s document from its notes. Preserve the history, cite the source notes, and show the changes.',
  },
  {
    id: 'split-feature',
    label: 'Split a feature into work items',
    prompt:
      'Help split this feature into work items. Explain the boundaries and draft the work items before asking me to create them.',
  },
  {
    id: 'summarise',
    label: 'Summarise what we heard',
    prompt:
      'Summarise what we heard in this conversation and the subject’s notes, including open questions and decisions.',
  },
  {
    id: 'remaining-work',
    label: 'What is left on this feature?',
    prompt:
      'Explain what is left on this feature using its document, work items, change requests and recently shipped work.',
  },
] as const;

export function expandAskStarter(text: string): string {
  for (const starter of ASK_STARTER_PROMPTS) {
    const command = `/${starter.id}`;
    if (text === command) return starter.prompt;
    if (text.startsWith(`${command} `) || text.startsWith(`${command}\n`))
      return `${starter.prompt}\n\n${text.slice(command.length).trim()}`;
  }
  return text;
}
