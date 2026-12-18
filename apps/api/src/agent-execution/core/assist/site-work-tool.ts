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

export const SITE_ACT_TOOLS: ReadonlySet<string> = new Set([
  'site_file_attach',
  'site_file_detach',
  'site_note_add',
  'site_note_remove',
]);

export type SiteLabelOf = (subject: {
  kind: 'area' | 'request';
  id: string;
}) => Promise<string | null>;

const filled = { customerId: true, productId: true, destination: true } as const;
const fileInput = PRODUCT_ACT_INPUTS.site_file_attach.omit({ ...filled, fileName: true });
const noteAdd = PRODUCT_ACT_INPUTS.site_note_add.omit(filled);
const noteRemove = PRODUCT_ACT_INPUTS.site_note_remove.omit(filled);

async function fileNameOf(conversationId: string, fileId: string): Promise<string | undefined> {
  const attachments = getAttachments();
  const [file, owners] = await Promise.all([attachments.get(fileId), attachments.ownersOf(fileId)]);
  if (file === null || !inConversation(owners, conversationId, fileId)) return undefined;
  return file.filename;
}

function schemaOf(name: string) {
  if (name === 'site_note_add') return noteAdd;
  if (name === 'site_note_remove') return noteRemove;
  return fileInput;
}

export function siteActTool(
  tool: SessionToolDefinition,
  place: { conversationId: string; customerId: string; productId: string },
  labelOf: SiteLabelOf,
): SessionToolDefinition {
  const schema = schemaOf(tool.name);
  return {
    ...tool,
    inputSchema: schema.shape,
    handler: async (raw, session) => {
      const input: Record<string, unknown> = schema.parse(raw);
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
