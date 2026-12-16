// Governance's `code_map` tool (model-step-tools 5.4): the code map's answers, per repository, in
// place of a model reading `_rogo/policy.yaml` and the functional area list by hand. Presentation
// only: one call into `code-map-read.ts`, paged within the run's result ceiling.

import { z } from 'zod';

import { pagedResult } from '../../../agent-execution/core/ports/session-tool-pager.js';
import { ToolCallRefusedError } from '../../../agent-execution/core/ports/session-tools.js';
import { runTool } from '../../../agent-execution/core/run-tools/RunTools.port.js';
import {
  CODE_MAP_QUESTIONS,
  type CodeMapQuery,
  CodeMapReadRefused,
  type RunCodeMap,
  readCodeMap,
} from '../../core/code-map-driven-governance/code-map-read.js';
import type { GovernanceRunFacts } from '../../core/run-tools/run-facts.js';

const PATH = z.string().min(1).max(300);

async function answered(map: RunCodeMap, query: CodeMapQuery): Promise<unknown> {
  try {
    return await readCodeMap(map, query);
  } catch (error) {
    if (error instanceof CodeMapReadRefused) throw new ToolCallRefusedError(error.message);
    throw error;
  }
}

export const codeMapTool = runTool<GovernanceRunFacts>()({
  name: 'code_map',
  description:
    "The repository's code map. `question`: area_of (`paths`: each path's functional areas and " +
    'labels — sensitivity, rigor, risk, contract surface, unclaimed), policy_of (`folder`: the ' +
    'policy governing it), rigor (each area of the change request, or `area`: its compiled rigor, ' +
    'the strictest over everything it covers), areas (the change request’s functional area list ' +
    'and every area the map defines), check_id (`id`: whether a new area id collides).',
  inputShape: {
    question: z.enum(CODE_MAP_QUESTIONS),
    repository: z
      .string()
      .min(1)
      .max(120)
      .optional()
      .describe('Only where the run reads more than one repository.'),
    paths: z.array(PATH).min(1).max(100).optional(),
    folder: z.string().max(300).optional(),
    area: z.string().min(1).max(64).optional(),
    id: z.string().min(1).max(64).optional(),
    page: z
      .string()
      .max(20)
      .optional()
      .describe('Only to read on: the `next` an earlier answer to the same input returned.'),
  },
  needs: ['codeMap', 'responseLimit'],
  bind: (facts) => async (input) => {
    const answer = await answered(facts.codeMap, input as unknown as CodeMapQuery);
    return pagedResult(
      answer,
      facts.responseLimit,
      typeof input['page'] === 'string' ? input['page'] : null,
    );
  },
});
