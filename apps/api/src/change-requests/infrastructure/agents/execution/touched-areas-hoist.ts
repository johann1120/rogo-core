// `touchedAreas` on the coder's output (review-levels Phase 2).
//
// Same pattern as the solution design's `oneWayDoor`: derived in code from
// the activity's own result, written to the TOP LEVEL of outputData, read by
// the gate out of plain JSON. The developer's changed-file set is the only
// place this exists before the code review runs, so this is where it is
// taken.
//
// Its own module because it does I/O — it compiles the worktree's area map —
// and `output-parsers.ts` is deliberately I/O-free. It runs for the coder and
// nothing else: no other shape carries a changed-file set, and a compile per
// activity would be pure waste.

import type { AgentContext } from '../../../../agent-execution/core/domain/agent.js';
import { compileAreaIndex } from '../../../../governance/core/code-map-driven-governance/area-map.js';
import { touchedAreasOf } from '../../../../governance/core/code-map-driven-governance/touched-areas.js';
import { ASSURANCE_LEVEL_KEY, TOUCHED_AREAS_KEY } from '../../../core/domain/assurance-level.js';

import type { ParsedOutput } from './output-parsers.js';

export async function hoistTouchedAreas(
  context: AgentContext,
  parsed: ParsedOutput,
): Promise<ParsedOutput> {
  const output = parsed.outputData;
  if (output.shape !== 'code_change') return parsed;
  const index = await compileAreaIndex(context.worktreePath);
  const touched = touchedAreasOf(
    index,
    output.fileChanges.map((change) => change.filePath),
  );
  return {
    ...parsed,
    outputData: {
      ...output,
      [TOUCHED_AREAS_KEY]: touched.areas,
      // Only when the code map actually demands one. An absent key means
      // "nothing to say", which `resolveAssurance` reads as no bump — never
      // as a de-escalation.
      ...(touched.level === null ? {} : { [ASSURANCE_LEVEL_KEY]: touched.level }),
    },
  };
}
