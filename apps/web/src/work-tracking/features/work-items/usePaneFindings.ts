'use client';

// The Dispatcher's marks on the pane's change request rows
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 7c; the prototype's `crRow`): out of
// date, overlaps, each with its one line of why, as on the Dashboard's line. Read from the
// customer's report (`GET /api/dispatch`) when the pane opens and whenever it reads its change
// requests again; nothing polls. While it is read, or when it could not be, the rows carry no
// marks: a mark is never wrong, only missing.

import type {
  DispatchReport,
  FunctionalAreasResponse,
  WorkItem,
  WorkItemChangeRequestsView,
} from '@rogo/api-schemas';
import { useEffect, useState } from 'react';
import type { DispatchLookups } from '@/dispatch/components/dispatchWords';
import {
  type FindingMarkProps,
  findingMarksByChangeRequest,
} from '@/dispatch/components/FindingMark';
import { fetchDispatchReport } from '@/dispatch/lib/dispatchClient';
import { resolveArea } from '@/governance/components/functional-areas/areaTree';
import type { BrowserApi } from '@/shared/lib/browserApi';

interface Read {
  readonly customerId: string;
  // What the read was made for: the change requests as the pane last read them.
  readonly for: unknown;
  readonly report: DispatchReport | null;
}

const NONE: ReadonlyMap<string, readonly FindingMarkProps[]> = new Map();

// A body without the report (a stub, an older api) reads as none. Next may be missing too: the
// marks read it as empty (`heldOf`, `findingMarksByChangeRequest`).
function isReport(body: unknown): body is DispatchReport {
  return (
    typeof body === 'object' &&
    body !== null &&
    'overlaps' in body &&
    Array.isArray(body.overlaps) &&
    'outOfDate' in body &&
    Array.isArray(body.outOfDate)
  );
}

export function usePaneFindings({
  api,
  current,
  view,
  functionalAreas,
}: {
  readonly api: BrowserApi;
  readonly current: WorkItem | null;
  readonly view: WorkItemChangeRequestsView | null;
  readonly functionalAreas: FunctionalAreasResponse;
}): ReadonlyMap<string, readonly FindingMarkProps[]> {
  const [read, setRead] = useState<Read | null>(null);
  const customerId = current?.customerId ?? null;
  const any = (view?.changeRequests.length ?? 0) > 0;

  useEffect(() => {
    if (customerId === null || !any) return;
    const controller = new AbortController();
    fetchDispatchReport(api, customerId).then(
      (report) => {
        if (controller.signal.aborted) return;
        setRead({ customerId, for: view, report: isReport(report) ? report : null });
      },
      () => {
        if (!controller.signal.aborted) setRead({ customerId, for: view, report: null });
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, customerId, any, view]);

  const report = read !== null && read.customerId === customerId ? read.report : null;
  if (report === null) return NONE;
  const { repositories } = functionalAreas;
  const lookups: DispatchLookups = {
    functionalAreaName: (repositoryId, functionalAreaId) =>
      resolveArea(repositories, { repositoryId, functionalAreaId }).label,
    repositoryName: (repositoryId) =>
      repositories.find((repository) => repository.repositoryId === repositoryId)?.repositoryName ??
      null,
  };
  return findingMarksByChangeRequest(report, lookups);
}
