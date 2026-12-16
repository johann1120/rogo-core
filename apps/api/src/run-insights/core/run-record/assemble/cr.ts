// Part `cr`: the `change_requests` row (definition snapshot, metadata, brief and base), its
// `requirements.md` at the CR's last head, and the org chain. A CR deleted since keeps its
// identity and its last row, from the deletion trail.

import { jsonPart } from '../domain/part.js';
import type { RunCodeArchive } from '../ports/RunCodeArchive.port.js';
import { type Assembled, type CrAssembler, type CrInput, gap, thrownGap } from './assembler.js';

export const CR_KIND = 'cr';

export function crAssembler(archive: RunCodeArchive): CrAssembler {
  return {
    kind: CR_KIND,
    async assemble({ changeRequestId, cr, identity, finalHead }: CrInput): Promise<Assembled> {
      if (cr === null) {
        if (identity === null) return { parts: [], gaps: [gap(CR_KIND, CR_KIND, 'unknown_cr')] };
        return {
          parts: [{ role: CR_KIND, part: jsonPart(CR_KIND, { identity, row: identity.row }) }],
          gaps: [gap(CR_KIND, CR_KIND, 'cr_deleted', 'from its deletion trail')],
        };
      }
      const gaps = [];
      let requirements: string | null = null;
      if (finalHead !== null) {
        try {
          requirements = await archive.readFile(cr.repositoryId, finalHead, cr.requirementsPath);
        } catch (error) {
          gaps.push(thrownGap(CR_KIND, CR_KIND, 'requirements_unread', error));
        }
      }
      return {
        parts: [
          {
            role: CR_KIND,
            part: jsonPart(CR_KIND, {
              changeRequestId,
              row: cr.row,
              org: cr.org,
              requirements,
              requirementsPath: cr.requirementsPath,
            }),
          },
        ],
        gaps,
      };
    },
  };
}
