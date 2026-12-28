import { PRODUCT_READ_INPUTS as inputs } from '@rogo/api-schemas';
import type { z } from 'zod';
import type { CatalogTool } from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import { catalogTool } from '../../../platform/features/mcp/catalog-tool.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  OperatorQuestions,
  QuestionUnavailable,
} from '../../core/repository-questions/operator.js';

type Name = 'repository_ask' | 'repository_answer' | 'repository_cancel';

function tool<N extends Name>(
  name: N,
  schema: (typeof inputs)[N],
  description: string,
  run: (caller: ToolCaller, args: z.infer<(typeof inputs)[N]>, viewer: Viewer) => Promise<unknown>,
): CatalogTool {
  return catalogTool(
    name,
    { effect: 'read', card: false, callers: 'any' },
    {
      description,
      run: async (caller, args, viewer) => {
        try {
          return await run(caller, args, viewer);
        } catch (error) {
          if (error instanceof QuestionUnavailable)
            throw new HttpError(404, 'NOT_FOUND', error.message);
          throw error;
        }
      },
    },
    schema,
  );
}

export function repositoryQuestionTools(): CatalogTool[] {
  const questions = new OperatorQuestions();
  return [
    tool(
      'repository_ask',
      inputs.repository_ask,
      'Ask across repositories of one product only. Supply productId and select only its repositories. Keep the question ID and use repository_answer to read the findings.',
      (caller, args, viewer) => questions.start(caller, args, viewer),
    ),
    tool(
      'repository_answer',
      inputs.repository_answer,
      'Read a question’s state, combined answer and evidence for each pinned repository.',
      (caller, args, viewer) => questions.read(caller, args, viewer, false),
    ),
    tool(
      'repository_cancel',
      inputs.repository_cancel,
      'Stop your question, or another person’s question if you can manage work for its customer.',
      (caller, args, viewer) => questions.read(caller, args, viewer, true),
    ),
  ];
}
