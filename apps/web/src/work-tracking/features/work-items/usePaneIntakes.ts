'use client';

// The pane's intakes (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4f "Starting"): change request intake's intakes of the open work item,
// read from the browser (`crIntakeClient`), each as a row of the Change
// requests section, and what the pane does with them:
//
// - Start intake: starts one and opens it; if one is open after all (409
//   INTAKE_OPEN, naming it), opens that one
// - Continue intake opens the open one
// - what is left of a verdict half done, read from the intake and the work
//   item together: Close intake on a Canceled or Done work item, Go on as an
//   Epic once a `needs_epic` work item is an Epic
//
// They are read when the pane opens, whenever the page reads the work item's
// change requests again, and after each of these actions; an intake waiting
// on its questions is read whole each time, to count them. Nothing polls: a
// row says what the intake was doing when the pane last read it.

import type {
  IntakeQuestionView,
  IntakeView,
  WorkItem,
  WorkItemChangeRequestsView,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

import type {
  IntakeEntry,
  IntakeRowAction,
  IntakeRowView,
} from '@/change-requests/components/ChangeRequestsSection';
import {
  cancelIntake,
  closeIntake,
  continueAsEpic,
  fetchIntake,
  fetchIntakes,
  refusalOf,
  startIntake,
} from '@/change-requests/lib/crIntakeClient';
import type { BrowserApi } from '@/shared/lib/browserApi';
import { WORK_ITEM_STATUS } from '@/shared/lib/status';

import {
  createdBy,
  type HalfDone,
  halfDoneOf,
  heldBy,
  intakeEntryOf,
  intakeHref,
  intakeWords,
  isOpenIntake,
  waitsForPerson,
} from './paneIntakes';

interface IntakesRead {
  // Null when they could not be read.
  readonly intakes: IntakeView[] | null;
  // The waiting batch's unanswered questions, of each intake asking.
  readonly questionsWaiting: ReadonlyMap<string, number>;
}

interface Read extends IntakesRead {
  // What the read was made for: the page's read, and the pane's own rounds.
  readonly for: unknown;
  readonly round: number;
}

// The latest batch's unanswered questions.
function waitingCount(questions: readonly IntakeQuestionView[]): number {
  const last = Math.max(0, ...questions.map((q) => q.batch));
  return questions.filter((q) => q.batch === last && q.answer === null).length;
}

async function readIntakes(
  api: BrowserApi,
  customerId: string,
  workItemId: string,
): Promise<IntakesRead> {
  let intakes: IntakeView[];
  try {
    intakes = await fetchIntakes(api, customerId, workItemId);
  } catch {
    return { intakes: null, questionsWaiting: new Map() };
  }
  const counts = await Promise.all(
    intakes
      .filter((intake) => intake.status === 'asking')
      .map(async (intake): Promise<[string, number] | null> => {
        try {
          const detail = await fetchIntake(api, customerId, intake.id);
          return [intake.id, waitingCount(detail.questions)];
        } catch {
          return null;
        }
      }),
  );
  return {
    intakes,
    questionsWaiting: new Map(counts.filter((count) => count !== null)),
  };
}

// The open intake a 409 INTAKE_OPEN names.
function openNamedBy(error: unknown): Pick<IntakeView, 'number'> | null {
  const refusal = refusalOf(error);
  if (refusal?.code !== 'INTAKE_OPEN') return null;
  const details = refusal.details as { intake?: { number?: unknown } | null } | undefined;
  const number = details?.intake?.number;
  return typeof number === 'number' ? { number } : null;
}

// A new work item, or an Initiative: no intake to start.
function nothingToStart(): void {
  // nothing to start
}

export type PaneIntakes = ReturnType<typeof usePaneIntakes>;

export function usePaneIntakes({
  api,
  current,
  view,
  fromPage,
  confirm,
  onFlash,
  waitsOn = [],
}: {
  readonly api: BrowserApi;
  // The stored work item; null for a new one.
  readonly current: WorkItem | null;
  // Its change requests as the pane shows them: what approving created.
  readonly view: WorkItemChangeRequestsView | null;
  // What the page read: a newer read reads the intakes again too.
  readonly fromPage: unknown;
  // Leaving for the intake asks first when the pane has unsaved changes: the
  // intake reads the work item as saved.
  readonly confirm: (next: () => void) => void;
  readonly onFlash: (said: string) => void;
  // The work items it comes after that are not intaken yet, by number: Start intake waits for
  // them (stage 4, 7a; the screen's rule, `heldBy`).
  readonly waitsOn?: readonly string[];
}) {
  const router = useRouter();
  const [round, setRound] = useState(0);
  const [read, setRead] = useState<Read | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  // An Initiative has none: its change requests are its Epics'.
  const workItemId = current !== null && current.kind !== 'initiative' ? current.id : null;
  const customerId = current?.customerId ?? null;

  useEffect(() => {
    if (workItemId === null || customerId === null) return;
    let live = true;
    void readIntakes(api, customerId, workItemId).then((next) => {
      if (live) setRead({ ...next, for: fromPage, round });
    });
    return () => {
      live = false;
    };
  }, [api, customerId, workItemId, fromPage, round]);

  if (current === null || workItemId === null) {
    return {
      rows: [] as IntakeRowView[],
      entry: null,
      loaded: false,
      unread: false,
      busy,
      failure,
      start: nothingToStart,
      menu: null,
    };
  }

  const { displayNumber } = current;
  const open = (number: number): void => {
    router.push(intakeHref(displayNumber, number));
  };

  // No try/finally: the React Compiler leaves a component with one unoptimised.
  const start = async (): Promise<void> => {
    setBusy(true);
    setFailure(null);
    const outcome = await startIntake(api, current.customerId, current.id).then(
      (intake) => ({ ok: true as const, intake }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    if (outcome.ok) {
      open(outcome.intake.number);
      return;
    }
    setBusy(false);
    const already = openNamedBy(outcome.error);
    if (already === null) setFailure(errorMessage(outcome.error, 'Intake did not start.'));
    else open(already.number);
  };

  const finish = async (intake: IntakeView, done: HalfDone): Promise<void> => {
    if (done === null) return;
    setBusy(true);
    setFailure(null);
    const name = `Intake ${String(intake.number)}`;
    let call: Promise<unknown>;
    if (done.kind === 'epic') call = continueAsEpic(api, current.customerId, intake.id);
    else if (done.via === 'close') call = closeIntake(api, current.customerId, intake.id);
    else call = cancelIntake(api, current.customerId, intake.id);
    const outcome = await call.then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    setBusy(false);
    if (!outcome.ok) {
      setFailure(errorMessage(outcome.error, `${name} was not changed.`));
      return;
    }
    // Going on as an Epic runs the analyst again: the intake is where to be.
    if (done.kind === 'epic') {
      open(intake.number);
      return;
    }
    onFlash(`${name} ${done.via === 'close' ? 'closed' : 'cancelled'}`);
    setRound((was) => was + 1);
  };

  const actionOf = (intake: IntakeView): IntakeRowAction | null => {
    const done = halfDoneOf(intake, current);
    if (done === null) return null;
    const run = (): void => {
      void finish(intake, done);
    };
    if (done.kind === 'epic') {
      return { label: 'Go on as an Epic', note: `${displayNumber} is an Epic now`, onAction: run };
    }
    const status = WORK_ITEM_STATUS[current.status].label.toLowerCase();
    return {
      label: done.via === 'close' ? 'Close intake' : 'Cancel intake',
      note: `${displayNumber} is ${status}`,
      onAction: run,
    };
  };

  const intakes = read?.intakes ?? [];
  const rows: IntakeRowView[] = intakes
    .toSorted((a, b) => a.number - b.number)
    .map((intake) => ({
      id: intake.id,
      number: intake.number,
      href: intakeHref(displayNumber, intake.number),
      words: intakeWords(intake, {
        questionsWaiting: read?.questionsWaiting.get(intake.id) ?? null,
        created: createdBy(intake.id, view),
      }),
      waiting: waitsForPerson(intake),
      settled: !isOpenIntake(intake),
      action: actionOf(intake),
    }));

  const startNow = (): void => {
    confirm(() => {
      void start();
    });
  };
  // Nothing is offered until they are read: an open one may be among them.
  const kind = read === null ? null : intakeEntryOf(current, read.intakes, view);
  let entry: IntakeEntry | null = null;
  let menu: {
    readonly label: string;
    readonly onSelect: () => void;
    readonly held?: string | undefined;
  } | null = null;
  if (kind?.kind === 'continue') {
    const { number } = kind.intake;
    entry = { kind: 'continue', href: intakeHref(displayNumber, number) };
    menu = {
      label: 'Continue intake',
      onSelect: () => {
        confirm(() => {
          open(number);
        });
      },
    };
  } else if (kind?.kind === 'start') {
    entry = kind.another
      ? {
          kind: 'start',
          label: 'Start another intake',
          note: 'it is told about the change requests above',
          onStart: startNow,
        }
      : { kind: 'start', label: 'Start intake', onStart: startNow };
    const held = heldBy(waitsOn);
    menu =
      held === null
        ? { label: 'Start intake', onSelect: startNow }
        : { label: 'Start intake', onSelect: nothingToStart, held };
  }

  return {
    rows,
    entry,
    // Read at least once: what the section offers is known.
    loaded: read !== null,
    // The last read failed.
    unread: read !== null && read.intakes === null,
    busy,
    failure,
    start: startNow,
    menu,
  };
}
