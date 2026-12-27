'use client';

import { countOf } from '@rogo/api-schemas/primitives';
import type { ReactNode } from 'react';

import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Pill } from '@/shared/components/ui/pill';
import { changeChip, reviewTurnChip } from '@/shared/lib/status';

import { contractPayloadOf } from '../../../lib/delivery';
import { ranAsAgentId } from '../../../lib/panel';
import type { ActivityRecordRow, CrSnapshot } from '../../../lib/snapshotTypes';
import { compareDesigns, type PartChange } from './designComparison';
import { FixFiles } from './FixFiles';
import { IndependentCheck, OwnExperiments } from './IndependentCheck';
import {
  capitalized,
  flowContextOf,
  flowLabel,
  flowVerdictWords,
  levelWords,
  outcomeWords,
  type ReviewFlowContext,
  type ReviewFlowPath,
  type ReviewFlowTurn,
  recordFinder,
  reviewedIdOf,
  reviewFlowPath,
  revisionTurnOf,
  turnAfter,
  turnOfReview,
} from './reviewFlowModel';

const PRE =
  'max-h-64 max-w-full overflow-auto whitespace-pre-wrap break-all rounded border bg-muted p-2 font-mono text-xs text-foreground';

const CHANGE_WORD = new Map([
  ['added', 'new'],
  ['removed', 'removed'],
  ['changed', 'changed'],
]);

export function RecordLink({
  recordId,
  open,
  children,
}: {
  readonly recordId: string | null;
  readonly open: ReviewFlowContext['openRecord'];
  readonly children: ReactNode;
}) {
  const act = recordId === null ? null : open(recordId);
  if (act === null) return <span data-record={recordId ?? undefined}>{children}</span>;
  return (
    <Button
      type="button"
      variant="link"
      size="sm"
      className="h-auto whitespace-normal p-0 text-left text-xs"
      onClick={act}
      data-testid="record-link"
      data-record={recordId ?? undefined}
    >
      {children}
    </Button>
  );
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap gap-x-2 gap-y-0.5">
      <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-xs">{children}</dd>
    </div>
  );
}

function ChangeGroup({
  title,
  changes,
}: {
  readonly title: string;
  readonly changes: readonly PartChange[];
}) {
  if (changes.length === 0) return null;
  return (
    <div className="min-w-0 space-y-1" data-testid="design-change-group">
      <div className="text-xs font-medium text-muted-foreground">
        {title} ({changes.length})
      </div>
      <ul className="space-y-1">
        {changes.map((change) => (
          <li key={change.key} className="min-w-0" data-testid="design-change">
            <Disclosure
              className="min-w-0 rounded border"
              summaryClassName="px-2 py-1 text-xs"
              summary={
                <span className="inline-flex min-w-0 flex-wrap items-baseline gap-1.5">
                  <span className="break-all">{change.label}</span>
                  <Pill className={changeChip(CHANGE_WORD.get(change.change) ?? 'changed')}>
                    {CHANGE_WORD.get(change.change) ?? change.change}
                  </Pill>
                </span>
              }
            >
              <div className="grid min-w-0 grid-cols-1 gap-2 border-t p-2 sm:grid-cols-2">
                <div className="min-w-0 space-y-1">
                  <div className="text-xs text-muted-foreground">Before</div>
                  {change.before === '' ? (
                    <p className="text-xs text-muted-foreground">Not in the previous design.</p>
                  ) : (
                    <pre className={PRE}>{change.before}</pre>
                  )}
                </div>
                <div className="min-w-0 space-y-1">
                  <div className="text-xs text-muted-foreground">After</div>
                  {change.after === '' ? (
                    <p className="text-xs text-muted-foreground">Removed by the revision.</p>
                  ) : (
                    <pre className={PRE}>{change.after}</pre>
                  )}
                </div>
              </div>
            </Disclosure>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function changedCountsOf(
  previous: ActivityRecordRow | null,
  revised: ActivityRecordRow | null,
): { sections: number; files: number; verification: number } | null {
  const comparison = compareDesigns(contractPayloadOf(previous), contractPayloadOf(revised));
  if (comparison === null) return null;
  return {
    sections: comparison.sections.length,
    files: comparison.files.length,
    verification: comparison.verification.length,
  };
}

function DesignChanges({
  title,
  previous,
  revised,
  previousLink,
  revisedLink,
}: {
  readonly title: string;
  readonly previous: ActivityRecordRow | null;
  readonly revised: ActivityRecordRow | null;
  readonly previousLink: ReactNode;
  readonly revisedLink: ReactNode;
}) {
  const comparison = compareDesigns(contractPayloadOf(previous), contractPayloadOf(revised));
  return (
    <section className="min-w-0 space-y-2 rounded border p-2" data-testid="design-changes">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      <p className="text-xs text-muted-foreground">
        Compared from the two stored designs: {previousLink} and {revisedLink}. A design has no code
        diff.
      </p>
      {comparison === null && (
        <p className="text-xs" data-testid="design-changes-unavailable">
          One of the two designs is not in this view, so they cannot be compared.
        </p>
      )}
      {comparison !== null && comparison.total === 0 && (
        <p className="text-xs" data-testid="design-changes-none">
          The two designs say the same.
        </p>
      )}
      {comparison !== null && comparison.total > 0 && (
        <>
          <ChangeGroup title="Design sections" changes={comparison.sections} />
          <ChangeGroup title="File plans" changes={comparison.files} />
          <ChangeGroup title="Verification" changes={comparison.verification} />
        </>
      )}
    </section>
  );
}

interface TurnView {
  readonly path: ReviewFlowPath;
  readonly turn: ReviewFlowTurn | null;
  readonly reviewedId: string | null;
  readonly reviewed: ActivityRecordRow | null;
  readonly madeBy: ReviewFlowTurn | null;
  readonly next: ReviewFlowTurn | null;
  readonly before: ActivityRecordRow | null;
}

export function turnViewOf(
  record: ActivityRecordRow,
  snapshot: CrSnapshot | undefined,
  ctx: ReviewFlowContext,
): TurnView | null {
  const find = recordFinder(snapshot);
  const lookup = (id: string | null): ActivityRecordRow | null =>
    id === null ? null : (ctx.records.find((r) => r.id === id) ?? find(id));
  const path = reviewFlowPath(ctx.records, find);
  if (path === null) return null;
  const turn = turnOfReview(path, record);
  const reviewedId = reviewedIdOf(record);
  const madeBy = reviewedId === null ? null : revisionTurnOf(path, reviewedId);
  return {
    path,
    turn,
    reviewedId,
    reviewed: lookup(reviewedId),
    madeBy,
    next: turn === null ? null : turnAfter(path, turn),
    before: madeBy === null ? null : lookup(madeBy.reviewedId),
  };
}

function sameAgent(a: ActivityRecordRow, b: ActivityRecordRow): boolean {
  const left = ranAsAgentId(a);
  return left !== null && left === ranAsAgentId(b);
}

function NextReview({
  next,
  ctx,
}: {
  readonly next: ReviewFlowTurn | null;
  readonly ctx: ReviewFlowContext;
}) {
  if (next === null) return <>not reviewed yet</>;
  return (
    <>
      <RecordLink recordId={next.review.id} open={ctx.openRecord}>
        {ctx.agentNameOf(next.review)}, turn {next.turn}
      </RecordLink>
      : {outcomeWords(next.outcome, next.review.status, levelWords(next.review.reviewTurn))}
    </>
  );
}

function WhatChanged({
  title,
  turn,
  previous,
  revised,
  previousLink,
  revisedLink,
}: {
  readonly title: string;
  readonly turn: ReviewFlowTurn | null;
  readonly previous: ActivityRecordRow | null;
  readonly revised: ActivityRecordRow | null;
  readonly previousLink: ReactNode;
  readonly revisedLink: ReactNode;
}) {
  const { compares } = levelWords(turn?.review.reviewTurn);
  if (compares === 'designs')
    return (
      <DesignChanges
        title={title}
        previous={previous}
        revised={revised}
        previousLink={previousLink}
        revisedLink={revisedLink}
      />
    );
  if (compares === null || turn === null) return null;
  const { review, publication } = turn;
  return (
    <FixFiles
      title={title}
      fix={
        publication?.status === 'success' && review.phaseId !== null
          ? {
              phaseId: review.phaseId,
              reviewRecordId: publication.reviewTurn?.revisionOf ?? review.id,
            }
          : null
      }
      previousLink={previousLink}
      revisedLink={revisedLink}
    />
  );
}

export function ReviewAndFixBlock({
  record,
  snapshot,
  crId,
  apiUrl,
  accessToken,
  reviewFlow,
}: {
  readonly record: ActivityRecordRow | null;
  readonly snapshot?: CrSnapshot | undefined;
  readonly crId?: string | undefined;
  readonly apiUrl?: string | undefined;
  readonly accessToken?: string | undefined;
  readonly reviewFlow?: ReviewFlowContext | undefined;
}) {
  const placed = record?.reviewTurn;
  if (record === null || placed?.role !== 'review') return null;
  const ctx = flowContextOf(snapshot, record, reviewFlow);
  const view = turnViewOf(record, snapshot, ctx);
  if (view === null) return null;
  const { path, reviewedId, reviewed, madeBy, next, before } = view;
  const outcome = placed.outcome;
  const words = levelWords(placed);
  const reviewedLabel =
    madeBy === null
      ? `the ${words.doer}'s draft`
      : `the reviewer revision from turn ${String(madeBy.turn)}`;
  const reviewedLink = (
    <RecordLink recordId={reviewedId} open={ctx.openRecord}>
      {reviewedLabel}
    </RecordLink>
  );
  const publication = view.turn?.publication ?? null;
  const independent = madeBy === null || !sameAgent(madeBy.review, record);
  return (
    <div
      className="min-w-0 space-y-3"
      data-testid="review-and-fix"
      data-outcome={outcome ?? 'none'}
    >
      <section className="min-w-0 space-y-2 rounded border p-2">
        <h3 className="flex flex-wrap items-center gap-2 text-xs font-medium text-muted-foreground">
          <span>
            {flowLabel(placed.flow)} · turn {placed.turn}
          </span>
          {outcome !== null && (
            <Pill className={reviewTurnChip(outcome)} data-testid="turn-outcome">
              {outcomeWords(outcome, record.status, words)}
            </Pill>
          )}
        </h3>
        <dl className="space-y-1">
          <Row label={`${capitalized(words.work)} reviewed`}>
            {reviewedLink}
            {reviewed !== null && <> by {ctx.agentNameOf(reviewed)}</>}
            {madeBy !== null && <>, published with no separate {words.doer} session</>}
          </Row>
          <Row label="Reviewed by">{ctx.agentNameOf(record)}</Row>
          {outcome === 'revised' && (
            <>
              <Row label="Revised by">
                {ctx.agentNameOf(record)}, in this review.{' '}
                {publication === null ? (
                  'The revision is not published yet.'
                ) : (
                  <RecordLink recordId={publication.id} open={ctx.openRecord}>
                    Open the reviewer revision
                  </RecordLink>
                )}
              </Row>
              <Row label="Independent review of the revision">
                <NextReview next={next} ctx={ctx} />
              </Row>
            </>
          )}
          {outcome === 'approved' && (
            <Row label="Independently approved by">
              <span data-testid="approved-by">{ctx.agentNameOf(record)}</span>
              {madeBy !== null && independent && (
                <>
                  , a different agent from {ctx.agentNameOf(madeBy.review)}, who revised it in{' '}
                  <RecordLink recordId={madeBy.review.id} open={ctx.openRecord}>
                    turn {madeBy.turn}
                  </RecordLink>
                </>
              )}
            </Row>
          )}
          <Row label="Where the review stands">
            <span data-testid="flow-verdict">{flowVerdictWords(path.verdict, words)}</span> ·{' '}
            {countOf(path.reviewerRevisions, 'reviewer revision')} ·{' '}
            {countOf(path.sendBacks, `${words.doer} send-back`)}
          </Row>
        </dl>
        {!independent && (
          <Banner tone="warning" className="text-xs" data-testid="not-independent">
            The same agent revised this {words.work} and reviewed it. This approval is not
            independent.
          </Banner>
        )}
      </section>

      {outcome === 'revised' && (
        <WhatChanged
          title="What this review changed"
          turn={view.turn}
          previous={reviewed}
          revised={record}
          previousLink={reviewedLink}
          revisedLink={
            <RecordLink recordId={publication?.id ?? null} open={ctx.openRecord}>
              the reviewer revision
            </RecordLink>
          }
        />
      )}
      {madeBy !== null && (
        <WhatChanged
          title={`What the revision under review changed (turn ${String(madeBy.turn)})`}
          turn={madeBy}
          previous={before}
          revised={reviewed}
          previousLink={
            <RecordLink recordId={madeBy.reviewedId} open={ctx.openRecord}>
              the {words.work} before it
            </RecordLink>
          }
          revisedLink={reviewedLink}
        />
      )}

      {words.independentCheck && (
        <IndependentCheck
          record={record}
          crId={crId}
          apiUrl={apiUrl}
          accessToken={accessToken}
          delivery={
            placed.evidence === null ? undefined : (
              <RecordLink recordId={placed.evidence.deliveryId} open={ctx.openRecord}>
                {placed.evidence.deliveryId === reviewedId ? reviewedLabel : 'another delivery'}
              </RecordLink>
            )
          }
        />
      )}
      <OwnExperiments record={record} />
    </div>
  );
}
