// Part `asked`: the questions pipeline steps asked about runs during this CR, and their answers.
// Read through a RunSources port, so recording never imports analysis.

import { jsonPart } from '../domain/part.js';
import type { AskedSource } from '../ports/RunSources.port.js';
import { type Assembled, type CrAssembler, type CrInput, NOTHING } from './assembler.js';

export const ASKED_KIND = 'asked';

export function askedAssembler(source: AskedSource): CrAssembler {
  return {
    kind: ASKED_KIND,
    async assemble({ changeRequestId }: CrInput): Promise<Assembled> {
      const asked = await source.askedDuring(changeRequestId);
      if (asked.length === 0) return NOTHING;
      return { parts: [{ role: ASKED_KIND, part: jsonPart(ASKED_KIND, { asked }) }], gaps: [] };
    },
  };
}
