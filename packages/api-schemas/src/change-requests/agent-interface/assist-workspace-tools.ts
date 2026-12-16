import { z } from 'zod';

const changeRequestId = z.uuid();

// A hotfix edit: a file's complete content, or (model-step-tools 7.1) an exact replacement in it —
// `old` found once, or `all` its occurrences — applied all or none with the call's other edits.
export const askWorkspaceEditSchema = z.union([
  z.object({
    path: z.string().min(1).max(300),
    content: z.string().max(200_000),
  }),
  z.object({
    path: z.string().min(1).max(300),
    old: z.string().min(1).max(20_000),
    new: z.string().max(20_000),
    all: z.boolean().optional(),
  }),
]);
export type AskWorkspaceEdit = z.infer<typeof askWorkspaceEditSchema>;

export const crRunCheckInputSchema = z
  .object({
    changeRequestId,
    script: z
      .string()
      .regex(/^[A-Za-z0-9_:-]+$/)
      .max(100)
      .optional(),
    specPath: z.string().min(1).max(300).optional(),
    edits: z.array(askWorkspaceEditSchema).max(10).default([]),
    timeoutMs: z.number().int().min(100).max(120_000).default(30_000),
  })
  .superRefine((value, context) => {
    if ((value.script === undefined) === (value.specPath === undefined)) {
      context.addIssue({ code: 'custom', message: 'Name one repository script or one spec path.' });
    }
  });

export const crHotfixInputSchema = z
  .object({
    changeRequestId,
    operation: z.enum(['edit', 'commit', 'push', 'open_pr']),
    edits: z.array(askWorkspaceEditSchema).max(10).default([]),
    message: z.string().min(1).max(2000).optional(),
    title: z.string().min(1).max(200).optional(),
    body: z.string().max(20_000).optional(),
    reason: z.string().min(1).max(4000),
  })
  .superRefine((value, context) => {
    if (value.operation === 'edit' && value.edits.length === 0)
      context.addIssue({ code: 'custom', message: 'An edit needs at least one file.' });
    if (value.operation === 'commit' && value.message === undefined)
      context.addIssue({ code: 'custom', message: 'A commit needs its message.' });
    if (value.operation === 'open_pr' && value.title === undefined)
      context.addIssue({ code: 'custom', message: 'A pull request needs its title.' });
    if (value.operation !== 'edit' && value.edits.length > 0)
      context.addIssue({ code: 'custom', message: 'Only edit may change files.' });
  });

export const CR_ASSIST_WORKSPACE_TOOL_INPUTS = {
  cr_run_check: crRunCheckInputSchema,
  cr_hotfix: crHotfixInputSchema,
} as const;
export type CrAssistWorkspaceToolName = keyof typeof CR_ASSIST_WORKSPACE_TOOL_INPUTS;
export type CrRunCheckInput = z.infer<typeof crRunCheckInputSchema>;
export type CrHotfixInput = z.infer<typeof crHotfixInputSchema>;
