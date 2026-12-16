'use client';

// The operator's controls for a change request — pause, resume, redo, cancel,
// delete, and restart (redo from the first step) for any started one — and the banners that say why one of them is greyed. Split out of
// `CrLiveView` (rogo-own-code-map §2.4); it is page chrome, so it belongs to
// `change-requests` and to no stage.

import { type BaseConflictSummary, workflowStuckSentence } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { HighLevelDesignModel } from '@/change-requests/components/high-level-design/view-model';
import type { ControlAct } from '@/change-requests/lib/controlAct';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { OfferedActions, OfferFormsProvider } from '@/shared/components/ui/offered-actions';
import { useOffers } from '@/shared/hooks/useOffers';
import { cn } from '@/shared/lib/utils';
import { type ControlSignal, restartCr, sendControl } from '../../lib/crControlClient';
import type {
  CrProblem,
  CrSnapshot,
  CrStatus,
  CrStop,
  ParkedGateView,
  WorkflowHealth,
} from '../../lib/snapshotTypes';
import { isWorkflowStuck, STUCK_CONTROL_TITLE } from '../../lib/workflowStuck';
import { BaseConflictPanel } from './base-conflict/BaseConflictPanel';
import { CrMoreActions } from './CrMoreActions';
import { ProblemBanner } from './ProblemBanner';
import { parkOfferForms } from './park-offer-forms';
import type { RestartOffer } from './RedoHost';

// Phase 10 — operator control bar, driven purely by `cr.status` (live via the
// `cr.state.changed` reducer). Pause/cancel are cooperative, so a click shows
// an optimistic `Pausing…/Resuming…/Cancelling…` label until the real status
// flip arrives over the socket and settles it (P10-D3/D13).
const ACTIVE_STATUSES = new Set<string>([
  'requirements',
  'design',
  'design_review',
  'planning',
  'plan_review',
  'implementation',
  'final_review',
]);

const ASKED = 'ring-2 ring-accent ring-offset-1 ring-offset-background';

// Blocked with no park on record (a snapshot from an older api): still a
// banner, never a bare word.
const UNKNOWN_PARK: CrProblem = {
  kind: 'blocked',
  reason: null,
  stepIndex: null,
  phaseId: null,
  activityType: null,
  activityRecordId: null,
  overridable: false,
  at: '',
};

// The merge conflict with the target branch a blocked park is
// (_plans/merge-conflict-with-main.md 3.3): its panel replaces the banner and
// carries Cancel; neither Override nor a plain Resume clears it.
function parkConflict(isBlocked: boolean, problem: CrProblem | null): BaseConflictSummary | null {
  if (!isBlocked || problem?.kind !== 'blocked') return null;
  return problem.conflict ?? null;
}

function pendingLabel(signal: ControlSignal): string {
  switch (signal) {
    case 'pause': {
      return 'Pausing…';
    }
    case 'resume': {
      return 'Resuming…';
    }
    case 'cancel': {
      return 'Cancelling…';
    }
  }
}

// A paused one: where it stopped (its stop point, or null for a person's pause), whether Resume
// undoes the pause, and whether the page's own main action shows.
function pauseShape(
  isPaused: boolean,
  stop: { readonly stoppedAt?: string | null } | null,
): { stoppedAt: string | null; offersResume: boolean; showsPrimary: boolean } {
  const stoppedAt = isPaused ? (stop?.stoppedAt ?? null) : null;
  const offersResume = isPaused && stoppedAt === null;
  return { stoppedAt, offersResume, showsPrimary: !offersResume && stoppedAt === null };
}

// What the park offers (_docs/features/next-actions.md): the one answer the banner shows and acts
// through — Resume or Revise again, Override, a round grant, Redo, Release — read again whenever the
// park or the projection moves; and the forms its offers that need input open.
function useParkOffers(input: {
  readonly projection: CrSnapshot['projection'] | undefined;
  readonly crId: string;
  readonly apiUrl: string;
  readonly accessToken: string;
  readonly status: CrStatus;
  readonly onRedo: (() => void) | undefined;
  readonly parkedGateLabel: string | null;
  readonly parkedGate: Parameters<typeof parkOfferForms>[1]['parkedGate'];
}) {
  const { projection, crId, apiUrl, accessToken, status, onRedo, parkedGateLabel, parkedGate } =
    input;
  const canonicalPark = projection?.state.park;
  const api = useMemo(() => ({ apiUrl, accessToken }), [apiUrl, accessToken]);
  const parkRef = useMemo(
    () => (canonicalPark == null ? null : { type: 'park', id: crId }),
    [canonicalPark, crId],
  );
  const parkOffers = useOffers(
    api,
    parkRef,
    `${canonicalPark?.id ?? ''}:${String(projection?.seq ?? '')}:${status}`,
  );
  const forms = useMemo(
    () =>
      parkOfferForms(onRedo, {
        gateLabel: parkedGateLabel,
        parkedGate,
        state: projection?.state ?? null,
      }),
    [onRedo, parkedGateLabel, parkedGate, projection?.state],
  );
  return { parkOffers, forms };
}

export function CrControlBar({
  status,
  projection,
  crId,
  apiUrl,
  accessToken,
  health,
  problem,
  problemStepLabel = null,
  problemReviewerLabel,
  awaitingHuman,
  ticketOpen,
  redoLabel = null,
  onRedo,
  parkedGateLabel,
  parkedGate = null,
  initialAct = null,
  primary = null,
  parkSuggestion = null,
  unblock = null,
  pausedBy = null,
  onRedone,
  onDeleted,
  stop = null,
  steppedInNote = null,
  restart = null,
  crNumber,
  highLevelDesign = null,
}: {
  readonly status: CrStatus;
  readonly projection?: CrSnapshot['projection'];
  readonly crId: string;
  readonly apiUrl: string;
  readonly accessToken: string;
  // Phase 10 — null for a draft or a terminal CR. While `stuck`, every
  // control but Delete is greyed: the workflow would accept the signal and
  // never execute it, and a button that does nothing is worse than none.
  readonly health: WorkflowHealth | null;
  // What failed, where and why — the snapshot's, read from storage, so a
  // fresh tab says it with no live event (failures-always-visible 2.3).
  readonly problem: CrProblem | null;
  // The step it parked on, as the rail names it.
  readonly problemStepLabel?: string | null;
  // A rejecting reviewer's name, as the rail names it.
  readonly problemReviewerLabel?: (activityType: string) => string;
  readonly awaitingHuman: boolean;
  // A person's ticket is open on it (`projectedTickets`): its panel, not the park's banner, is
  // the way forward.
  readonly ticketOpen: boolean;
  // Pause/Cancel/Delete need no step; Redo does. It rides in this row anyway
  // because this row is where an operator looks for "do something to this
  // change request" — but it names the step it would rewind to ("Redo from
  // Release Planner…"), because a Redo button that does not say what it
  // redoes is a trap. It opens the redo dialog (stage 4, 9a), which shows
  // what the redo replaces before anything happens. Null: nothing to redo.
  readonly redoLabel?: string | null;
  readonly onRedo?: () => void;
  // The name of the review gate the CR is parked on, and its parked view (a closer's statuses):
  // what the park's override form says (_plans/review-override.md). Null when it parked none.
  readonly parkedGateLabel: string | null;
  readonly parkedGate?: ParkedGateView | null;
  // The action the page was opened on; nothing when it is not offered.
  // (`redo` opens the redo dialog, which the page does.)
  readonly initialAct?: ControlAct | null;
  // The page's main action when it is not Resume — the step waiting on you, the
  // pull request — drawn as the dark button at the right end of the row.
  readonly primary?: ReactNode;
  // The suggestion beside a park (`ParkSuggestion`, _plans/jev/jev-pilots-implementation.md 4.5):
  // shown under the park's banner, never beside a merge conflict's panel. Advice only.
  readonly parkSuggestion?: ReactNode;
  // `unblock_cr`'s read and its act (`UnblockPanel`, _plans/dispatcher-keeps-work-moving.md 4.4):
  // under the banner of a stuck change request; it shows nothing when there is nothing for it.
  readonly unblock?: ReactNode;
  // Who paused it (`PausedByNote`, 5.3): shown while it is paused and not at its stop point.
  readonly pausedBy?: ReactNode;
  readonly onRedone: () => void;
  readonly onDeleted: () => void;
  // Its stop point (_plans/mvp-rework/10-cr-orchestration.md): while `stoppedAt` is set it waits
  // for its release into implementation — `paused`, but no person's pause: the bar offers Release
  // in place of Resume. Null without one.
  readonly stop?: CrStop | null;
  // Stepped in (04-join-any-session): who stepped in on which step, said under the row. On
  // `stepped_in` the row's main action is the page's own Carry on (`primary`), never a Resume.
  readonly steppedInNote?: string | null;
  // Restart = Redo from the first step (_plans/one-redo-always-available.md 4.2): the run the page
  // showed, sent as `expectedRunId`, why it is refused now, and the target branch it starts over
  // on. Null: not offered (a draft, a completed change request).
  readonly restart?: RestartOffer | null;
  // For the More menu (`CrMoreActions`): its title, and the high-level design it opens.
  readonly crNumber: number;
  readonly highLevelDesign?: HighLevelDesignModel | null;
}) {
  const [pending, setPending] = useState<ControlSignal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const prevStatus = useRef<CrStatus>(status);
  const { parkOffers, forms } = useParkOffers({
    projection,
    crId,
    apiUrl,
    accessToken,
    status,
    onRedo,
    parkedGateLabel,
    parkedGate,
  });

  // Settle the optimistic label once the authoritative status changes.
  useEffect(() => {
    if (prevStatus.current !== status) {
      setPending(null);
      prevStatus.current = status;
    }
  }, [status]);

  const act = useCallback(
    async (signal: ControlSignal): Promise<void> => {
      setPending(signal);
      setError(null);
      try {
        await sendControl(apiUrl, accessToken, crId, signal);
      } catch (error_) {
        setPending(null);
        setError(errorMessage(error_, 'control failed'));
      }
    },
    [apiUrl, accessToken, crId],
  );

  const isActive = ACTIVE_STATUSES.has(status);
  const isPaused = status === 'paused';
  // A park shows its banner and its offers. While a human ticket is open the workflow is parked in
  // `awaitVerdict`, which no resume signal reaches — the ticket panel is the way forward. Keyed on
  // the ticket, not on `awaitingHuman`: a review gate parked as not converging is the person's
  // (`yours`) with no ticket, and its banner is the only place its reason and its offers show
  // (prod nexus-pipeline CR-3).
  const isBlocked = status === 'blocked' && !ticketOpen;
  // A person stepped into a running step and has not carried on: no Pause, no Resume — Cancel,
  // Redo and the page's Carry on.
  const isSteppedIn = status === 'stepped_in';
  const stuck = isWorkflowStuck({ health });
  const conflict = parkConflict(isBlocked, problem);
  // The action the page was opened on (`?act=`): a person's pause's Resume is marked here; a
  // park's offer of that kind is marked, or its form opened, by the offers.
  const asked = useRef<ControlAct | null>(initialAct);
  const resumeRef = useRef<HTMLButtonElement>(null);
  const [marked, setMarked] = useState<ControlAct | null>(null);
  // Resume undoes a person's pause; at its stop point and on a park, the park's offers say what can
  // be done (Release, Resume, Override, …); else the page's own main action.
  const { stoppedAt, offersResume, showsPrimary } = pauseShape(isPaused, stop);
  useEffect(() => {
    const act = asked.current;
    if (act !== 'resume' || stuck || !offersResume) return;
    asked.current = null;
    setMarked('resume');
    resumeRef.current?.focus();
  }, [offersResume, stuck]);
  const offered = (
    <OfferFormsProvider forms={forms}>
      <OfferedActions
        offers={stuck || pending !== null ? [] : (parkOffers.offers ?? [])}
        onAct={parkOffers.act}
        onDone={() => {
          parkOffers.reload();
          onRedone();
        }}
        asked={initialAct}
      />
    </OfferFormsProvider>
  );
  // The controls sit on the header's primary line (a flex-wrap row); every
  // banner below is `basis-full` so it wraps onto its own line under that
  // row instead of squeezing in beside the title.
  const stuckBanner =
    health?.stuck === true ? (
      <div
        className="basis-full rounded border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        data-testid="workflow-stuck-banner"
      >
        {workflowStuckSentence(health)}
      </div>
    ) : null;

  const stuckTitle = stuck ? STUCK_CONTROL_TITLE : undefined;
  // Redo, Restart and Delete live in the More menu with the header's other less-used actions.
  // Redo and Restart act on a workflow that cannot replay too: the redo terminates the run and
  // starts the next one at the step (the CR-12 case), so neither is greyed while it is stuck.
  // `withRestart` false: the row shows Restart itself, as a closed change request's main action.
  const more = (withRedo: boolean, withRestart: boolean) => (
    <CrMoreActions
      crId={crId}
      crNumber={crNumber}
      api={{ apiUrl, accessToken }}
      highLevelDesign={highLevelDesign}
      redoLabel={withRedo ? redoLabel : null}
      onRedo={onRedo}
      restart={withRestart ? restart : null}
      onDeleted={onDeleted}
    />
  );
  const closedRedoable = status === 'failed' || status === 'cancelled';

  // draft / terminal — there is nothing to pause, resume or cancel, but the CR
  // can still be deleted. Returning null here was why a finished or abandoned
  // request had no way off the board at all.
  if (!isActive && !isPaused && !isBlocked && !awaitingHuman && !isSteppedIn) {
    return (
      <>
        <div className="flex flex-wrap items-center gap-2">
          {closedRedoable && restart !== null && (
            <RestartButton api={{ apiUrl, accessToken }} crId={crId} offer={restart} />
          )}
          {more(closedRedoable, false)}
          {primary}
        </div>
        {stuckBanner}
        {status === 'failed' && problem?.kind === 'failed' && (
          <ProblemBanner
            problem={problem}
            stepLabel={problemStepLabel}
            {...(problemReviewerLabel !== undefined && { reviewerLabel: problemReviewerLabel })}
          />
        )}
      </>
    );
  }

  const busy = pending !== null;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {busy ? (
          <>
            <span className="text-muted-foreground">{pendingLabel(pending)}</span>
            {more(true, true)}
          </>
        ) : (
          <>
            {isActive && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void act('pause')}
                disabled={stuck}
                title={stuckTitle}
              >
                Pause
              </Button>
            )}
            {/* A merge conflict's panel carries Cancel. */}
            {conflict === null && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void act('cancel')}
                disabled={stuck}
                title={stuckTitle}
              >
                Cancel
              </Button>
            )}
            {more(true, true)}
            {/* The main action, the dark button at the right end of the row
                (_plans/ui-consistency-pass.md). */}
            {offersResume && (
              <Button
                ref={resumeRef}
                type="button"
                size="sm"
                className={cn(marked === 'resume' && ASKED)}
                onClick={() => void act('resume')}
                disabled={stuck}
                title={stuckTitle}
              >
                Resume
              </Button>
            )}
            {showsPrimary ? primary : null}
          </>
        )}
        {error !== null && <span className="text-destructive">{error}</span>}
      </div>
      {stuckBanner}
      {isSteppedIn && (
        <Banner tone="info" className="basis-full" data-testid="stepped-in-banner">
          {steppedInNote ?? 'A person stepped into a running step.'} Carry it on from the step’s
          card.
        </Banner>
      )}
      {stoppedAt !== null && (
        <StopPointBanner stoppedAt={stoppedAt} explanation={stop?.explanation} />
      )}
      {stoppedAt !== null && <div className="basis-full">{offered}</div>}
      {isBlocked && conflict !== null && (
        <BaseConflictPanel
          crId={crId}
          conflict={conflict}
          stepLabel={problemStepLabel}
          stuck={stuck}
          busy={busy}
          onCancel={() => void act('cancel')}
        />
      )}
      {isBlocked && conflict === null && (
        <ProblemBanner
          problem={problem?.kind === 'blocked' ? problem : UNKNOWN_PARK}
          offered={offered}
          stepLabel={problemStepLabel}
          {...(problemReviewerLabel !== undefined && { reviewerLabel: problemReviewerLabel })}
        />
      )}
      {/* The suggestion chip and the unblock line share one row: neither earns its own. */}
      <div className="flex basis-full flex-wrap items-start gap-x-3 gap-y-1 empty:hidden">
        {isBlocked && conflict === null && parkSuggestion}
        {unblock}
      </div>
      {isPaused && stoppedAt === null && pausedBy}
    </>
  );
}

// Restart (`POST …/restart`): Redo from the first step in a new run, its intake kept, its open
// run terminated first, on the latest target branch: the branch starts over at its head
// (_plans/conversation-windows-and-detail-level.md 6.4). It names the run the page showed
// (`expectedRunId`); a refused one is greyed with the api's reason, and a refusal on send is said
// beside it. On the row only as a failed or cancelled change request's main action; otherwise
// it is in the More menu.
function RestartButton({
  api,
  crId,
  offer,
}: {
  readonly api: { apiUrl: string; accessToken: string };
  readonly crId: string;
  readonly offer: RestartOffer;
}) {
  const reasonId = useId();
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (): Promise<void> => {
    setRestarting(true);
    setError(null);
    try {
      await restartCr(api, crId, offer.runId);
    } catch (error_) {
      setError(errorMessage(error_, 'restart failed'));
    } finally {
      setRestarting(false);
    }
  };
  const refused = offer.refusal !== null;
  return (
    <>
      <span className="relative" title={refused ? `Cannot restart: ${offer.refusal}` : undefined}>
        <Button
          type="button"
          size="sm"
          onClick={() => void send()}
          disabled={restarting || refused}
          data-testid="restart-cr"
          aria-describedby={refused ? reasonId : undefined}
          title={
            refused
              ? undefined
              : `Start it over on the latest ${offer.targetBranch}: every step from its first runs again, its intake kept`
          }
        >
          {restarting ? 'Restarting…' : 'Restart'}
        </Button>
        {refused && (
          <span id={reasonId} className="sr-only">
            {`Cannot restart: ${offer.refusal}`}
          </span>
        )}
      </span>
      {error !== null && <span className="text-sm text-destructive">{error}</span>}
    </>
  );
}

function StopPointBanner({
  stoppedAt,
  explanation,
}: {
  readonly stoppedAt: string;
  readonly explanation: import('@rogo/api-schemas').StopPointExplanation | undefined;
}) {
  return (
    <div
      className="basis-full rounded border border-info/30 bg-info/10 px-3 py-2 text-sm text-info"
      data-testid="stop-point-banner"
    >
      Waiting for implementation since {formatSince(stoppedAt)}.{' '}
      {explanation === undefined
        ? 'Read the current offered actions to release this stop; admission is checked again.'
        : `${explanation.explanation} ${explanation.next}`}
    </div>
  );
}

// When it arrived at its stop, as a person reads it.
function formatSince(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : at.toLocaleString();
}
