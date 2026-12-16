'use client';

// The customer's permissions in force, "these may run together"
// (_plans/functional-areas/functional-area-hierarchy.md, Phase 5, 5.4), for the Dispatcher's
// "Running together". The api lists only those not revoked, not lapsed (either change request's
// scope changed, or the two came to meet where they did not at the grant) and whose pair is still
// work (the earlier one not merged or ended, the later one open). Read when the page opens, and
// again with every read of the report: a grant or a revoke tells the customer's room (subject
// `dispatch`), which reads the report again, and a lapse or a merge only a read says. A failed
// read keeps what it had; with nothing yet, the list is not shown.

import type { DispatchPermission, DispatchReport } from '@rogo/api-schemas';
import { useEffect, useState } from 'react';
import { fetchDispatchPermissions } from '@/dispatch/lib/dispatchClient';
import { useBrowserApi } from '@/shared/lib/browserApi';

interface Read {
  readonly customerId: string;
  readonly permissions: readonly DispatchPermission[];
}

export function useDispatchPermissions(
  customerId: string,
  // Each read of the report reads them again.
  report: DispatchReport | null,
): { readonly permissions: readonly DispatchPermission[] | null; readonly reread: () => void } {
  const api = useBrowserApi();
  const [read, setRead] = useState<Read | null>(null);
  const [reads, setReads] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `report` and `reads` are the triggers — a new read of the report, or a grant or revoke here, reads them again
  useEffect(() => {
    let gone = false;
    fetchDispatchPermissions(api, customerId).then(
      (permissions) => {
        if (!gone && Array.isArray(permissions)) setRead({ customerId, permissions });
      },
      () => {
        // A failed read keeps what it had.
      },
    );
    return () => {
      gone = true;
    };
  }, [api, customerId, report, reads]);

  return {
    permissions: read !== null && read.customerId === customerId ? read.permissions : null,
    reread: () => {
      setReads((n) => n + 1);
    },
  };
}
