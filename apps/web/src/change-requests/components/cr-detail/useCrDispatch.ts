'use client';

// The Dispatcher's report for the change request page (_plans/initiatives-and-epics/
// detailed-design-stage4.md, 7c): its customer's, read for the marks beside the page's state
// (out of date, overlaps) and the day's judging the inputs check names. The customer is its work
// item's; a change request with none asks the inputs check, which names it. Read again when the
// change request moves, and when a person dismisses a finding. Best-effort: without it the page
// shows no marks.
//
// Held (_plans/functional-areas/functional-area-hierarchy.md, Phase 5): its held mark says what
// started work it waits for, and `allow` lets it run beside that work — the permission for each
// pair, in the report's customer — then reads the report again.

import type { DispatchReport } from '@rogo/api-schemas';
import { useCallback, useEffect, useState } from 'react';
import {
  type AllowPair,
  allowTogether,
  fetchDispatchReport,
  fetchInputsCheck,
} from '@/dispatch/lib/dispatchClient';
import type { BrowserApi } from '@/shared/lib/browserApi';

// A body without the report's lists (a stub, an older api) reads as no report: no marks. Next
// may be missing too; the marks read it as empty (`heldOf`).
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

export function useCrDispatch(
  api: BrowserApi,
  changeRequestId: string,
  workItemCustomerId: string | null,
  // Changes when the change request moves on (its status, its turn): a coarse key, since the
  // report is the customer's whole and the snapshot's revision moves on every write.
  moved: string,
): {
  readonly report: DispatchReport | null;
  readonly reload: () => void;
  /** Allow together; rejects with what went wrong. */
  readonly allow: (pairs: readonly AllowPair[]) => Promise<void>;
} {
  const [report, setReport] = useState<DispatchReport | null>(null);
  const [reads, setReads] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `moved` and `reads` are the triggers — a change is what reads the report again
  useEffect(() => {
    const gone = new AbortController();
    const stopped = (): boolean => gone.signal.aborted;
    const customerOf = async (): Promise<string> => {
      if (workItemCustomerId !== null) return workItemCustomerId;
      const check = await fetchInputsCheck(api, changeRequestId, { fresh: false });
      return check.customerId;
    };
    void (async () => {
      try {
        const customerId = await customerOf();
        if (stopped()) return;
        const read: unknown = await fetchDispatchReport(api, customerId);
        if (!stopped()) setReport(isReport(read) ? read : null);
      } catch {
        // Best-effort: the page keeps what it has.
      }
    })();
    return () => {
      gone.abort();
    };
  }, [api, changeRequestId, workItemCustomerId, moved, reads]);
  const reload = useCallback(() => {
    setReads((n) => n + 1);
  }, []);
  const customerId = report?.customerId ?? null;
  const allow = useCallback(
    async (pairs: readonly AllowPair[]): Promise<void> => {
      if (customerId === null) throw new Error('the Dispatcher’s report is not read yet');
      await allowTogether(api, customerId, pairs);
      setReads((n) => n + 1);
    },
    [api, customerId],
  );
  return { report, reload, allow };
}
