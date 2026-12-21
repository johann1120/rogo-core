import { z } from 'zod';
import { siteControlSchema } from './controls.js';
import { siteOpIdSchema } from './op-id.js';

export const siteWorkProposalStatusSchema = z.enum(['pending', 'accepted', 'declined']);
export type SiteWorkProposalStatus = z.infer<typeof siteWorkProposalStatusSchema>;

export const siteWorkProposalTicketSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  url: z.string().nullable(),
  module: z.string().nullable(),
});
export type SiteWorkProposalTicket = z.infer<typeof siteWorkProposalTicketSchema>;

export const siteWorkProposalSchema = z.object({
  id: z.string(),
  status: siteWorkProposalStatusSchema,
  kind: z.enum(['bug', 'request', 'tech_debt']),
  title: z.string(),
  summary: z.string().nullable(),
  ticket: siteWorkProposalTicketSchema.nullable(),
  projectId: z.string(),
  proposedAt: z.string(),
  decidedAt: z.string().nullable(),
  byPolicy: z.boolean(),
  workItem: z.object({ id: z.string(), number: z.string() }).nullable(),
  filingFailed: z.boolean(),
  accept: siteControlSchema,
  decline: siteControlSchema,
  retry: siteControlSchema,
});
export type SiteWorkProposal = z.infer<typeof siteWorkProposalSchema>;

export const siteWorkProposalsSchema = z.object({ proposals: z.array(siteWorkProposalSchema) });
export type SiteWorkProposals = z.infer<typeof siteWorkProposalsSchema>;
export const siteWorkProposalsReplySchema = z.object({ data: siteWorkProposalsSchema });
export const siteWorkProposalReplySchema = z.object({ data: siteWorkProposalSchema });

export const siteWorkProposalAcceptBodySchema = z.object({
  opId: siteOpIdSchema,
  projectId: z.string().min(1).max(64).optional(),
});
export type SiteWorkProposalAcceptBody = z.infer<typeof siteWorkProposalAcceptBodySchema>;

export const siteWorkProposalDeclineBodySchema = z.object({
  opId: siteOpIdSchema,
  reason: z.string().trim().max(2000).optional(),
});
export type SiteWorkProposalDeclineBody = z.infer<typeof siteWorkProposalDeclineBodySchema>;

export const siteWorkProposalRetryBodySchema = z.object({ opId: siteOpIdSchema });
export type SiteWorkProposalRetryBody = z.infer<typeof siteWorkProposalRetryBodySchema>;
