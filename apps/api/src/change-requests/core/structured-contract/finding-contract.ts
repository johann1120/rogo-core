import { CLOSED_ROWS_MAX, findingScopeShape, reviewFindingDecisionSchema } from '@rogo/api-schemas';
import { z } from 'zod';
import { buildSubmitTool } from './build-config.js';
import type { StructuredContract } from './contract.js';
import { DraftState } from './draft-state.js';

function reviewerSchema(base: z.ZodType) {
  if (!(base instanceof z.ZodObject))
    throw new Error('Finding review needs a structured submission');
  const field = 'findings' in base.shape ? 'findings' : 'comments';
  const rows: unknown = Reflect.get(base.shape, field);
  if (!(rows instanceof z.ZodDefault)) throw new Error('Finding review has no list');
  const array = rows.unwrap();
  if (!(array instanceof z.ZodArray) || !(array.element instanceof z.ZodObject))
    throw new Error('Finding review requires structured rows');
  return base.safeExtend({
    closedRows: z.array(reviewFindingDecisionSchema).max(CLOSED_ROWS_MAX).optional(),
    [field]: z.array(array.element.safeExtend(findingScopeShape)).default([]),
  });
}

export function findingContract(contract: StructuredContract): StructuredContract {
  if (contract.reviewProtocol?.side !== 'reviewer' || !contract.reviewProtocol.findingTargets)
    return contract;
  const schema = reviewerSchema(contract.schema);
  const advertisedSchema = reviewerSchema(contract.advertisedSchema ?? contract.schema);
  const fileSchema = reviewerSchema(contract.fileSchema ?? contract.schema);
  return {
    ...contract,
    schema,
    storedSchema: schema,
    advertisedSchema,
    fileSchema,
    buildTools(input) {
      const config = contract.buildTools(input);
      const { state } = config;
      if (!(state instanceof DraftState))
        throw new Error('Finding review requires draft persistence');
      const tools = config.sessionTools.tools.map((tool) =>
        tool.name === contract.submitTool
          ? buildSubmitTool({
              contract: { schema, submitTool: contract.submitTool },
              description: tool.description,
              inputSchemaShape: advertisedSchema.shape,
              state,
              activityRecordId: input.activityRecordId,
              persister: input.persister,
            })
          : tool,
      );
      return { ...config, sessionTools: { ...config.sessionTools, tools } };
    },
  };
}
