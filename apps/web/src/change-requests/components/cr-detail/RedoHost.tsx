'use client';

// The change request page's one redo dialog (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 9a "Screens"): Redo on the control bar, Redo on a step's card, a Dispatcher's suggestion
// (`?act=redo&step=&from=&note=`) and the inputs check all open it, each filled in from what it
// knows. The page's redo requests are read here too, for the activity history and for the ref
// the old head is kept under.

import type {
  RedoTarget as DispatchRedoStep,
  RedoRequestView,
  RedoStepsView,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  RedoDialog,
  type RedoDialogFill,
  type RedoDone,
  type RedoTargetOption,
} from '@/change-requests/components/RedoDialog';
import type { RedoAsk } from '@/change-requests/lib/controlAct';
import { fetchRedoRequests, fetchRedoSteps } from '@/change-requests/lib/crControlClient';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { fetchInputsCheck } from '@/dispatch/lib/dispatchClient';
import type { BrowserApi } from '@/shared/lib/browserApi';

import {
  defaultRedoTarget,
  redoableTargets,
  redoTargets,
  targetAtStep,
  targetForDispatchStep,
  targetForStep,
} from './redoTargets';

/** How a redo is opened: from a step, or from what the Dispatcher said. */
export interface RedoOpen {
  // The step selected (a card, the control bar); its target is found from it.
  readonly step?: { readonly activityType: string; readonly phaseId: string | null } | null;
  // The step a redo request was for (Redo… on a conflicted one).
  readonly at?: { readonly stepIndex: number; readonly phaseId: string | null } | null;
  // The step a judgement or a suggestion names.
  readonly dispatchStep?: DispatchRedoStep | null;
  readonly instructions?: string;
  readonly updateBase?: boolean;
  readonly filledFrom?: string | null;
}

/** A step row's redo: its target's label, and why it is refused now (null: it can be redone). */
export interface StepRedo {
  readonly label: string;
  readonly refusal: string | null;
}

export interface RedoContextValue {
  // Whether the change request can be redone now: started, not completed, and a step the api
  // does not refuse.
  readonly offered: boolean;
  readonly open: (how: RedoOpen) => void;
  // The target a selected step is redone as; null when it has none.
  readonly targetOf: (activityType: string, phaseId: string | null) => RedoTargetOption | null;
  // The label of the step a judgement names; null when it names none this change request has.
  readonly dispatchLabel: (step: DispatchRedoStep | null) => string | null;
  // A step row's own redo, by the step's index in its definition and its phase (null: a CR step);
  // null when the list has no such step. It opens with `open({ at })`. Optional: a scope made
  // for a card alone may leave it out.
  readonly stepRedo?: (stepIndex: number, phaseId: string | null) => StepRedo | null;
}

const RedoContext = createContext<RedoContextValue | null>(null);

/** The page's redo dialog, or null outside a change request page (a card rendered alone). */
export function useRedo(): RedoContextValue | null {
  return useContext(RedoContext);
}

// Every started change request is redone — running, parked, unable to replay, failed or
// cancelled (_plans/one-redo-always-available.md): the api terminates its run and starts the next
// at the step. A draft never started; a completed one's work has landed.
const NEVER_REDONE = new Set(['draft', 'completed']);

/** Whether a redo can be asked for at all: started and not completed. */
export function redoOffered(snapshot: CrSnapshot): boolean {
  return !NEVER_REDONE.has(snapshot.changeRequest.status);
}

/** The time a judgement was made, for "filled in from the Dispatcher’s judgement of 10:31". */
export function judgementWords(at: string | null): string {
  if (at === null) return 'the Dispatcher’s judgement';
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return 'the Dispatcher’s judgement';
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  return `the Dispatcher’s judgement of ${time}`;
}

/**
 * The change request's redo requests, newest first; read again when `moved` changes (a step
 * recorded, a ticket opened or closed: a request is applied before its step's first record).
 */
export function useRedoRequests(api: BrowserApi, changeRequestId: string, moved: string) {
  const [requests, setRequests] = useState<readonly RedoRequestView[]>([]);
  const [reads, setReads] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `moved` and `reads` are the triggers — a change is what reads the list again
  useEffect(() => {
    const gone = new AbortController();
    fetchRedoRequests(api, changeRequestId).then(
      (rows) => {
        if (!gone.signal.aborted) setRequests(rows);
      },
      () => {
        // Best-effort: the history keeps what it has.
      },
    );
    return () => {
      gone.abort();
    };
  }, [api, changeRequestId, moved, reads]);
  const reload = useCallback(() => {
    setReads((n) => n + 1);
  }, []);
  return { requests, reload };
}

/** What the api's list of steps says now: the list, or why it could not be read. */
export interface RedoStepsRead {
  readonly view: RedoStepsView | null;
  readonly error: string | null;
}

/**
 * Every step of the change request's pipeline with its redo refusal, and the run a redo would
 * replace (`GET …/redo/steps`); read again when `moved` changes (the projection's generation and
 * seq: a step moved, a redo started the next run).
 */
export function useRedoSteps(api: BrowserApi, changeRequestId: string, moved: string) {
  const [read, setRead] = useState<RedoStepsRead>({ view: null, error: null });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `moved` is the trigger — a change is what reads the list again
  useEffect(() => {
    const gone = new AbortController();
    fetchRedoSteps(api, changeRequestId).then(
      (view) => {
        if (!gone.signal.aborted) setRead({ view, error: null });
      },
      (error: unknown) => {
        if (gone.signal.aborted) return;
        const message = errorMessage(error, 'it could not be read');
        // The last list read stays; the error says it may be out of date.
        setRead((prev) => ({ view: prev.view, error: message }));
      },
    );
    return () => {
      gone.abort();
    };
  }, [api, changeRequestId, moved]);
  return read;
}

/**
 * The control bar's Restart (Redo from the first step): the run to name, why it is refused, and
 * the target branch it starts over on (_plans/conversation-windows-and-detail-level.md 6.4).
 */
export interface RestartOffer {
  readonly runId: string | null;
  readonly refusal: string | null;
  readonly targetBranch: string;
}

/**
 * Restart for a started, not completed change request; null when it is not offered. Refused as
 * the api says (`RedoStepsView.restart`): one stranded on an older workflow version lists no step
 * and is restarted all the same.
 */
export function restartOffer(snapshot: CrSnapshot, read: RedoStepsRead): RestartOffer | null {
  if (!redoOffered(snapshot)) return null;
  const { targetBranch } = snapshot.changeRequest;
  const { view } = read;
  if (view === null) {
    return {
      runId: null,
      refusal:
        read.error === null
          ? 'Reading whether it can be restarted…'
          : `Whether it can be restarted could not be read: ${read.error}`,
      targetBranch,
    };
  }
  // The api's own word: a redo from the first step, or a stranded one's restart (no step listed).
  return { runId: view.runId, refusal: view.restart.refusal?.says ?? null, targetBranch };
}

interface OpenFill extends RedoDialogFill {
  readonly id: number;
}

export interface RedoHostOptions {
  readonly api: BrowserApi;
  readonly snapshot: CrSnapshot;
  // The api's list of steps with their refusals (`useRedoSteps`); null until it is read.
  readonly redoSteps: RedoStepsView | null;
  readonly requests: readonly RedoRequestView[];
  // What the page was opened with (`?act=redo`); null when it was not.
  readonly initialAsk: RedoAsk | null;
  // The change request's work item ("E-3"), for a reworked plan's note.
  readonly workItemNumber: string | null;
  readonly onRedone: (done: RedoDone) => void;
}

/**
 * The page's redo: what opens the dialog, for the page itself and (through `RedoScope`) for the
 * cards under it, and the dialog to render once.
 */
export function useRedoHost({
  api,
  snapshot,
  redoSteps,
  requests,
  initialAsk,
  workItemNumber,
  onRedone,
}: RedoHostOptions): { readonly redo: RedoContextValue; readonly dialog: ReactNode } {
  const [fill, setFill] = useState<OpenFill | null>(null);
  // Every step, refused or not (the rows say why), and the ones a redo is sent from.
  const allTargets = useMemo(() => redoTargets(snapshot, redoSteps), [snapshot, redoSteps]);
  const targets = useMemo(() => redoableTargets(allTargets), [allTargets]);
  const offered = redoOffered(snapshot) && targets.length > 0;
  const cr = snapshot.changeRequest;

  const open = useCallback(
    (how: RedoOpen) => {
      if (!offered) return;
      const target =
        (how.step == null
          ? null
          : targetForStep(targets, how.step.activityType, how.step.phaseId)) ??
        (how.at == null ? null : targetAtStep(targets, how.at.stepIndex, how.at.phaseId)) ??
        targetForDispatchStep(snapshot, targets, how.dispatchStep ?? null) ??
        defaultRedoTarget(snapshot, targets);
      if (target === null) return;
      setFill({
        id: Date.now(),
        targetKey: target.key,
        instructions: how.instructions ?? '',
        updateBase: how.updateBase ?? false,
        filledFrom: how.filledFrom ?? null,
      });
    },
    [offered, targets, snapshot],
  );

  // `?act=redo`, once: a judgement's note is read from the inputs check, a reworked plan's
  // comes in the link. Opened after it is read, so the person never sees it change; a live
  // update meanwhile does not stop it (the latest `open` is used).
  const asked = useRef(initialAsk);
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  useEffect(() => {
    const ask = asked.current;
    if (ask === null || !offered) return;
    asked.current = null;
    const from = async (): Promise<RedoOpen> => {
      // From the Dispatcher, main is to be taken in first; a person's own redo leaves it off.
      const base: RedoOpen = {
        dispatchStep: ask.step,
        step: ask.activityType === null ? null : { activityType: ask.activityType, phaseId: null },
        updateBase: ask.judgementId !== null || ask.note !== null,
      };
      if (ask.note !== null) {
        return {
          ...base,
          instructions: ask.note,
          filledFrom:
            workItemNumber === null ? 'the Dispatcher’s note' : `${workItemNumber}’s new plan`,
        };
      }
      if (ask.judgementId === null) return base;
      try {
        const check = await fetchInputsCheck(api, cr.id, { fresh: false });
        const finding = check.finding;
        if (finding?.kind === 'landed' && finding.judgement.id === ask.judgementId) {
          return {
            ...base,
            dispatchStep: ask.step ?? finding.judgement.redo,
            instructions: finding.judgement.note ?? '',
            filledFrom: judgementWords(finding.judgement.at),
          };
        }
      } catch {
        // The judgement could not be read: the dialog opens on its step alone.
      }
      // `from` names no judgement the inputs check holds: before one exists the Dispatcher's
      // link carries the landed head's sha instead (_plans/functional-areas/
      // functional-area-hierarchy.md, 5.5). The dialog opens on its step with main ticked, and
      // claims no fill.
      return base;
    };
    void from().then((how) => {
      openRef.current(how);
    });
  }, [api, cr.id, offered, workItemNumber]);

  const targetOf = useCallback(
    (activityType: string, phaseId: string | null) =>
      offered ? targetForStep(targets, activityType, phaseId) : null,
    [offered, targets],
  );
  const dispatchLabel = useCallback(
    (step: DispatchRedoStep | null) =>
      offered ? (targetForDispatchStep(snapshot, targets, step)?.label ?? null) : null,
    [offered, snapshot, targets],
  );
  const started = redoOffered(snapshot);
  const stepRedo = useCallback(
    (stepIndex: number, phaseId: string | null): StepRedo | null => {
      if (!started) return null;
      const target = targetAtStep(allTargets, stepIndex, phaseId);
      if (target === null) return null;
      return { label: target.label, refusal: target.refusal?.says ?? null };
    },
    [started, allTargets],
  );
  const redo = useMemo(
    () => ({ offered, open, targetOf, dispatchLabel, stepRedo }),
    [offered, open, targetOf, dispatchLabel, stepRedo],
  );
  const nextRequestNumber = Math.max(0, ...requests.map((r) => r.number)) + 1;

  const dialog =
    fill === null ? null : (
      <RedoDialog
        key={fill.id}
        api={api}
        changeRequest={{
          id: cr.id,
          crNumber: cr.crNumber,
          title: cr.title,
          targetBranch: cr.targetBranch,
        }}
        targets={targets}
        fill={fill}
        nextRequestNumber={nextRequestNumber}
        onClose={() => {
          setFill(null);
        }}
        onRedone={(done) => {
          setFill(null);
          onRedone(done);
        }}
      />
    );
  return { redo, dialog };
}

/** Hands the page's redo to the cards under it (a step card's Redo, a conflicted request's). */
export function RedoScope({
  redo,
  children,
}: {
  readonly redo: RedoContextValue;
  readonly children: ReactNode;
}) {
  return <RedoContext.Provider value={redo}>{children}</RedoContext.Provider>;
}

/** The redo host and its scope in one, for a tree that has no page around it. */
export function RedoProvider({
  children,
  ...options
}: RedoHostOptions & { readonly children: ReactNode }) {
  const { redo, dialog } = useRedoHost(options);
  return (
    <RedoScope redo={redo}>
      {children}
      {dialog}
    </RedoScope>
  );
}
