// Part `work`: the CR's work item links, its order, the Epic plan version it started under,
// dispatch judgements and actions, notifications.

import { jsonPart } from '../domain/part.js';
import type { WorkSource } from '../ports/RunSources.port.js';
import type { Assembled, CrAssembler, CrInput } from './assembler.js';

export const WORK_KIND = 'work';

export function workAssembler(source: WorkSource): CrAssembler {
  return {
    kind: WORK_KIND,
    async assemble({ changeRequestId }: CrInput): Promise<Assembled> {
      const work = await source.workOf(changeRequestId);
      return { parts: [{ role: WORK_KIND, part: jsonPart(WORK_KIND, work) }], gaps: [] };
    },
  };
}
