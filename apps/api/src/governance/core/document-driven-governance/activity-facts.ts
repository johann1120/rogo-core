// What the document selector is told about one activity (design-levels-adoption 3.4): its type,
// role and concerns, as its definition declares them, and the stage of the level it belongs to —
// read off the level declarations (`change-requests/core/levels/levels.ts`), never branched on
// here. Every host that slices the profile for an activity builds its facts here, so a headless
// run, an interactive session and the probes are given the same list.

import { stageOfActivity } from '../../../change-requests/core/levels/levels.js';
import type { DocumentActivityFacts } from './select.js';

export function activityDocumentFacts(definition: {
  readonly type: string;
  readonly role: string;
  readonly concerns: readonly string[];
}): DocumentActivityFacts {
  const stage = stageOfActivity(definition.type);
  return {
    type: definition.type,
    role: definition.role,
    concerns: definition.concerns,
    ...(stage !== undefined && { obligationStage: stage }),
  };
}
