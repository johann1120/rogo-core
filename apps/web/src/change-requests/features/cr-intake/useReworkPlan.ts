'use client';

// "Rework plan" on an Epic's pane (_plans/initiatives-and-epics/detailed-design-stage4.md, 9b "Who
// starts a rework"): offered on an open Epic with a plan, in the pane's ⋯ and on the plan's line
// of its Change requests. It opens `ReworkPlanDialog`; Start rework starts the rework intake and
// opens it, asking first when the pane has unsaved changes (the intake reads the Epic as saved).
//
// The Dispatcher suggests one when a judgement on a draft of the Epic says its brief is out of
// date: `/work-items?item=E-3&act=rework&from=<judgementId>` opens the dialog on the pane, the
// reason filled in from that judgement (read from the Dispatcher's report) until the person
// types. Closing the dialog takes `act` and `from` out of the URL, so a reload does not reopen it.

import type { IntakeView, WorkItem, WorkItemChangeRequestsView } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { refusalOf, startIntake } from '@/change-requests/lib/crIntakeClient';
import { fetchDispatchReport } from '@/dispatch/lib/dispatchClient';
import { useUrlState } from '@/shared/hooks/useUrlState';
import type { BrowserApi } from '@/shared/lib/browserApi';

import type { ReworkPlanDialogProps, ReworkRefusal } from './ReworkPlanDialog';
import { type JudgedReason, reasonFromJudgement, reworkDialogHint } from './rework-words';

// The intake's page: `/work-items/E-3/intake/2`.
export function reworkIntakeHref(displayNumber: string, number: number): string {
  return `/work-items/${encodeURIComponent(displayNumber)}/intake/${String(number)}`;
}

// Why the api refused, in words, with the open intake to go to when that was it.
export function reworkRefusalOf(error: unknown, workItemRef: string): ReworkRefusal {
  const refusal = refusalOf(error);
  if (refusal === null) {
    const why = errorMessage(error, '');
    return {
      text:
        why === '' ? 'The rework did not start. Try again.' : `The rework did not start: ${why}`,
    };
  }
  switch (refusal.code) {
    case 'INTAKE_OPEN': {
      const details = refusal.details as { intake?: { number?: unknown } | null } | undefined;
      const number = details?.intake?.number;
      return typeof number === 'number'
        ? {
            text: `Intake ${String(number)} of ${workItemRef} is still open. Finish or cancel it, then rework the plan.`,
            openIntake: { number, href: reworkIntakeHref(workItemRef, number) },
          }
        : {
            text: `An intake of ${workItemRef} is still open. Finish or cancel it, then rework the plan.`,
          };
    }
    case 'REWORK_NEEDS_PLAN': {
      return { text: `${workItemRef} has no plan yet. Start an intake to make one.` };
    }
    case 'WORK_ITEM_CLOSED': {
      return { text: `${workItemRef} is closed: reopen it to rework its plan.` };
    }
    default: {
      return { text: `The rework did not start: ${refusal.message}` };
    }
  }
}

// What the pane's ⋯ offers.
export interface ReworkMenuItem {
  readonly label: string;
  readonly description: string;
  readonly onSelect: () => void;
}

export interface ReworkPlan {
  // Offered: an open Epic with a plan.
  readonly offered: boolean;
  readonly menu: ReworkMenuItem | null;
  readonly openDialog: () => void;
  readonly dialog: ReworkPlanDialogProps;
}

interface Prefill {
  readonly from: string;
  // Null: the finding could not be read, or no longer holds that judgement.
  readonly judged: JudgedReason | null;
}

export function useReworkPlan({
  api,
  current,
  view,
  confirm,
}: {
  readonly api: BrowserApi;
  // The stored work item; null for a new one.
  readonly current: WorkItem | null;
  // Its change requests and, on an Epic, its plan.
  readonly view: WorkItemChangeRequestsView | null;
  // Leaving for the intake asks first when the pane has unsaved changes.
  readonly confirm: (next: () => void) => void;
}): ReworkPlan {
  const router = useRouter();
  const url = useUrlState();
  const [chosen, setChosen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  // What the person typed; null until they type, while the Dispatcher's reason stands in.
  const [typed, setTyped] = useState<string | null>(null);
  const [prefill, setPrefill] = useState<Prefill | null>(null);
  const [missing, setMissing] = useState(false);
  const [refusal, setRefusal] = useState<ReworkRefusal | null>(null);
  const [busy, setBusy] = useState(false);

  const epic = current !== null && current.kind === 'epic' ? current : null;
  const open = epic !== null && epic.status !== 'done' && epic.status !== 'canceled';
  const offered = open && view?.plan !== null && view?.plan !== undefined;
  // The Dispatcher's link names this Epic: the pane is keyed by it.
  const linked = epic !== null && url.get('act') === 'rework' && !dismissed;
  const from = linked ? url.get('from') : null;
  const customerId = epic?.customerId ?? null;

  useEffect(() => {
    if (from === null || customerId === null) return;
    let live = true;
    void fetchDispatchReport(api, customerId).then(
      (report) => {
        if (live) setPrefill({ from, judged: reasonFromJudgement(report, from) });
      },
      () => {
        if (live) setPrefill({ from, judged: null });
      },
    );
    return () => {
      live = false;
    };
  }, [api, customerId, from]);

  const judged = prefill !== null && prefill.from === from ? prefill.judged : null;
  const reason = typed ?? judged?.reason ?? '';
  const ref = current?.displayNumber ?? '';

  const close = (): void => {
    setChosen(false);
    setDismissed(true);
    setTyped(null);
    setMissing(false);
    setRefusal(null);
    if (url.get('act') === 'rework') {
      url.set({ act: null, from: null }, { history: 'replace', shallow: true });
    }
  };

  // No try/finally: the React Compiler leaves a component with one unoptimised.
  const start = async (workItem: WorkItem, text: string): Promise<void> => {
    setBusy(true);
    setRefusal(null);
    const outcome = await startIntake(api, workItem.customerId, workItem.id, { reason: text }).then(
      (intake: IntakeView) => ({ ok: true as const, intake }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    if (outcome.ok) {
      router.push(reworkIntakeHref(workItem.displayNumber, outcome.intake.number));
      return;
    }
    setBusy(false);
    setRefusal(reworkRefusalOf(outcome.error, workItem.displayNumber));
  };

  const onStart = (): void => {
    const text = reason.trim();
    if (text === '') {
      setMissing(true);
      return;
    }
    setMissing(false);
    if (epic === null) return;
    confirm(() => {
      void start(epic, text);
    });
  };

  const openDialog = (): void => {
    setChosen(true);
    setDismissed(false);
  };

  const version = view?.plan?.version ?? null;
  return {
    offered,
    menu: offered
      ? {
          label: 'Rework plan',
          description: 'An intake writes the next plan version; drafts follow it',
          onSelect: openDialog,
        }
      : null,
    openDialog,
    dialog: {
      open: epic !== null && (chosen || linked),
      onClose: close,
      workItemRef: ref,
      reason,
      onReason: (next) => {
        setTyped(next);
        if (next.trim() !== '') setMissing(false);
      },
      hint: reworkDialogHint(ref, view),
      planName: version === null ? 'the plan' : `plan v${String(version)}`,
      filledFrom: typed === null && judged !== null ? judged.changeRequest : null,
      findingUnread: from !== null && prefill?.from === from && prefill.judged === null,
      missing,
      refusal,
      busy,
      onStart,
    },
  };
}
