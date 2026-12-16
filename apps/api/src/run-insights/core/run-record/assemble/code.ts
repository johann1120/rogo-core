// Part `code`: a git bundle of the attempt's commits — its delivered commit minus the head it
// started from minus the CR's target branch (_plans/cr-retro/run-analysis-service.md, 4.2). An
// attempt that committed nothing (a review, a look-only step) has no bundle and no gap.

import { blobPart } from '../domain/part.js';
import type { RunCodeArchive } from '../ports/RunCodeArchive.port.js';
import {
  type Assembled,
  type AttemptAssembler,
  type AttemptInput,
  NOTHING,
  thrownGap,
} from './assembler.js';

export const CODE_KIND = 'code';

export function codeAssembler(archive: RunCodeArchive): AttemptAssembler {
  return {
    kind: CODE_KIND,
    async assemble({ rows, key }: AttemptInput): Promise<Assembled> {
      const { deliveredSha, headAtStart } = rows;
      if (deliveredSha === null || deliveredSha === headAtStart) return NOTHING;
      const role = `code/${key}`;
      try {
        const bundle = await archive.bundle(rows.repositoryId, {
          from: headAtStart,
          to: deliveredSha,
          exclude: [rows.targetBranch],
        });
        if (bundle === 'empty') return NOTHING;
        return { parts: [{ role, part: blobPart(CODE_KIND, bundle) }], gaps: [] };
      } catch (error) {
        return {
          parts: [],
          gaps: [thrownGap(role, CODE_KIND, 'unbundled', error)],
          retry: true,
        };
      }
    },
  };
}
