import { z } from 'zod';
import {
  siteCreateBodySchema,
  sitePersonEmailBodySchema,
  sitePersonInviteBodySchema,
} from '../../organization/identity/sites.js';
import {
  ticketBoardConnectInputSchema,
  ticketBoardDiscoverInputSchema,
  ticketBoardMapInputSchema,
  ticketBoardPreviewInputSchema,
  ticketBoardRunInputSchema,
  ticketBoardShowInputSchema,
} from '../../product/ticket-triage.js';
import { EDITOR_ADMIN_TOOL_INPUTS } from './editor-admin-tools.js';
import { EDITOR_WORK_TOOL_INPUTS } from './editor-work-tools.js';

const orgName = z.string().trim().min(1).max(255);
export const orgListInputSchema = z.object({}).strict();
export const clientCreateInputSchema = z.object({ name: orgName }).strict();
export const customerCreateInputSchema = z.object({ clientId: z.uuid(), name: orgName }).strict();
export const productCreateInputSchema = z.object({ customerId: z.uuid(), name: orgName }).strict();
export const siteListInputSchema = z.object({}).strict();
export const siteRegisterInputSchema = siteCreateBodySchema;
export const siteRemoveInputSchema = z.object({ siteId: z.uuid() }).strict();
export const sitePeopleInputSchema = z.object({ siteId: z.uuid() }).strict();
export const sitePersonInviteInputSchema = sitePersonInviteBodySchema.extend({ siteId: z.uuid() });
export const sitePersonRemoveInputSchema = z
  .object({ siteId: z.uuid(), personId: z.uuid() })
  .strict();
export const sitePersonEmailInputSchema = sitePersonEmailBodySchema.extend({
  siteId: z.uuid(),
  personId: z.uuid(),
});
export type SiteRegisterInput = z.infer<typeof siteRegisterInputSchema>;
export type SitePersonInviteInput = z.infer<typeof sitePersonInviteInputSchema>;
export type SitePersonEmailInput = z.infer<typeof sitePersonEmailInputSchema>;

export const EDITOR_TOOL_INPUTS = {
  ...EDITOR_WORK_TOOL_INPUTS,
  ...EDITOR_ADMIN_TOOL_INPUTS,
  org_list: orgListInputSchema,
  client_create: clientCreateInputSchema,
  customer_create: customerCreateInputSchema,
  product_create: productCreateInputSchema,
  site_list: siteListInputSchema,
  site_register: siteRegisterInputSchema,
  site_remove: siteRemoveInputSchema,
  site_people: sitePeopleInputSchema,
  site_person_invite: sitePersonInviteInputSchema,
  site_person_remove: sitePersonRemoveInputSchema,
  site_person_email: sitePersonEmailInputSchema,
  ticket_board_connect: ticketBoardConnectInputSchema,
  ticket_board_show: ticketBoardShowInputSchema,
  ticket_board_discover: ticketBoardDiscoverInputSchema,
  ticket_board_map: ticketBoardMapInputSchema,
  ticket_board_preview: ticketBoardPreviewInputSchema,
  ticket_board_run: ticketBoardRunInputSchema,
} as const;
export type EditorToolName = keyof typeof EDITOR_TOOL_INPUTS;
