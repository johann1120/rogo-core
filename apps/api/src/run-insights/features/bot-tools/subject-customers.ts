import { getSubjectCustomers } from '../../../platform/core/ports/SubjectCustomers.port.js';
import type { Place } from '../../../shared/core/domain/permission.js';
import { getRunAnalysisService } from '../../core/run-analysis/RunAnalysisService.js';
import { getFindingDecisions } from '../../core/run-retrospectives/FindingDecisions.js';
import { getRunRetrospectiveService } from '../../core/run-retrospectives/RunRetrospectiveService.js';

async function runPlace(
  run: { customerId: string | null; changeRequestId: string | null } | null,
): Promise<Place | null> {
  if (!run?.customerId) return null;
  if (!run.changeRequestId) return { customerId: run.customerId };
  const place = await getSubjectCustomers().placeOf('changeRequestId', run.changeRequestId);
  return place?.customerId === run.customerId ? place : null;
}

export function runInsightsSubjectResolvers() {
  return {
    findingId: async (id: string) => runPlace(await getFindingDecisions().ownerOf(id)),
    retrospectiveId: async (id: string) => runPlace(await getRunRetrospectiveService().get(id)),
    analysisId: async (id: string): Promise<Place | null> => {
      const analysis = await getRunAnalysisService().answerOf(id);
      if (!analysis?.customerId) return null;
      return analysis.recordIds.length === 1
        ? runPlace(analysis)
        : { customerId: analysis.customerId };
    },
  };
}
