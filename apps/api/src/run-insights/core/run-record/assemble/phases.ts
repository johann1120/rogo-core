// Part `phases`: `implementation_phases`, superseded ones included, and their `phase_changes`.

import { jsonPart } from '../domain/part.js';
import type { ChangeRequestSource } from '../ports/RunSources.port.js';
import { type Assembled, type CrAssembler, type CrInput, NOTHING } from './assembler.js';

export const PHASES_KIND = 'phases';

export function phasesAssembler(source: Pick<ChangeRequestSource, 'phases'>): CrAssembler {
  return {
    kind: PHASES_KIND,
    async assemble({ changeRequestId, cr }: CrInput): Promise<Assembled> {
      if (cr === null) return NOTHING;
      const phases = await source.phases(changeRequestId);
      return { parts: [{ role: PHASES_KIND, part: jsonPart(PHASES_KIND, { phases }) }], gaps: [] };
    },
  };
}
