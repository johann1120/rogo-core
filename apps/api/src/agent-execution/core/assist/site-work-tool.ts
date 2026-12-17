import { bugInputSchema, PRODUCT_ACT_INPUTS, requestInputSchema } from '@rogo/api-schemas';
import { z } from 'zod';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { ToolErrorForModel } from '../conversations/tool-guard.js';
import type { SessionToolDefinition } from '../ports/session-tools.js';

const privateFields = { customerId: true, clientId: true } as const;
const work = PRODUCT_ACT_INPUTS.product_work_create
  .omit({ customerId: true, productId: true })
  .extend({
    draft: z.discriminatedUnion('kind', [
      requestInputSchema.omit(privateFields),
      bugInputSchema.omit(privateFields),
    ]),
  });

export function siteWorkTool(
  tool: SessionToolDefinition,
  customerId: string,
  productId: string,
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
      return tool.handler(
        {
          ...input,
          productId,
          draft: { ...input.draft, customerId, clientId: customer.clientId },
        },
        session,
      );
    },
  };
}
