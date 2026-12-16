// What a design run was given (post-deploy-bench 0.2, from `designNumbersOf`): triage depth,
// requirement count, target SHA and the document profile the architect answered — so a difference
// in input shows beside a difference in result — and whether the depth was the scenario's.

import { isRecord } from '@rogo/api-schemas/primitives';
import type { CrInput } from '../framework/domain.js';
import type { Measurer } from '../framework/ports.js';
import { lastDelivery, lengthOf, payloadOf } from '../framework/records.js';

export const designInputMeasurer: Measurer<{ input: CrInput; depthMatched: boolean }> = {
  id: 'design.input',
  fields: ['input', 'depthMatched'],
  measure({ scenario, records, targetSha }) {
    const triage = payloadOf(lastDelivery(records, 'design_triage'));
    const intake = payloadOf(lastDelivery(records, 'request_intake'));
    const architectPayload = payloadOf(lastDelivery(records, 'solution_architect'));
    // The triage's contract hoists `depth` beside its payload; an older record carries it inside.
    const triageRecord = lastDelivery(records, 'design_triage');
    const hoisted = isRecord(triageRecord?.outputData)
      ? triageRecord.outputData['depth']
      : undefined;
    const inside = triage?.['depth'];
    const depth =
      [hoisted, inside].find((value): value is string => typeof value === 'string') ?? null;
    const profile = Array.isArray(architectPayload?.['documentConformance'])
      ? architectPayload['documentConformance']
          .flatMap((row) =>
            isRecord(row) && typeof row['documentId'] === 'string' ? [row['documentId']] : [],
          )
          .toSorted((a, b) => a.localeCompare(b))
      : [];
    return {
      input: {
        depth,
        requirementCount: lengthOf(intake?.['requirements']),
        targetSha,
        documentProfile: profile,
      },
      depthMatched: depth === scenario.expectedDepth,
    };
  },
};
