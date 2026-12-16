'use client';

// What a rework's proposal is read against (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 9b): the Epic's change requests and its plan as it stands (read again once the rework is
// approved, for the numbers of what it created and the version it recorded), and each change
// request's brief as it stands — the entry of the latest approved intake of the Epic that created
// or restated it — so a restated draft shows what its brief was. Nothing is read for any other
// intake.

import type { IntakeView, WorkItemChangeRequestsView } from '@rogo/api-schemas';
import { useEffect, useState } from 'react';
import { fetchIntake, fetchIntakes } from '@/change-requests/lib/crIntakeClient';
import type { BrowserApi } from '@/shared/lib/browserApi';
import { fetchWorkItemChangeRequests } from '@/work-tracking/lib/workItemsClient';

import type { DraftEntry } from './rework-words';

export interface ReworkContext {
  // Null until read, or when it could not be.
  readonly epic: WorkItemChangeRequestsView | null;
  // The Epic's change requests could not be read.
  readonly unread: boolean;
  // Each change request's brief as it stands, by id.
  readonly before: ReadonlyMap<string, DraftEntry>;
  // The Epic's intakes by id: a plan version names the intake that wrote it.
  readonly intakeNumbers: ReadonlyMap<string, number>;
}

interface Earlier {
  readonly before: ReadonlyMap<string, DraftEntry>;
  readonly intakeNumbers: ReadonlyMap<string, number>;
}

const EMPTY: Earlier = { before: new Map(), intakeNumbers: new Map() };

async function readEarlier(
  api: BrowserApi,
  customerId: string,
  intake: Pick<IntakeView, 'workItemId' | 'number'>,
): Promise<Earlier> {
  const intakes = await fetchIntakes(api, customerId, intake.workItemId);
  const approved = intakes
    .filter((other) => other.status === 'approved' && other.number < intake.number)
    .toSorted((a, b) => a.number - b.number);
  const details = await Promise.all(
    approved.map((other) => fetchIntake(api, customerId, other.id).catch(() => null)),
  );
  const before = new Map<string, DraftEntry>();
  // Oldest first: a later intake's restatement is the brief that stands.
  for (const detail of details) {
    const entries = detail?.proposal?.proposal.changeRequests ?? [];
    for (const row of detail?.changeRequests ?? []) {
      const entry = entries.find((e) => e.key === row.key);
      if (row.changeRequestId !== null && entry !== undefined)
        before.set(row.changeRequestId, entry);
    }
  }
  return { before, intakeNumbers: new Map(intakes.map((other) => [other.id, other.number])) };
}

export function useReworkContext(
  api: BrowserApi,
  customerId: string,
  intake: Pick<IntakeView, 'purpose' | 'workItemId' | 'number' | 'status'>,
): ReworkContext {
  const rework = intake.purpose === 'rework';
  const { workItemId, number, status } = intake;
  // Null until the first read is back; `approved`: read after approval.
  const [epic, setEpic] = useState<{
    view: WorkItemChangeRequestsView | null;
    approved: boolean;
  } | null>(null);
  const [earlier, setEarlier] = useState<Earlier>(EMPTY);

  // Read on the way in, and again once approved: the numbers of what it created, the version.
  const approved = status === 'approved';
  useEffect(() => {
    if (!rework) return;
    let live = true;
    void fetchWorkItemChangeRequests(api, customerId, workItemId).then(
      (view) => {
        if (live) setEpic({ view, approved });
      },
      () => {
        if (live) setEpic({ view: null, approved });
      },
    );
    return () => {
      live = false;
    };
  }, [rework, api, customerId, workItemId, approved]);

  useEffect(() => {
    if (!rework) return;
    let live = true;
    void readEarlier(api, customerId, { workItemId, number }).then(
      (read) => {
        if (live) setEarlier(read);
      },
      () => {
        // Without them a restated draft shows its new brief alone.
      },
    );
    return () => {
      live = false;
    };
  }, [rework, api, customerId, workItemId, number]);

  return {
    // The last read stands while the next one is on its way.
    epic: epic?.view ?? null,
    unread: epic !== null && epic.view === null,
    before: earlier.before,
    intakeNumbers: earlier.intakeNumbers,
  };
}
