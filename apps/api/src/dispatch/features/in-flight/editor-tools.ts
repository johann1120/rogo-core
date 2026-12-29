import type { inFlightAreasInputSchema } from '@rogo/api-schemas';
import type { z } from 'zod';
import type { EditorTools } from '../../../platform/core/agent-toolsets/EditorTools.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { getInFlightService } from '../../core/in-flight/InFlightService.js';
import {
  areasOfWorkItem,
  openWorkByArea,
  openWorkInArea,
  openWorkInCapability,
} from './in-flight.routes.js';

function areasAsked(
  {
    of,
    functionalAreaId,
    repositoryId = '',
    capabilityId = '',
    workItemId = '',
    ...within
  }: z.infer<typeof inFlightAreasInputSchema>,
  viewer: Viewer,
): Promise<unknown> {
  switch (of) {
    case 'area': {
      return openWorkInArea(
        {
          ...within,
          repositoryId,
          ...(functionalAreaId !== undefined && { areaId: functionalAreaId }),
        },
        viewer,
      );
    }
    case 'capability': {
      return openWorkInCapability({ ...within, capabilityId }, viewer);
    }
    case 'work_item': {
      return areasOfWorkItem(within.customerId, workItemId, viewer);
    }
    case 'repository': {
      return openWorkByArea({ ...within, ...(repositoryId !== '' && { repositoryId }) }, viewer);
    }
  }
}

export const IN_FLIGHT_EDITOR_TOOLS = {
  in_flight_areas: {
    effect: 'read',
    description:
      'Open work by functional area, as the Dashboard’s map shows it: `of` picks a repository’s whole map, one area, a capability, or what one work item changed. `done` adds work finished today, in 7 or in 30 days.',
    run: (_by, args, viewer) => areasAsked(args, viewer),
  },
  in_flight_history: {
    effect: 'read',
    description:
      'A customer’s finished work, newest first, a page at a time: pass `nextCursor` as `cursor` for the next.',
    run: (_by, { customerId, ...page }, viewer) =>
      getInFlightService().history(customerId, viewer, page),
  },
} as const satisfies Partial<EditorTools>;
