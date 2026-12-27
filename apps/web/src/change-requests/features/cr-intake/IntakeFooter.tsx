'use client';

// The intake's footer (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4f "Footer" and "The verdicts"): what is open, in words, and the
// alternatives the state offers — for proceed, what approving creates, starts
// and accepts and how far each base moved; for the other verdicts, a word back
// to the analyst; after approval, where the change requests went.
//
// The state's main action — Approve, Make it an Epic, Mark it a duplicate,
// Continue creating, Open CR-x — is `IntakePrimary`, which the page puts at the
// right end of its header like every page's (_plans/ui-consistency-pass.md).

import type { ApprovedChangeRequest, IntakeDetail, Proposal } from '@rogo/api-schemas';
import Link from 'next/link';
import { useEffect } from 'react';

import { changeRequestHref } from '@/change-requests/components/ChangeRequestRef';
import { Button } from '@/shared/components/ui/button';
import { Kbd } from '@/shared/components/ui/kbd';

import {
  type ApproveWords,
  approveWords,
  mustBeSubmittedAgain,
  ownerShapeOf,
  runWords,
  shapeWords,
} from './intake-words';

export interface IntakeFooterActions {
  readonly approve: () => Promise<void>;
  readonly makeEpic: () => Promise<void>;
  readonly continueAsEpic: () => Promise<void>;
  readonly markDuplicate: () => Promise<void>;
  readonly cancelWontDo: () => Promise<void>;
  readonly leaveToDo: () => Promise<void>;
  readonly closeIntake: () => Promise<void>;
  readonly tellAnalyst: (text: string) => Promise<void>;
  // "Run the analyst again" (_plans/intake-reruns-and-ask-about-intake.md, 2.4).
  readonly rerun: () => Promise<void>;
  // "Keep as one change request" (3.6): the person's shape, which the analyst is then held to.
  readonly keepAsOne: () => Promise<void>;
}

// A rework's words (stage 4, 9b), from `rework-words`.
export interface ReworkFooter {
  // "Approve plan v2".
  readonly label: string;
  // What approving records, restates, cancels, creates and tells.
  readonly accepts: string;
  // After approval: what it did.
  readonly outcome: string;
  // The plan as it stands: "plan v1".
  readonly current: string;
}

export interface IntakeFooterProps {
  readonly detail: IntakeDetail;
  readonly workItemRef: string;
  readonly workItemKind: string;
  // A submitted, whole proposal; null before submit.
  readonly proposal: Proposal | null;
  readonly moved: readonly string[];
  readonly busy: boolean;
  readonly error: string | null;
  readonly created: readonly ApprovedChangeRequest[];
  // `CR-51` for a created CR's id, when its number is known.
  readonly crLabel: (changeRequestId: string) => string;
  readonly repositoryName: (id: string) => string;
  readonly duplicateTarget: string | null;
  readonly actions: IntakeFooterActions;
  // Set on a rework of an Epic's plan.
  readonly rework?: ReworkFooter | null | undefined;
  // What the intake offers now (_plans/next-actions.md 7.4): an action is shown only when the
  // intake subject offers its kind. Null or absent while not read: the footer reads its status.
  readonly offered?: ReadonlySet<string> | null;
}

// Whether the intake offers this kind (an offer read), or nothing is read yet.
const offers = (props: IntakeFooterProps, kind: string): boolean =>
  props.offered == null || props.offered.has(kind);

function Bar({ children }: { readonly children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 border-t bg-card px-4 py-3 text-sm">
      {children}
    </div>
  );
}

// ⌘↵ approves the version on screen.
function useApproveShortcut(onApprove: () => Promise<void>): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        void onApprove();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [onApprove]);
}

// What approving creates, starts and accepts: Approve itself is the header's.
function Approve({
  words,
  moved,
}: {
  readonly words: ApproveWords;
  readonly moved: readonly string[];
}) {
  return (
    <span className="flex flex-1 flex-col">
      <span>Nothing open. {words.creates}</span>
      {words.starts !== null && <span className="text-muted-foreground">{words.starts}</span>}
      {moved.map((line) => (
        <span key={line} className="text-muted-foreground">
          {line}; the branch is cut from the new head.
        </span>
      ))}
    </span>
  );
}

const SUBMIT_AGAIN = 'Submit the proposal again.';

// A version from before the owner's needs were written: it cannot be approved as it is.
function SubmitAgainBar(props: IntakeFooterProps) {
  return (
    <Bar>
      <span className="flex-1" data-testid="intake-submit-again">
        This version must be submitted again: it does not say what you need, so it cannot be
        approved.
      </span>
      {errorLine(props.error)}
      <SubmitAgainButton {...props} />
    </Bar>
  );
}

function SubmitAgainButton({ busy, actions }: Pick<IntakeFooterProps, 'busy' | 'actions'>) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={busy}
      onClick={() => {
        void actions.tellAnalyst(SUBMIT_AGAIN);
      }}
    >
      Have the analyst submit it again
    </Button>
  );
}

// The approve button the header carries, ⌘↵ on it.
function ApproveButton({
  label,
  busy,
  version,
  onApprove,
}: {
  readonly label: string;
  readonly busy: boolean;
  readonly version: number;
  readonly onApprove: () => Promise<void>;
}) {
  useApproveShortcut(onApprove);
  return (
    <Button
      type="button"
      size="sm"
      disabled={busy}
      onClick={() => {
        void onApprove();
      }}
      title={`Approves version ${String(version)}, the one on screen`}
    >
      {label}
      <Kbd
        aria-hidden="true"
        className="ml-1 border-primary-foreground/35 bg-transparent text-primary-foreground/70"
      >
        ⌘↵
      </Kbd>
    </Button>
  );
}

function BackTo({ workItemRef }: { readonly workItemRef: string }) {
  return (
    <Button asChild variant="outline" size="sm">
      <Link href={`/work-items?item=${encodeURIComponent(workItemRef)}`}>
        Back to {workItemRef}
      </Link>
    </Button>
  );
}

// What became of them. A single change request starts at approval when its turn has come. An
// Epic's plan starts none (_plans/functional-areas/functional-area-hierarchy.md, 1.8): they are
// ready, and the Dispatcher starts each when its turn comes, or a person does. (An Epic approved
// before that may have started some; its words stay as they were.) A single one whose start
// approval refused (it overlaps started work, or comes after something unfinished) has not
// started: it waits, and its work item is where to start it.
function approvedWords(epic: boolean, total: number, started: number): string {
  if (epic && started === 0) {
    return total === 1
      ? ' It is ready: the Dispatcher starts it when its turn comes, or you can start it yourself.'
      : ' They are ready: the Dispatcher starts each when its turn comes, or you can start one yourself.';
  }
  if (!epic && started === 0) {
    return total === 1
      ? ' It has not started: it waits for started work it overlaps, or for what it comes after. Start it from its work item.'
      : ' None has started: each waits for started work it overlaps, or for what it comes after. Start them from their work item.';
  }
  return (
    (started > 0 ? ' Design has started.' : '') +
    (started < total ? ` ${String(total - started)} wait for the ones before them.` : '')
  );
}

function ApprovedBar({ detail, workItemRef, crLabel }: IntakeFooterProps) {
  const ids = detail.changeRequests.flatMap((c) =>
    c.changeRequestId === null ? [] : [c.changeRequestId],
  );
  const started = detail.changeRequests.filter((c) => c.startedAt !== null);
  return (
    <Bar>
      <span className="flex-1">
        Created {ids.map((id) => crLabel(id)).join(', ')}.
        {approvedWords(detail.intake.kind === 'epic', ids.length, started.length)}
      </span>
      <BackTo workItemRef={workItemRef} />
    </Bar>
  );
}

// A rework, submitted: what approving does, and Approve plan v2 beside Back to E-3.
function ReworkApprove({
  words,
  workItemRef,
  error,
}: {
  readonly words: ReworkFooter;
  readonly workItemRef: string;
  readonly error: React.ReactNode;
}) {
  return (
    <Bar>
      <span className="min-w-56 flex-1 text-xs leading-5 text-muted-foreground">
        {words.accepts}
      </span>
      {error}
      <BackTo workItemRef={workItemRef} />
    </Bar>
  );
}

// A rework whose analyst proposes no new plan: keep the plan, or ask again.
function ReworkNoPlan({
  words,
  workItemRef,
  busy,
  actions,
  error,
}: {
  readonly words: ReworkFooter;
  readonly workItemRef: string;
  readonly busy: boolean;
  readonly actions: IntakeFooterActions;
  readonly error: React.ReactNode;
}) {
  return (
    <Bar>
      <span className="flex-1">
        The analyst proposes keeping {words.current} of {workItemRef} as it is.
      </span>
      {error}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => {
          void actions.tellAnalyst('Rework the plan anyway: propose its next version.');
        }}
      >
        Rework anyway
      </Button>
    </Bar>
  );
}

// A rework, approved: what it recorded, restated, cancelled, created and told, and who starts them.
function ReworkApproved({
  words,
  workItemRef,
}: {
  readonly words: ReworkFooter;
  readonly workItemRef: string;
}) {
  return (
    <Bar>
      <span role="status" className="flex-1">
        {words.outcome}
      </span>
      <BackTo workItemRef={workItemRef} />
    </Bar>
  );
}

// What is open while the analyst works or the person answers. "Still working" only while a run
// is live (2.3); otherwise what to do next.
function openWords(detail: IntakeDetail): string {
  const { status } = detail.intake;
  if (status === 'asking') {
    const waiting = detail.questions.filter((q) => q.answer === null).length;
    return `${String(waiting)} question${waiting === 1 ? '' : 's'} waiting for your answers`;
  }
  if (status === 'approving') return 'Creating the change requests…';
  const run = runWords(detail.intake);
  if (run.working) return 'The analyst is still working.';
  return `${run.words}: run the analyst again to carry on from its last draft.`;
}

function WorkingBar(props: IntakeFooterProps) {
  const { detail, error, busy, actions } = props;
  const { status } = detail.intake;
  const approving = status === 'approving';
  const rerun =
    status !== 'asking' && !approving && runWords(detail.intake).rerun && offers(props, 'rerun');
  return (
    <Bar>
      <span className="flex-1" data-testid="intake-run-words">
        {openWords(detail)}
      </span>
      {error !== null && <span className="text-destructive">{error}</span>}
      {rerun ? (
        <RerunButton busy={busy} actions={actions} />
      ) : (
        !approving && (
          <span className="text-xs text-muted-foreground">
            You can approve once the analyst submits.
          </span>
        )
      )}
    </Bar>
  );
}

function RerunButton({
  busy,
  actions,
}: {
  readonly busy: boolean;
  readonly actions: IntakeFooterActions;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={busy}
      data-testid="intake-rerun"
      onClick={() => {
        void actions.rerun();
      }}
    >
      Run the analyst again
    </Button>
  );
}

// A needs_epic verdict is a suggestion; the shape is the person's
// (_plans/intake-reruns-and-ask-about-intake.md, 3.6): Keep as one change request here, Go on as an
// Epic in the header. A shape they decided shows as theirs.
function NeedsEpicBar({
  detail,
  workItemRef,
  count,
  busy,
  actions,
  error,
}: {
  readonly detail: IntakeDetail;
  readonly workItemRef: string;
  readonly count: number;
  readonly busy: boolean;
  readonly actions: IntakeFooterActions;
  readonly error: React.ReactNode;
}) {
  const owner = ownerShapeOf(detail.decisions);
  return (
    <Bar>
      <span className="flex flex-1 flex-col" data-testid="intake-shape-words">
        <span>
          The analyst suggests an Epic ({String(count)} change requests). Keep {workItemRef} as one
          change request, or go on as an Epic.
        </span>
        {owner !== null && (
          <span className="text-muted-foreground">
            You decided {shapeWords(owner.shape)}
            {owner.carried ? ' in an earlier intake' : ''}.
          </span>
        )}
      </span>
      {error}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        data-testid="intake-keep-one"
        onClick={() => {
          void actions.keepAsOne();
        }}
      >
        Keep as one change request
      </Button>
    </Bar>
  );
}

// The footer's error line, when there is one.
function errorLine(message: string | null) {
  return message === null ? null : <span className="text-destructive">{message}</span>;
}

// A failed intake: nothing was created; where offered, it can run again.
function FailedBar(props: IntakeFooterProps) {
  const { detail, actions, busy, workItemRef } = props;
  const { intake } = detail;
  return (
    <Bar>
      <span className="flex-1 text-destructive" data-testid="intake-failed">
        This intake failed{intake.failureReason === null ? '' : `: ${intake.failureReason}`}.
        Nothing was created.
      </span>
      {errorLine(props.error)}
      {runWords(intake).rerun && offers(props, 'rerun') && (
        <RerunButton busy={busy} actions={actions} />
      )}
      <BackTo workItemRef={workItemRef} />
    </Bar>
  );
}

export function IntakeFooter(props: IntakeFooterProps) {
  const { detail, proposal, actions, busy, workItemRef } = props;
  const { intake } = detail;
  const error = errorLine(props.error);

  const { rework } = props;
  if (intake.status === 'approved') {
    return rework === undefined || rework === null ? (
      <ApprovedBar {...props} />
    ) : (
      <ReworkApproved words={rework} workItemRef={workItemRef} />
    );
  }
  if (intake.status === 'failed') return <FailedBar {...props} />;
  if (['closed', 'cancelled'].includes(intake.status)) {
    return (
      <Bar>
        <span className="flex-1 text-muted-foreground">
          This intake is {intake.status}. Nothing was created.
        </span>
        <BackTo workItemRef={workItemRef} />
      </Bar>
    );
  }
  if (intake.status !== 'submitted' || proposal === null) return <WorkingBar {...props} />;
  if (rework !== undefined && rework !== null) {
    return proposal.verdict.outcome === 'proceed' ? (
      <ReworkApprove words={rework} workItemRef={workItemRef} error={error} />
    ) : (
      <ReworkNoPlan
        words={rework}
        workItemRef={workItemRef}
        busy={busy}
        actions={actions}
        error={error}
      />
    );
  }

  switch (proposal.verdict.outcome) {
    case 'proceed': {
      if (mustBeSubmittedAgain(detail.intake, proposal)) return <SubmitAgainBar {...props} />;
      return (
        <Bar>
          {offers(props, 'approve') ? (
            <Approve
              words={approveWords(proposal, detail.decisions, props.repositoryName)}
              moved={props.moved}
            />
          ) : null}
          {error}
        </Bar>
      );
    }
    case 'needs_epic': {
      return (
        <NeedsEpicBar
          detail={detail}
          workItemRef={workItemRef}
          count={proposal.changeRequests.length}
          busy={busy}
          actions={actions}
          error={error}
        />
      );
    }
    case 'duplicate_of': {
      const target = props.duplicateTarget ?? 'the work it names';
      return (
        <Bar>
          <span className="flex-1">
            The analyst proposes no change request: {workItemRef} looks like a duplicate of {target}
            .
          </span>
          {error}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              void actions.tellAnalyst(`It is not a duplicate of ${target}.`);
            }}
          >
            It is not a duplicate
          </Button>
        </Bar>
      );
    }
    case 'reject':
    case 'defer': {
      return (
        <Bar>
          <span className="flex-1">The analyst recommends not doing {workItemRef} now.</span>
          {error}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              void actions.tellAnalyst('Go on anyway: shape the change request.');
            }}
          >
            Go on anyway
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              void actions.leaveToDo();
            }}
          >
            Leave it To Do
          </Button>
        </Bar>
      );
    }
  }
}

// The state's main action, for the page's header (_plans/ui-consistency-pass.md):
// approve — naming what it creates — for proceed, with ⌘↵; make it an Epic or go
// on as one; mark it a duplicate; cancel it as Won't do for reject and defer;
// keep a rework's plan when it proposes none; continue creating once an approve
// stopped; open what approving created. Nothing while the analyst works.
export function IntakePrimary(props: IntakeFooterProps) {
  const { intake } = props.detail;
  const rework = props.rework ?? null;
  if (intake.status === 'approved') return rework === null ? openCreated(props) : null;
  if (intake.status === 'approving') {
    return primaryButton(props, 'Continue creating', props.actions.approve);
  }
  if (intake.status !== 'submitted' || props.proposal === null) return null;
  return rework === null
    ? verdictPrimary(props, props.proposal)
    : reworkPrimary(props, props.proposal, rework);
}

type Rework = NonNullable<IntakeFooterProps['rework']>;

function primaryButton(
  props: IntakeFooterProps,
  label: string,
  run: () => Promise<void>,
  title?: string,
) {
  return (
    <Button
      type="button"
      size="sm"
      disabled={props.busy}
      {...(title !== undefined && { title })}
      onClick={() => {
        void run();
      }}
    >
      {label}
    </Button>
  );
}

// Open what approving created.
function openCreated(props: IntakeFooterProps) {
  const first = props.detail.changeRequests.find(
    (c) => c.changeRequestId !== null,
  )?.changeRequestId;
  return first === undefined || first === null ? null : (
    <Button asChild size="sm">
      <Link href={changeRequestHref(first)}>Open {props.crLabel(first)}</Link>
    </Button>
  );
}

// A rework approves its plan, or keeps the current one when it proposes none.
function reworkPrimary(props: IntakeFooterProps, proposal: Proposal, rework: Rework) {
  return proposal.verdict.outcome === 'proceed' ? (
    <ApproveButton
      label={rework.label}
      busy={props.busy}
      version={props.detail.intake.submittedVersion ?? 0}
      onApprove={props.actions.approve}
    />
  ) : (
    primaryButton(props, `Keep ${rework.current} and close the intake`, props.actions.closeIntake)
  );
}

function verdictPrimary(props: IntakeFooterProps, proposal: Proposal) {
  const { actions, workItemRef } = props;
  switch (proposal.verdict.outcome) {
    case 'proceed': {
      if (mustBeSubmittedAgain(props.detail.intake, proposal)) return null;
      return (
        <ApproveButton
          label={approveWords(proposal, props.detail.decisions, props.repositoryName).label}
          busy={props.busy}
          version={props.detail.intake.submittedVersion ?? 0}
          onApprove={actions.approve}
        />
      );
    }
    case 'needs_epic': {
      // The analyst's suggestion, taken: a Request becomes an Epic and the intake goes on as its.
      return primaryButton(
        props,
        'Go on as an Epic',
        props.workItemKind === 'epic' ? actions.continueAsEpic : actions.makeEpic,
        props.workItemKind === 'epic'
          ? undefined
          : `Makes ${workItemRef} an Epic, and the intake goes on as the Epic's`,
      );
    }
    case 'duplicate_of': {
      const target = props.duplicateTarget ?? 'the work it names';
      return primaryButton(
        props,
        proposal.verdict.duplicateOf?.workItem === undefined
          ? `Link ${target} to ${workItemRef}`
          : `Mark ${workItemRef} a duplicate of ${target}`,
        actions.markDuplicate,
      );
    }
    case 'reject':
    case 'defer': {
      return primaryButton(props, `Cancel ${workItemRef} as Won’t do`, actions.cancelWontDo);
    }
  }
}
