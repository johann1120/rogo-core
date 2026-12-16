'use client';

// "Your step-ins" (_plans/mvp-rework/04-join-any-session.md, "Web"): the runs the signed-in person
// stepped into and has not carried on, the ones still stopping, and their open copies — each a
// link to its change request, where the step's card carries the chat and Carry on. Nothing shows
// when there is none; a failed read says so in one line.

import type { StepInWire } from '@rogo/api-schemas';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { changeRequestHref } from '@/change-requests/components/ChangeRequestRef';
import { RelativeTime } from '@/shared/components/ui/relative-time';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { listMyStepIns } from '../../lib/stepInClient';

// What each open outcome means to the person.
const WORDS: Readonly<Record<string, string>> = {
  pending: 'stopping',
  stopped: 'stopped for you',
  carried_on: 'carrying on',
  open: 'a copy open',
};

// `<stepId>--<activityType>/cycle-<n>` → "solution architect".
export function stepOfSlot(stepKey: string): string {
  const step = stepKey.split('/cycle-')[0] ?? '';
  const cut = step.lastIndexOf('--');
  return (cut === -1 ? step : step.slice(cut + 2)).replaceAll('_', ' ');
}

export function YourStepIns() {
  const api = useBrowserApi();
  const [rows, setRows] = useState<readonly StepInWire[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    listMyStepIns(api).then(
      (mine) => {
        if (live) setRows(mine);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [api]);
  if (failed) {
    return <p className="text-xs text-muted-foreground">Your step-ins could not be read.</p>;
  }
  if (rows === null || rows.length === 0) return null;
  return (
    <section
      aria-label="Your step-ins"
      className="flex flex-col gap-1 rounded-md border bg-card p-3"
    >
      <h2 className="text-xs font-medium text-muted-foreground">Your step-ins</h2>
      <ul className="flex flex-col gap-1 text-sm">
        {rows.map((row) => (
          <li key={row.id} className="flex flex-wrap items-center gap-2">
            <Link
              href={changeRequestHref(row.changeRequestId)}
              className="text-info hover:underline"
            >
              {row.mode === 'copy' ? 'Copy of' : 'Stepped in on'} {stepOfSlot(row.stepKey)}
            </Link>
            <span className="text-muted-foreground">{WORDS[row.outcome] ?? row.outcome}</span>
            <RelativeTime iso={row.requestedAt} className="text-xs text-muted-foreground" />
          </li>
        ))}
      </ul>
    </section>
  );
}
