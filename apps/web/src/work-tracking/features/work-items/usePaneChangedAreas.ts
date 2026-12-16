'use client';

// What the open work item's change requests changed, per functional area
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 5c, R26): the
// "Changed so far" line under Functional areas. An Initiative's is the union
// over its Epics.
//
// Read when the pane opens and whenever the page or the pane reads the work
// item's change requests again, as its intakes are. Nothing polls. Null while
// it is read, or when it could not be: the line is left out, never wrong.

import type { InFlightWorkItemAreas, WorkItem } from '@rogo/api-schemas';
import { useEffect, useState } from 'react';

import type { BrowserApi } from '@/shared/lib/browserApi';
import { fetchWorkItemChangedAreas } from '@/work-tracking/lib/workItemsClient';

interface Read {
  readonly workItemId: string;
  // What the read was made for: the change requests as the pane last read them.
  readonly for: unknown;
  readonly changed: InFlightWorkItemAreas['changed'] | null;
}

export function usePaneChangedAreas({
  api,
  current,
  view,
}: {
  readonly api: BrowserApi;
  // The stored work item; null for a new one.
  readonly current: WorkItem | null;
  // Its change requests as the pane shows them: a newer read reads these too.
  readonly view: unknown;
}): InFlightWorkItemAreas['changed'] | null {
  const [read, setRead] = useState<Read | null>(null);
  const workItemId = current?.id ?? null;
  const customerId = current?.customerId ?? null;

  useEffect(() => {
    if (workItemId === null || customerId === null) return;
    const controller = new AbortController();
    fetchWorkItemChangedAreas(api, customerId, workItemId, controller.signal).then(
      (areas) => {
        setRead({ workItemId, for: view, changed: areas.changed });
      },
      () => {
        if (!controller.signal.aborted) setRead({ workItemId, for: view, changed: null });
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, customerId, workItemId, view]);

  return read !== null && read.workItemId === workItemId ? read.changed : null;
}
