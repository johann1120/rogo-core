import { bugInputSchema, PRODUCT_ACT_INPUTS, requestInputSchema } from '@rogo/api-schemas';
import { z } from 'zod';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import {
  getAttachments,
  inConversation,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import { ToolErrorForModel } from '../conversations/tool-guard.js';
import type { SessionToolDefinition } from '../ports/session-tools.js';
import type { SiteAskProjectChoice } from './site-ask-reads.js';

const privateFields = {
  customerId: true,
  clientId: true,
  projectIds: true,
  functionalAreas: true,
} as const;
const work = PRODUCT_ACT_INPUTS.product_work_create
  .omit({ customerId: true, productId: true, projectId: true, parts: true })
  .extend({
    draft: z.discriminatedUnion('kind', [
      requestInputSchema.omit(privateFields),
      bugInputSchema.omit(privateFields),
    ]),
  });

export type SiteProjectChooser = (draft: {
  kind: 'request' | 'bug';
  title: string;
  description: string;
}) => Promise<readonly SiteAskProjectChoice[]>;

export function siteWorkTool(
  tool: SessionToolDefinition,
  customerId: string,
  productId: string,
  choose: SiteProjectChooser,
): SessionToolDefinition {
  if (tool.name === 'product_work_edit') {
    const edit = PRODUCT_ACT_INPUTS.product_work_edit
      .omit({ customerId: true, productId: true })
      .extend({ reason: z.string().min(1) });
    return {
      ...tool,
      inputSchema: edit.shape,
      handler: (raw, session) => tool.handler({ ...edit.parse(raw), productId }, session),
    };
  }
  return {
    ...tool,
    inputSchema: work.shape,
    handler: async (raw, session) => {
      const input = work.parse(raw);
      const customer = await getOrgDirectory().customer(customerId);
      if (!customer) throw new ToolErrorForModel('NOT_FOUND', 'Not found.');
      const { kind, title, description } = input.draft;
      const choices = await choose({ kind, title, description });
      const [first] = choices;
      if (!first)
        throw new ToolErrorForModel(
          'INVALID',
          'No part of this product could be matched to the request. Describe what should change in more detail.',
        );
      return tool.handler(
        {
          ...input,
          productId,
          projectId: first.projectId,
          draft: {
            ...input.draft,
            customerId,
            clientId: customer.clientId,
            projectIds: [first.projectId],
            functionalAreas: first.functionalAreas,
          },
          ...(choices.length > 1 && {
            parts: choices.map((choice) => ({
              projectId: choice.projectId,
              title,
              text: '',
              functionalAreas: choice.functionalAreas,
              after: [],
            })),
          }),
        },
        session,
      );
    },
  };
}

const SITE_CONTROL_TOOLS = [
  'site_request_start',
  'site_request_hold',
  'site_request_resume',
  'site_request_cancel',
  'site_request_release',
  'site_request_close',
] as const;
const CONTROLS: ReadonlySet<string> = new Set(SITE_CONTROL_TOOLS);

export interface SiteControlFacts {
  versionOf(requestId: string): Promise<string | null>;
  proposalOf(proposalId: string): Promise<string | null>;
}

export const SITE_ACT_TOOLS: ReadonlySet<string> = new Set([
  'site_file_attach',
  'site_file_detach',
  'site_note_add',
  'site_note_remove',
  ...SITE_CONTROL_TOOLS,
  'site_proposal_accept',
  'site_proposal_decline',
]);

export type SiteLabelOf = (subject: {
  kind: 'area' | 'request';
  id: string;
}) => Promise<string | null>;

const filled = { customerId: true, productId: true, destination: true } as const;
const fileInput = PRODUCT_ACT_INPUTS.site_file_attach.omit({ ...filled, fileName: true });
const noteAdd = PRODUCT_ACT_INPUTS.site_note_add.omit(filled);
const noteRemove = PRODUCT_ACT_INPUTS.site_note_remove.omit(filled);
const control = PRODUCT_ACT_INPUTS.site_request_start.omit({ ...filled, version: true });
const proposalAccept = PRODUCT_ACT_INPUTS.site_proposal_accept.omit(filled);
const proposalDecline = PRODUCT_ACT_INPUTS.site_proposal_decline.omit(filled);

async function fileNameOf(conversationId: string, fileId: string): Promise<string | undefined> {
  const attachments = getAttachments();
  const [file, owners] = await Promise.all([attachments.get(fileId), attachments.ownersOf(fileId)]);
  if (file === null || !inConversation(owners, conversationId, fileId)) return undefined;
  return file.filename;
}

function schemaOf(name: string) {
  if (name === 'site_note_add') return noteAdd;
  if (name === 'site_note_remove') return noteRemove;
  if (CONTROLS.has(name)) return control;
  if (name === 'site_proposal_accept') return proposalAccept;
  if (name === 'site_proposal_decline') return proposalDecline;
  return fileInput;
}

async function controlArgs(
  name: string,
  input: Record<string, unknown>,
  labelOf: SiteLabelOf,
  controls: SiteControlFacts,
): Promise<Record<string, unknown> | null> {
  const { requestId, proposalId } = input;
  if (CONTROLS.has(name) && typeof requestId === 'string') {
    const [version, destination] = await Promise.all([
      controls.versionOf(requestId),
      labelOf({ kind: 'request', id: requestId }),
    ]);
    if (version === null) throw new ToolErrorForModel('NOT_FOUND', 'Not found.');
    return { version, ...(destination !== null && { destination }) };
  }
  if (typeof proposalId !== 'string') return null;
  const destination = await controls.proposalOf(proposalId);
  if (destination === null) throw new ToolErrorForModel('NOT_FOUND', 'Not found.');
  return { destination };
}

export function siteActTool(
  tool: SessionToolDefinition,
  place: { conversationId: string; customerId: string; productId: string },
  labelOf: SiteLabelOf,
  controls: SiteControlFacts,
): SessionToolDefinition {
  const schema = schemaOf(tool.name);
  return {
    ...tool,
    inputSchema: schema.shape,
    handler: async (raw, session) => {
      const input: Record<string, unknown> = schema.parse(raw);
      const filled = await controlArgs(tool.name, input, labelOf, controls);
      if (filled !== null)
        return tool.handler(
          { ...input, ...filled, customerId: place.customerId, productId: place.productId },
          session,
        );
      const fileId = input['conversationFileId'];
      const toArea = input['toKind'] === 'area';
      const target = toArea ? input['areaId'] : input['requestId'];
      const destination =
        typeof target === 'string'
          ? await labelOf({ kind: toArea ? 'area' : 'request', id: target })
          : null;
      const fileName =
        typeof fileId === 'string' ? await fileNameOf(place.conversationId, fileId) : undefined;
      return tool.handler(
        {
          ...input,
          customerId: place.customerId,
          productId: place.productId,
          ...(destination !== null && { destination }),
          ...(fileName !== undefined && { fileName }),
        },
        session,
      );
    },
  };
}
