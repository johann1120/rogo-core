'use client';

import type { PersonAskAnswer, PersonAskItem, PersonAskView } from '@rogo/api-schemas';
import { countOf, listOf } from '@rogo/api-schemas/primitives';
import { useEffect, useMemo, useState } from 'react';

import { Banner } from '@/shared/components/ui/banner';
import { Pill } from '@/shared/components/ui/pill';
import { AGENT_VOICE, reviewCheckChip, reviewTurnChip } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import type { ActivityCommentRow, ActivityRecordRow, CrSnapshot } from '../../../lib/snapshotTypes';
import { listPersonAsks } from '../person-ask/personAskClient';
import { checkStateLabel } from './IndependentCheck';
import { changedCountsOf, RecordLink, turnViewOf } from './ReviewAndFix';
import { RevisionChecks } from './RevisionChecks';
import {
  deferredComments,
  flowContextOf,
  flowLabel,
  type LevelWords,
  levelWords,
  outcomeWords,
  plainNotes,
  type ReviewFlowContext,
  recordFinder,
} from './reviewFlowModel';

const CHECK_GAP = new Map<string, string>([
  ['unavailable', 'an independent check that could not run'],
  ['interrupted', 'an independent check that was interrupted'],
  ['stale', 'an independent check that is stale'],
  ['timeout', 'an independent check that timed out'],
]);

type AsksRead =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'loaded'; readonly asks: readonly PersonAskView[] };

function useAsksOf(
  crId: string | undefined,
  recordId: string,
  apiUrl: string | undefined,
  accessToken: string | undefined,
): AsksRead | null {
  const [read, setRead] = useState<{ recordId: string; read: AsksRead } | null>(null);
  const api = useMemo(
    () => (apiUrl === undefined || accessToken === undefined ? null : { apiUrl, accessToken }),
    [apiUrl, accessToken],
  );
  useEffect(() => {
    if (api === null || crId === undefined) return;
    let live = true;
    listPersonAsks(api, crId)
      .then((asks) => {
        if (!live) return;
        setRead({
          recordId,
          read: {
            kind: 'loaded',
            asks: asks.filter((a) => a.activityRecordId === recordId && a.state !== 'withdrawn'),
          },
        });
      })
      .catch(() => {
        if (live) setRead({ recordId, read: { kind: 'failed' } });
      });
    return () => {
      live = false;
    };
  }, [api, crId, recordId]);
  if (api === null || crId === undefined) return null;
  return read !== null && read.recordId === recordId ? read.read : { kind: 'loading' };
}

function answerWords(item: PersonAskItem, answer: PersonAskAnswer | undefined): string | null {
  if (answer === undefined) return null;
  if ('text' in answer) return answer.text;
  if ('optionId' in answer) {
    const option =
      item.kind === 'question' ? item.options.find((o) => o.id === answer.optionId) : undefined;
    return option?.label ?? answer.optionId;
  }
  if ('useRecommendation' in answer) {
    const option = item.kind === 'question' ? item.options.find((o) => o.recommended) : undefined;
    return option === undefined
      ? 'Took the recommendation'
      : `${option.label} (the recommendation)`;
  }
  const note = answer.note === undefined || answer.note === '' ? '' : `: ${answer.note}`;
  return `${answer.done ? 'Done' : 'Not done'}${note}`;
}

function Questions({ read }: { readonly read: AsksRead | null }) {
  if (read === null) return null;
  if (read.kind === 'loading') {
    return <p className="text-xs text-muted-foreground">Reading the questions…</p>;
  }
  if (read.kind === 'failed') {
    return (
      <p className="text-xs text-muted-foreground" data-testid="review-questions-failed">
        The questions this review asked could not be read.
      </p>
    );
  }
  const items = read.asks.flatMap((ask) =>
    ask.items.map((shown) => ({
      key: `${ask.id}-${shown.item.id}`,
      item: shown.item,
      answer: answerWords(shown.item, ask.answers?.find((a) => a.itemId === shown.item.id)?.answer),
      answeredBy: ask.answeredBy,
    })),
  );
  if (items.length === 0) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="review-questions-none">
        This review asked a person nothing.
      </p>
    );
  }
  return (
    <ul className="space-y-1.5" data-testid="review-questions">
      {items.map(({ key, item, answer, answeredBy }) => (
        <li key={key} className="min-w-0 space-y-0.5 rounded border p-2">
          <p className={cn('break-words', AGENT_VOICE)}>
            {item.kind === 'question' ? item.question : item.task}
          </p>
          {answer === null ? (
            <p className="text-xs text-warning">Not answered yet.</p>
          ) : (
            <p className="whitespace-pre-wrap break-words text-xs">
              <span className="text-muted-foreground">
                {answeredBy === null ? 'Answer' : `${answeredBy} answered`}:{' '}
              </span>
              {answer}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

function Notes({
  title,
  comments,
  open,
  deferred,
  words,
}: {
  readonly title: string;
  readonly comments: readonly ActivityCommentRow[];
  readonly open: ReviewFlowContext['openRecord'];
  readonly deferred: boolean;
  readonly words: LevelWords;
}) {
  if (comments.length === 0) return null;
  return (
    <div
      className="min-w-0 space-y-1"
      data-testid={deferred ? 'deferred-issues' : 'reviewer-notes'}
    >
      <div className="text-xs font-medium text-muted-foreground">
        {title} ({comments.length})
      </div>
      <ul className="space-y-1.5">
        {comments.map((c) => (
          <li key={c.id} className="min-w-0 space-y-0.5 rounded border p-2">
            <p
              className={cn(
                'max-h-64 overflow-auto whitespace-pre-wrap break-words',
                c.authorType === 'agent' && AGENT_VOICE,
              )}
            >
              {c.commentText}
            </p>
            {c.disposition !== undefined && (
              <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <Pill className={reviewTurnChip('deferred')}>left open</Pill>
                <span>knowingly left for a later stage, on</span>
                <RecordLink recordId={c.disposition.deliveryId} open={open}>
                  the {words.work} it was reviewing
                </RecordLink>
              </p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function changedWords(
  outcome: string | null,
  counts: ReturnType<typeof changedCountsOf>,
  { work, doer, compares }: LevelWords,
): string | null {
  if (outcome === 'approved') return `Nothing: it approved the ${work} as it was reviewed.`;
  if (outcome === 'sent_back') return `Nothing: it sent the ${work} back to the ${doer}.`;
  if (outcome !== 'revised') return null;
  if (compares === 'files') return `It corrected the ${work}. The files are below.`;
  if (compares === null) return `It corrected the ${work}.`;
  if (counts === null) return 'It corrected the design. The two designs are not both in this view.';
  const parts = [
    ...(counts.sections > 0 ? [countOf(counts.sections, 'design section')] : []),
    ...(counts.files > 0 ? [countOf(counts.files, 'file plan')] : []),
    ...(counts.verification > 0
      ? [countOf(counts.verification, 'verification entry', 'verification entries')]
      : []),
  ];
  return parts.length === 0
    ? 'It published a revision that says the same as the design it reviewed.'
    : `It corrected ${listOf(parts)}. The comparison is below.`;
}

export function ReviewTurnNotes({
  record,
  snapshot,
  crId,
  apiUrl,
  accessToken,
  reviewFlow,
}: {
  readonly record: ActivityRecordRow;
  readonly snapshot: CrSnapshot | undefined;
  readonly crId?: string | undefined;
  readonly apiUrl?: string | undefined;
  readonly accessToken?: string | undefined;
  readonly reviewFlow?: ReviewFlowContext | undefined;
}) {
  const placed = record.reviewTurn;
  const asks = useAsksOf(
    placed?.role === 'review' ? crId : undefined,
    record.id,
    apiUrl,
    accessToken,
  );
  if (placed?.role !== 'review') return null;
  const ctx = flowContextOf(snapshot, record, reviewFlow);
  const view = turnViewOf(record, snapshot, ctx);
  const deferred = deferredComments(record);
  const notes = plainNotes(record);
  const outcome = placed.outcome;
  const words = levelWords(placed);
  const state = placed.evidence?.state ?? null;
  const changed = changedWords(
    outcome,
    outcome === 'revised' ? changedCountsOf(view?.reviewed ?? null, record) : null,
    words,
  );
  const unresolved = deferred.length > 0 || (state !== null && state !== 'observed');
  return (
    <section
      className="min-w-0 space-y-2 rounded border p-2 text-sm"
      data-testid="review-turn-notes"
    >
      <h3 className="flex flex-wrap items-center gap-2 text-xs font-medium text-muted-foreground">
        <span>
          {flowLabel(placed.flow)} · turn {placed.turn}
        </span>
        <Pill className={reviewTurnChip(outcome ?? 'none')} data-testid="notes-verdict">
          {outcome === 'approved' ? 'approved' : outcomeWords(outcome, record.status, words)}
        </Pill>
        {words.independentCheck && (
          <Pill className={reviewCheckChip(state ?? 'none')} data-testid="notes-check">
            independent check {checkStateLabel(state)}
          </Pill>
        )}
        {deferred.length > 0 && (
          <Pill className={reviewTurnChip('deferred')} data-testid="notes-deferred-count">
            {countOf(deferred.length, 'issue')} left open
          </Pill>
        )}
      </h3>
      {outcome === 'approved' && unresolved && (
        <Banner tone="warning" className="text-xs" data-testid="approved-with-open">
          Approved, with{' '}
          {listOf([
            ...(deferred.length > 0
              ? [`${countOf(deferred.length, 'issue')} knowingly left open`]
              : []),
            ...(state !== null && state !== 'observed'
              ? [CHECK_GAP.get(state) ?? 'an independent check that did not finish']
              : []),
          ])}
          .
        </Banner>
      )}
      {changed !== null && (
        <div className="space-y-0.5">
          <div className="text-xs font-medium text-muted-foreground">What it changed</div>
          <p className="text-xs" data-testid="notes-changed">
            {changed}
          </p>
        </div>
      )}
      <Notes
        title="Issues knowingly left open"
        comments={deferred}
        open={ctx.openRecord}
        deferred
        words={words}
      />
      <Notes
        title="Reviewer notes"
        comments={notes}
        open={ctx.openRecord}
        deferred={false}
        words={words}
      />
      <div className="space-y-1">
        <div className="text-xs font-medium text-muted-foreground">
          Questions to a person, and the answers
        </div>
        <Questions read={asks} />
      </div>
    </section>
  );
}

export function ReviewerRevisionNote({
  record,
  snapshot,
  reviewFlow,
}: {
  readonly record: ActivityRecordRow;
  readonly snapshot: CrSnapshot | undefined;
  readonly reviewFlow?: ReviewFlowContext | undefined;
}) {
  const placed = record.reviewTurn;
  if (placed?.role !== 'publish') return null;
  const ctx = flowContextOf(snapshot, record, reviewFlow);
  const { doer, work, recordsChecks } = levelWords(placed);
  const review =
    placed.revisionOf === null
      ? null
      : (ctx.records.find((r) => r.id === placed.revisionOf) ??
        recordFinder(snapshot)(placed.revisionOf));
  const note = (
    <Banner tone="info" className="text-xs" data-testid="reviewer-revision-note">
      <span className="font-medium">Reviewer revision.</span> {ctx.agentNameOf(record)} corrected
      the {work} while reviewing it in turn {placed.turn}, and this is that corrected {work}. No
      separate {doer} session ran for it, so it has no session or cost of its own.{' '}
      {review !== null && (
        <RecordLink recordId={review.id} open={ctx.openRecord}>
          Open the review it comes from
        </RecordLink>
      )}
      {recordsChecks && <> The checks ran in the reviewer&apos;s session.</>}
    </Banner>
  );
  if (!recordsChecks) return note;
  return (
    <>
      {note}
      <RevisionChecks review={review} published={record} />
    </>
  );
}
