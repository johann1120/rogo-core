import { z } from 'zod';

export const DEVELOPMENT_STATUSES = [
  'Queued',
  'Designing',
  'Building',
  'In review',
  'Waiting on someone',
  'Done',
  'Canceled',
] as const;
export type DevelopmentStatus = (typeof DEVELOPMENT_STATUSES)[number];

const boardId = z.string().trim().regex(/^\d+$/, 'A board id is digits');
const boardItemId = z.string().trim().regex(/^\d+$/, 'An item id is digits');
const boardColumnId = z.string().trim().min(1).max(100);
const projectLabel = z.string().trim().min(1).max(100);

export const ticketBoardColumnsSchema = z.strictObject({
  ticketStatus: boardColumnId,
  ticketDevelopment: boardColumnId,
  ticketModules: boardColumnId,
  ticketType: boardColumnId.optional(),
  ticketParent: boardColumnId.optional(),
  ticketDetail: boardColumnId,
  ticketProduct: boardColumnId,
  ticketSeverity: boardColumnId,
  devParent: boardColumnId,
  devDescription: boardColumnId,
  devProduct: boardColumnId,
  devOwner: boardColumnId,
  devStatus: boardColumnId,
  devModules: boardColumnId,
  devType: boardColumnId,
  devTickets: boardColumnId,
});

export const ticketBoardTriageLabelsSchema = z
  .strictObject({
    untriaged: z
      .array(projectLabel)
      .length(1)
      .refine((labels) => labels[0] === 'Not Started', 'Use Not Started'),
    triaged: projectLabel,
    duplicate: projectLabel,
    done: projectLabel,
    failed: projectLabel.optional(),
  })
  .refine(({ untriaged, triaged, duplicate, done, failed }) => {
    const labels = [...untriaged, triaged, duplicate, done, ...(failed ? [failed] : [])];
    return new Set(labels).size === labels.length;
  }, 'Status labels must be distinct');

export const ticketBoardStatusLabelsSchema = z.partialRecord(
  z.enum(DEVELOPMENT_STATUSES),
  projectLabel,
);
const token = z.string().trim().min(1).max(4000);
const pair = { ticketsBoardId: boardId, developmentBoardId: boardId };
export const ticketBoardConnectInputSchema = z
  .strictObject({
    customerId: z.uuid(),
    ...pair,
    token: token.optional(),
    systemId: z.uuid(),
    columns: ticketBoardColumnsSchema,
    newWorkGroupId: boardColumnId,
    triageLabels: ticketBoardTriageLabelsSchema,
    statusLabels: ticketBoardStatusLabelsSchema,
    closedLabels: z.array(projectLabel).max(50),
    mirrorWork: z.boolean().default(false),
    enabled: z.boolean().default(true),
  })
  .refine((input) => input.ticketsBoardId !== input.developmentBoardId, 'Use two different boards');
export type TicketBoardConnectInput = z.infer<typeof ticketBoardConnectInputSchema>;

const connectionId = z.uuid();
export const ticketBoardPreviewInputSchema = z.strictObject({
  connectionId,
  ticketId: boardItemId,
});
export type TicketBoardPreviewInput = z.infer<typeof ticketBoardPreviewInputSchema>;
export const ticketBoardRunInputSchema = z
  .strictObject({ connectionId, previewId: z.uuid().optional(), workItemId: z.uuid().optional() })
  .refine(
    ({ previewId, workItemId }) => (previewId === undefined) !== (workItemId === undefined),
    'Supply exactly one preview ID or work item ID',
  );
export type TicketBoardRunInput = z.infer<typeof ticketBoardRunInputSchema>;
export const ticketBoardDiscoverInputSchema = z
  .strictObject({
    connectionId: connectionId.optional(),
    ticketsBoardId: boardId.optional(),
    developmentBoardId: boardId.optional(),
    token: token.optional(),
  })
  .refine(
    ({ connectionId, ticketsBoardId, developmentBoardId, token }) =>
      connectionId === undefined
        ? Boolean(
            ticketsBoardId && developmentBoardId && ticketsBoardId !== developmentBoardId && token,
          )
        : ticketsBoardId === undefined && developmentBoardId === undefined && token === undefined,
    'Supply either a connection id or a token and both board ids',
  );
export type TicketBoardDiscoverInput = z.infer<typeof ticketBoardDiscoverInputSchema>;

export const ticketBoardMapInputSchema = z.strictObject({
  connectionId,
  catchAllItemId: boardItemId,
  catchAllOwnerId: boardItemId.optional(),
  modules: z
    .array(
      z.strictObject({
        itemId: boardItemId,
        description: z.string().trim().max(2000).optional(),
        used: z.boolean(),
        ownerId: boardItemId.optional(),
        parentItemId: boardItemId.optional(),
        productItemId: boardItemId.optional(),
        projectId: z.uuid().optional(),
        repositoryId: z.uuid().optional(),
        builtByRogo: z.boolean().default(false),
      }),
    )
    .min(1)
    .max(100),
});
export type TicketBoardMapInput = z.infer<typeof ticketBoardMapInputSchema>;

export const ticketBoardShowInputSchema = z.object({ customerId: z.uuid() }).strict();
export type TicketBoardShowInput = z.infer<typeof ticketBoardShowInputSchema>;

export const ticketTriageOutcomeSchema = z.enum(['triaged', 'duplicate', 'unsorted']);
export type TicketTriageOutcome = z.infer<typeof ticketTriageOutcomeSchema>;

export const ticketTriageDevItemSchema = z
  .strictObject({
    module: projectLabel,
    parentId: boardItemId.optional(),
    title: z.string().trim().min(1).max(255),
    type: projectLabel.optional(),
    kind: z.enum(['bug', 'request', 'other']),
    codeChange: z.boolean(),
    whatNeedsDoing: z.string().trim().min(1).max(4000),
    codeEvidence: z
      .array(
        z.strictObject({
          path: z.string().trim().min(1).max(500),
          why: z.string().trim().min(1).max(300),
        }),
      )
      .max(10)
      .default([]),
    comesAfter: z.array(z.number().int().min(0).max(7)).max(7).optional(),
  })
  .refine(
    (item) => !item.codeChange || item.kind !== 'other',
    'A code change must be a bug or a request',
  );
export type TicketTriageDevItem = z.infer<typeof ticketTriageDevItemSchema>;

export const ticketTriageEnrichmentSchema = z
  .object({
    summary: z.string().trim().min(1).max(2000),
    likelyCode: z.array(z.string().trim().min(1).max(300)).max(10).default([]),
    duplicates: z.array(boardItemId).max(10).default([]),
    cause: z.string().trim().max(2000).optional(),
    reproduction: z.string().trim().max(2000).optional(),
  })
  .strict();
export type TicketTriageEnrichment = z.infer<typeof ticketTriageEnrichmentSchema>;

export const ticketTriageInvestigationSchema = z.strictObject({
  module: projectLabel,
  searched: z.array(z.string().trim().min(1).max(200)).max(40).default([]),
  read: z.array(z.string().trim().min(1).max(500)).max(40).default([]),
  finding: z.string().trim().min(1).max(1500),
});
export type TicketTriageInvestigation = z.infer<typeof ticketTriageInvestigationSchema>;

export const ticketTriageVerdictSchema = z
  .strictObject({
    investigation: z.array(ticketTriageInvestigationSchema).max(20).optional(),
    ticketSummary: z.string().trim().min(1).max(255).optional(),
    severity: projectLabel.optional(),
    placements: z
      .array(z.union([z.strictObject({ existingId: boardItemId }), ticketTriageDevItemSchema]))
      .max(8)
      .default([]),
    unsorted: z.string().trim().min(1).max(2000).optional(),
    questions: z.array(z.string().trim().min(1).max(500)).max(8).default([]),
    enrichment: ticketTriageEnrichmentSchema.optional(),
  })
  .refine(
    (answer) => (answer.placements.length === 0) === (answer.unsorted !== undefined),
    'Give placements or a reason the ticket is unsorted',
  );
export type TicketTriageVerdict = z.infer<typeof ticketTriageVerdictSchema>;
