// Part `intake`: the intake that made the CR — its proposals, questions, decisions and comments,
// its model sessions and turns, its conversation events.

import { jsonPart } from '../domain/part.js';
import type { IntakeSource } from '../ports/RunSources.port.js';
import { type Assembled, type CrAssembler, type CrInput, NOTHING } from './assembler.js';

export const INTAKE_KIND = 'intake';

export function intakeAssembler(source: IntakeSource): CrAssembler {
  return {
    kind: INTAKE_KIND,
    async assemble({ changeRequestId }: CrInput): Promise<Assembled> {
      const intake = await source.intakeOf(changeRequestId);
      if (intake === null) return NOTHING;
      return { parts: [{ role: INTAKE_KIND, part: jsonPart(INTAKE_KIND, intake) }], gaps: [] };
    },
  };
}
