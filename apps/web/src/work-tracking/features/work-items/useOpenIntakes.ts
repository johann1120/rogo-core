'use client';

// The customer's open intakes, for the list's Intake chips
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4f): one read
// of change request intake's `GET /api/cr-intake/intakes/open` from the
// browser — the work items feature does not know of intake, so the page does
// not read them with the list — and again whenever the page reads the list
// again. A read that fails keeps the chips it had.

import { useEffect, useState } from 'react';
import { fetchOpenIntakes, type OpenIntakeView } from '@/change-requests/lib/crIntakeClient';
import { useBrowserApi } from '@/shared/lib/browserApi';

const NONE: readonly OpenIntakeView[] = [];

export function useOpenIntakes(
  customerId: string,
  // The list as the page read it: a new read reads the intakes again.
  list: unknown,
): readonly OpenIntakeView[] {
  const api = useBrowserApi();
  const [read, setRead] = useState<{
    readonly customerId: string;
    readonly for: unknown;
    readonly intakes: readonly OpenIntakeView[];
  } | null>(null);

  useEffect(() => {
    let live = true;
    fetchOpenIntakes(api, customerId).then(
      (intakes) => {
        if (live && Array.isArray(intakes)) setRead({ customerId, for: list, intakes });
      },
      () => {
        // Kept as they were: a chip is a hint, the pane reads the intake itself.
      },
    );
    return () => {
      live = false;
    };
  }, [api, customerId, list]);

  return read?.customerId === customerId ? read.intakes : NONE;
}
