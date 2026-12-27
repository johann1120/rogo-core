'use client';

// `/work-items/RQ-22/intake/1` (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4f "The intake"): the header — ← RQ-22, "Intake 1", the work item's
// title, the repositories it reads with their pinned commits, ⋯ — the
// progress, the proposal with the conversation beside it on the right (one at
// a time on a narrow screen, with a switch), and the footer. Everything the person does
// is a call to `/api/cr-intake`; the record comes back through `useIntake`.
//
// A rework of an Epic's plan (stage 4, 9b) is the same room with its own
// words: "Intake 2: rework the plan" and its state in the header, its reason
// as the first message, the proposal read against the Epic
// (`ReworkProposalView`), and a footer that says what approving does to the
// plan and its change requests and, once approved, what it did.
//
// The functional areas the analyst names show by name, read from the code maps
// of the repositories the intake reads and the proposal names
// (`useFunctionalAreas`), threaded beside `repositoryName` as `areaLabel`
// (_plans/functional-areas/functional-area-hierarchy.md, step 4.5).
//
// The room is intake's one view (`IntakeView`, which reads what it is given
// here from the conversation; _plans/conversation-windows-and-detail-level.md,
// 3.4), docked on the intake's page and in its own window: the same header,
// proposal, conversation and footer in both. `placement` goes to the base
// conversation, which owns the pop-out. On a narrow screen — a window is one —
// both panes stay mounted and the switch hides one, so a conversation that is
// out keeps saying so while the proposal shows. Made an Epic in a window, the
// room takes the Epic in place: the page's address is the opener's to change.

import {
  GUIDANCE_LABEL,
  type IntakeAnswerView,
  type IntakeDetail,
  type Proposal,
  type WorkItem,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AskButton } from '@/agent-execution/components/assist/AskButton';
import type { ConversationPlacement } from '@/agent-execution/components/conversation/conversationViews';
import type { QuestionSetAnswer } from '@/agent-execution/components/interactive-session/QuestionSet';
import {
  addComment,
  approveIntake,
  cancelIntake,
  changeAnswer,
  closeIntake,
  continueAsEpic,
  decideIntakeShape,
  refusalOf,
  rerunIntake,
  resumeIntake,
  sendAnswers,
  sendMessage,
  skipQuestions,
} from '@/change-requests/lib/crIntakeClient';
import { useFunctionalAreas } from '@/governance/components/functional-areas/useFunctionalAreas';
import { Button } from '@/shared/components/ui/button';
import { ConfirmDialog } from '@/shared/components/ui/confirm-dialog';
import { FILL_REMAINING, REGION_MARK } from '@/shared/components/ui/fitted-page';
import { ArrowLeftIcon, MoreIcon } from '@/shared/components/ui/icons';
import { Menu } from '@/shared/components/ui/menu';
import { PageHeader } from '@/shared/components/ui/page-header';
import { Popover } from '@/shared/components/ui/popover';
import { SegmentedControl } from '@/shared/components/ui/segmented-control';
import { SplitView } from '@/shared/components/ui/split-view';
import { useOffers } from '@/shared/hooks/useOffers';
import { browserFetch, useBrowserApi } from '@/shared/lib/browserApi';
import {
  convertToEpic,
  fetchWorkItemChangeRequests,
  linkChangeRequest,
  searchLinkableChangeRequests,
  setWorkItemStatus,
} from '@/work-tracking/lib/workItemsClient';

import { IntakeConversation } from './IntakeConversation';
import { IntakeFooter, type IntakeFooterProps, IntakePrimary } from './IntakeFooter';
import { IntakeProgress } from './IntakeProgress';
import { areaLabelOf } from './intake-areas';
import {
  batchesOf,
  intakeStateWords,
  isWhole,
  movedWords,
  partOf,
  progressStep,
} from './intake-words';
import { partDomId } from './ProposalPart';
import { ProposalView } from './ProposalView';
import { ReworkProposalView } from './ReworkProposalView';
import { useIntake } from './useIntake';
import { useRework } from './useRework';
import { VerdictBanner } from './VerdictBanner';

export interface IntakeRepository {
  id: string;
  name: string;
  projectId: string;
}

export interface IntakeWorkspaceProps {
  readonly customerId: string;
  readonly workItem: WorkItem;
  readonly initial: IntakeDetail;
  // Every repository of the customer's, for names and for making an Epic.
  readonly repositories: readonly IntakeRepository[];
  // On the intake's page, or in its own window.
  readonly placement: ConversationPlacement;
}

const NARROW = '(max-width: 919px)';

// The split between the proposal and the conversation, as the conversation's share:
// a rework's proposal is the wider. New keys, so a share remembered for the
// proposal when it was the right pane is not read as the conversation's.
const SHAPE_SPLIT = { storageKey: 'rogo.intake.conversation.split', defaultSecondaryPercent: 45 };
const REWORK_SPLIT = {
  storageKey: 'rogo.intake.rework.conversation.split',
  defaultSecondaryPercent: 33,
};

function subscribeNarrow(onChange: () => void): () => void {
  const query = globalThis.matchMedia(NARROW);
  query.addEventListener('change', onChange);
  return () => {
    query.removeEventListener('change', onChange);
  };
}

// One pane at a time below 920px, with a switch; side by side above it.
function useNarrow(): boolean {
  return useSyncExternalStore(
    subscribeNarrow,
    () => globalThis.matchMedia(NARROW).matches,
    () => false,
  );
}

// The titles the person edited, of the change requests the version has.
function editedTitles(
  titles: Readonly<Record<string, string>>,
  proposal: Proposal | null,
): Record<string, string> | undefined {
  const edited = Object.entries(titles).filter(([key, title]) => {
    const cr = proposal?.changeRequests.find((c) => c.key === key);
    return cr !== undefined && title.trim() !== '' && title !== cr.title;
  });
  return edited.length > 0 ? Object.fromEntries(edited) : undefined;
}

// The projects of the repositories the proposal names that the work item
// lacks: what making it an Epic adds.
function projectsToAdd(
  repositories: readonly IntakeRepository[],
  workItem: WorkItem,
  proposal: Proposal | null,
): string[] {
  const own = new Set(
    repositories.filter((r) => workItem.projectIds.includes(r.projectId)).map((r) => r.id),
  );
  const byId = new Map(repositories.map((r) => [r.id, r.projectId]));
  const needed = (proposal?.changeRequests ?? [])
    .filter((cr) => !own.has(cr.repositoryId))
    .flatMap((cr) => {
      const projectId = byId.get(cr.repositoryId);
      return projectId === undefined ? [] : [projectId];
    });
  return [...new Set(needed)];
}

// The repositories whose functional areas the room names: those the intake
// reads, and those its proposal's change requests, plan components and the
// drafts it restates are in — only the customer's, which the catalog route
// can read.
function areaRepositoryIds(
  repositories: readonly IntakeRepository[],
  detail: IntakeDetail,
  before: readonly (string | undefined)[],
): string[] {
  const proposal = detail.proposal?.proposal;
  const named = [
    ...Object.keys(detail.intake.pinned),
    ...(proposal?.changeRequests ?? []).map((cr) => cr.repositoryId),
    ...(proposal?.epicPlan?.components ?? []).map((component) => component.repositoryId),
    ...before,
  ];
  const own = new Set(repositories.map((r) => r.id));
  return [...new Set(named)].filter((id): id is string => id !== undefined && own.has(id));
}

function toAnswer(answer: QuestionSetAnswer): IntakeAnswerView {
  if (answer.optionId !== undefined) return { optionId: answer.optionId };
  if (answer.text !== undefined) return { text: answer.text };
  return { useRecommendation: true };
}

// A rework's state: amber while it waits for the person.
function ReworkState({ detail }: { readonly detail: IntakeDetail }) {
  const { intake } = detail;
  const waiting = intake.status === 'asking' || intake.status === 'submitted';
  const words =
    intake.status === 'submitted' && intake.verdict === 'proceed'
      ? 'Proposal ready for your review'
      : intakeStateWords(intake, {
          questionsWaiting: detail.questions.filter((q) => q.answer === null).length,
        });
  if (!waiting) return <span className="text-xs text-muted-foreground">{words}</span>;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium text-foreground">
      <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
      {words}
    </span>
  );
}

function messageOf(error: unknown): string {
  const refusal = refusalOf(error);
  if (refusal === null) return errorMessage(error, 'Something went wrong.');
  switch (refusal.code) {
    case 'STALE': {
      return 'The analyst submitted a newer version. Review it, then approve that one.';
    }
    case 'APPROVING': {
      return 'An approve of this intake is already running.';
    }
    case 'WORK_ITEM_CHANGED': {
      return 'The work item changed since the analyst read it. The analyst is revising the proposal.';
    }
    case 'APPROVE_INCOMPLETE': {
      return `${refusal.message} Approve again to continue: nothing is created twice.`;
    }
    default: {
      return refusal.message;
    }
  }
}

export function IntakeWorkspace({
  customerId,
  workItem: given,
  initial,
  repositories,
  placement,
}: IntakeWorkspaceProps) {
  const api = useBrowserApi();
  const router = useRouter();
  // The work item as read, or the Epic it was made here.
  const [workItem, setWorkItem] = useState(given);
  const { detail, conversation: talk, hosted, moved, refresh } = useIntake(customerId, initial);
  // The intake's offers (_plans/next-actions.md 7.4), read again whenever it moves.
  const intakeRef = useMemo(
    () => ({ type: 'intake', id: `${customerId}:${detail.intake.id}` }),
    [customerId, detail.intake.id],
  );
  const intakeOffers = useOffers(
    api,
    intakeRef,
    `${detail.intake.status}:${String(detail.intake.submittedVersion ?? '')}`,
  );
  const { intake } = detail;
  // A rework of an Epic's plan (stage 4, 9b); null for a shaping intake.
  const rework = useRework(api, customerId, detail);
  const narrow = useNarrow();
  const [pane, setPane] = useState<'conv' | 'prop'>('conv');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [lit, setLit] = useState<ReadonlySet<string>>(new Set());
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [crLabels, setCrLabels] = useState<ReadonlyMap<string, string>>(new Map());
  const menuRef = useRef<HTMLButtonElement>(null);

  const repositoryName = useCallback(
    (id: string): string => repositories.find((r) => r.id === id)?.name ?? id.slice(0, 8),
    [repositories],
  );
  const functionalAreas = useFunctionalAreas(
    api,
    areaRepositoryIds(
      repositories,
      detail,
      (rework?.model?.drafts ?? []).map((draft) => draft.before?.repositoryId),
    ),
  );
  const areaLabel = useMemo(
    () => areaLabelOf(functionalAreas.repositories),
    [functionalAreas.repositories],
  );
  const readOnly = ['approved', 'closed', 'cancelled', 'failed'].includes(intake.status);
  const batches = batchesOf(detail.questions);
  const waiting = batches.find((b) => b.waiting)?.questions ?? [];
  const version = detail.proposal;
  const whole = version?.submitted === true && isWhole(version.proposal) ? version.proposal : null;
  const duplicateOf = whole?.verdict.duplicateOf;
  const duplicateTarget =
    duplicateOf?.workItem ??
    (duplicateOf?.changeRequest === undefined
      ? null
      : `${repositoryName(duplicateOf.changeRequest.repositoryId)} CR-${String(duplicateOf.changeRequest.number)}`);

  // The created CRs' numbers, once there are some.
  const approved = intake.status === 'approved';
  useEffect(() => {
    if (!approved) return;
    void fetchWorkItemChangeRequests(api, customerId, workItem.id)
      .then((view) => {
        setCrLabels(
          new Map(view.changeRequests.map((cr) => [cr.changeRequestId, cr.summary.displayNumber])),
        );
      })
      .catch(() => {
        // The ids stand in.
      });
  }, [approved, api, customerId, workItem.id]);

  const run = useCallback(
    async (action: () => Promise<unknown>): Promise<void> => {
      setBusy(true);
      setError(null);
      try {
        await action();
      } catch (actionError) {
        setError(messageOf(actionError));
      } finally {
        setBusy(false);
        await refresh();
      }
    },
    [refresh],
  );

  const light = useCallback(
    (path: string): void => {
      const part = partOf(path);
      setLit(new Set([part]));
      if (narrow) setPane('prop');
      setTimeout(() => {
        document
          .querySelector(`#${partDomId(part)}`)
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 0);
      setTimeout(() => {
        setLit(new Set());
      }, 2000);
    },
    [narrow],
  );

  const tellAnalyst = useCallback(
    (text: string) => run(() => sendMessage(api, customerId, intake.id, text)),
    [run, api, customerId, intake.id],
  );

  const approve = useCallback(
    () =>
      run(() =>
        approveIntake(
          api,
          customerId,
          intake.id,
          intake.submittedVersion ?? detail.proposal?.version ?? 0,
          editedTitles(titles, whole),
        ),
      ),
    [run, api, customerId, intake.id, intake.submittedVersion, detail.proposal, titles, whole],
  );

  const makeEpic = useCallback(
    () =>
      run(async () => {
        const epic = await convertToEpic(api, workItem.id, {
          customerId,
          projectIds: projectsToAdd(repositories, workItem, whole),
          updatedAt: workItem.updatedAt,
        });
        await continueAsEpic(api, customerId, intake.id);
        setWorkItem(epic);
        // The page goes to the Epic's address; a window stays the conversation's.
        if (placement === 'window') return;
        router.replace(
          `/work-items/${encodeURIComponent(epic.displayNumber)}/intake/${String(intake.number)}`,
        );
      }),
    [
      run,
      api,
      customerId,
      intake.id,
      intake.number,
      repositories,
      workItem,
      whole,
      router,
      placement,
    ],
  );

  const markDuplicate = useCallback(
    () =>
      run(async () => {
        const ref = duplicateOf?.workItem;
        if (ref !== undefined) {
          const { data: target } = await browserFetch<{ data: WorkItem }>(
            api,
            `/api/work-items/by-number/${encodeURIComponent(ref)}?customerId=${encodeURIComponent(customerId)}`,
          );
          await setWorkItemStatus(api, workItem.id, {
            customerId,
            status: 'canceled',
            cancelReason: 'duplicate',
            duplicateOfId: target.id,
            updatedAt: workItem.updatedAt,
          });
        } else if (duplicateOf?.changeRequest !== undefined) {
          const { number, repositoryId } = duplicateOf.changeRequest;
          const found = await searchLinkableChangeRequests(
            api,
            customerId,
            workItem.id,
            String(number),
          );
          const cr = found.find((c) => c.repositoryId === repositoryId && c.number === number);
          if (cr === undefined)
            throw new Error(`CR-${String(number)} is not one this work item may link.`);
          await linkChangeRequest(api, workItem.id, {
            customerId,
            changeRequestId: cr.id,
            covers: intake.doneWhen.map((line) => line.id),
            updatedAt: workItem.updatedAt,
          });
        }
        await closeIntake(api, customerId, intake.id);
      }),
    [run, api, customerId, intake.id, intake.doneWhen, workItem, duplicateOf],
  );

  const actions = {
    approve,
    makeEpic,
    continueAsEpic: () => run(() => continueAsEpic(api, customerId, intake.id)),
    markDuplicate,
    cancelWontDo: () =>
      run(async () => {
        await setWorkItemStatus(api, workItem.id, {
          customerId,
          status: 'canceled',
          cancelReason: 'wont_do',
          updatedAt: workItem.updatedAt,
        });
        await closeIntake(api, customerId, intake.id);
      }),
    leaveToDo: () => run(() => closeIntake(api, customerId, intake.id)),
    closeIntake: () => run(() => closeIntake(api, customerId, intake.id)),
    tellAnalyst,
    rerun: () => run(() => rerunIntake(api, customerId, intake.id)),
    keepAsOne: () => run(() => decideIntakeShape(api, customerId, intake.id, 'one')),
  };

  const conversation = (
    <IntakeConversation
      detail={detail}
      conversation={talk}
      hosted={hosted}
      busy={busy}
      onSendAnswers={(answers: QuestionSetAnswer[]) =>
        run(() => sendAnswers(api, customerId, intake.id, answers))
      }
      onSkip={(message) => run(() => skipQuestions(api, customerId, intake.id, message))}
      onChangeAnswer={(questionId, answer) =>
        run(() => changeAnswer(api, customerId, intake.id, questionId, toAnswer(answer)))
      }
      onChangesClick={light}
      onResume={() => run(() => resumeIntake(api, customerId, intake.id))}
      opening={rework?.opening ?? null}
      placement={placement}
    />
  );

  const reworkProposal =
    rework?.model === null || rework === null || version === null ? null : (
      <ReworkProposalView
        version={version}
        intake={intake}
        model={rework.model}
        workItemRef={workItem.displayNumber}
        intakeNumbers={rework.context.intakeNumbers}
        epicUnread={rework.context.unread}
        repositoryName={repositoryName}
        areaLabel={areaLabel}
      />
    );

  const proposalPane = (
    <section aria-label="Proposal" className="flex h-full min-h-0 flex-col overflow-y-auto">
      {version === null ? (
        <div className="flex flex-col gap-2 p-6">
          <h2 className="text-base font-semibold">The analyst is reading the code</h2>
          <p className="text-sm text-muted-foreground">
            Its first draft of the proposal appears here before it asks anything, so every answer
            has something to change.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-3 py-2">
          <VerdictBanner
            verdict={version.proposal.verdict}
            changeRequestCount={version.proposal.changeRequests?.length ?? 0}
            duplicateChangeRequest={duplicateTarget}
          />
          <ProposalView
            version={version}
            workItemRef={workItem.displayNumber}
            workItemText={[
              { label: 'Description', text: workItem.description },
              ...(workItem.acceptanceCriteria === null
                ? []
                : [{ label: 'Done when', text: workItem.acceptanceCriteria }]),
              ...(workItem.guidance === null
                ? []
                : [{ label: GUIDANCE_LABEL, text: workItem.guidance }]),
            ]}
            doneWhen={intake.doneWhen}
            questions={detail.questions}
            waiting={waiting}
            decisions={detail.decisions}
            comments={detail.comments}
            tried={detail.tried}
            readOnly={readOnly}
            lit={lit}
            titles={titles}
            onTitle={(key, title) => {
              setTitles((was) => ({ ...was, [key]: title }));
            }}
            repositoryName={repositoryName}
            areaLabel={areaLabel}
            onComment={(anchor, text) =>
              run(() => addComment(api, customerId, intake.id, anchor, text))
            }
            onDrop={(key) =>
              run(() =>
                sendMessage(
                  api,
                  customerId,
                  intake.id,
                  `Drop ${key}: submit a version without it, its plan revised to match.`,
                ),
              )
            }
          />
        </div>
      )}
    </section>
  );

  // A rework's proposal takes the proposal pane's place.
  const proposal =
    reworkProposal === null ? (
      proposalPane
    ) : (
      <section aria-label="Proposal" className="flex h-full min-h-0 flex-col overflow-y-auto">
        {reworkProposal}
      </section>
    );

  const footerProps: IntakeFooterProps = {
    offered: intakeOffers.offers === null ? null : new Set(intakeOffers.offers.map((o) => o.kind)),
    detail,
    workItemRef: workItem.displayNumber,
    workItemKind: workItem.kind,
    proposal: whole,
    moved: movedWords(moved, intake.pinned, repositoryName),
    busy,
    error,
    created: [],
    crLabel: (id) => crLabels.get(id) ?? 'the change request',
    repositoryName,
    duplicateTarget,
    actions,
    rework: rework?.footer ?? null,
  };

  const pins = Object.entries(intake.pinned);
  const openQuestions = waiting.filter((q) => q.answer === null).length;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-3" data-testid="intake-view">
      <PageHeader
        sticky={false}
        back={
          <Link
            href={`/work-items?item=${encodeURIComponent(workItem.displayNumber)}`}
            className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeftIcon className="size-3.5" />
            {workItem.displayNumber}
          </Link>
        }
        title={workItem.title}
        meta={
          <span className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            {rework === null ? (
              <span className="uppercase">Intake {intake.number}</span>
            ) : (
              <>
                <span className="text-[13px]">Intake {intake.number}: rework the plan</span>
                <ReworkState detail={detail} />
              </>
            )}
            {pins.map(([repositoryId, sha]) => (
              <span key={repositoryId}>
                {repositoryName(repositoryId)} at <code>{sha.slice(0, 7)}</code>
              </span>
            ))}
          </span>
        }
        actions={
          <>
            {/* "Ask about this intake": the Ask framework's `intake` start (intake-reruns-and-ask-
            about-intake 6.3). It reads, and asks to act on cards, in its own window. */}
            <AskButton
              kind="intake"
              subjectId={intake.id}
              label="Ask about this intake"
              title={`Ask about ${workItem.displayNumber} intake ${String(intake.number)}`}
              apiUrl={api.apiUrl}
              accessToken={api.accessToken}
            />
            <Button
              ref={menuRef}
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Intake actions"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => {
                setMenuOpen((was) => !was);
              }}
            >
              <MoreIcon className="size-4" />
            </Button>
            <Popover
              open={menuOpen}
              onOpenChange={setMenuOpen}
              anchorRef={menuRef}
              align="end"
              width={280}
            >
              <Menu
                aria-label="Intake actions"
                items={[
                  {
                    id: 'cancel',
                    label: 'Cancel intake…',
                    description: 'Nothing is created; the work item stays as it is',
                    danger: true,
                    disabled: readOnly,
                  },
                ]}
                onSelect={(id) => {
                  setMenuOpen(false);
                  if (id === 'cancel') setConfirmCancel(true);
                }}
              />
            </Popover>
            {/* The main action, at the right end like every page's
                (_plans/ui-consistency-pass.md). */}
            <IntakePrimary {...footerProps} />
          </>
        }
      />

      {rework === null && (
        <IntakeProgress
          step={progressStep(intake, detail.questions)}
          openQuestions={openQuestions}
        />
      )}

      {narrow && (
        <SegmentedControl
          aria-label="Show"
          size="sm"
          value={pane}
          onValueChange={setPane}
          options={[
            { value: 'prop', label: 'Proposal' },
            { value: 'conv', label: 'Conversation' },
          ]}
        />
      )}

      <div className={`${FILL_REMAINING} rounded-lg border bg-card`} {...REGION_MARK}>
        {/* Both mounted, one shown: a conversation that is out in its window stays out while
            the proposal shows. */}
        {narrow && (
          <>
            <div hidden={pane !== 'conv'} className="h-full">
              {conversation}
            </div>
            <div hidden={pane !== 'prop'} className="h-full">
              {proposal}
            </div>
          </>
        )}
        {!narrow && (
          <SplitView
            className="h-full"
            primary={proposal}
            secondary={conversation}
            {...(rework === null ? SHAPE_SPLIT : REWORK_SPLIT)}
            separatorLabel="Resize the proposal and the conversation"
          />
        )}
      </div>

      <IntakeFooter {...footerProps} />

      <ConfirmDialog
        open={confirmCancel}
        onClose={() => {
          setConfirmCancel(false);
        }}
        title="Cancel this intake?"
        actions={[
          {
            label: 'Keep it',
            variant: 'outline',
            onClick: () => {
              setConfirmCancel(false);
            },
          },
          {
            label: 'Cancel intake',
            variant: 'destructive',
            onClick: () => {
              setConfirmCancel(false);
              void run(() => cancelIntake(api, customerId, intake.id));
            },
          },
        ]}
      >
        Nothing is created, and {workItem.displayNumber} stays as it is. You can start another
        intake later.
      </ConfirmDialog>
    </div>
  );
}
