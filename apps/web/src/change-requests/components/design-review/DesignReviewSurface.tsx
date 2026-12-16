'use client';

// Composition root for the design review (req §§18–23). It owns layout and
// nothing else: the hook owns the data, the reducer owns the state, and every
// component below is presentational.
//
// Top to bottom, in the order a reviewer actually works:
//   1. the summary card — the landing section (req §22)
//   2. the progress rail — how much is left, and a way to jump there (req §20)
//   3. the must-answer questions — what blocks approval (req §21)
//   4. one card per section — redline plus the four verbs (req §§19–20)
//   5. the verdict bar — the three decisions, gated (req §18)
//
// Above them, the inputs check (stage 4, 8, R16): whether anything landed since the change
// request's base. The redo dialog lives on the pipeline view, so its redo is the same link the
// Dispatcher's suggestion is (`?act=redo&step=&from=`), which opens the dialog there.

import type { RedoTarget } from '@rogo/api-schemas';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo } from 'react';
import { HighLevelDesignDialog } from '@/change-requests/components/high-level-design/HighLevelDesignDialog';
import { fromSolutionDesign } from '@/change-requests/components/high-level-design/view-model';
import { redoHrefOf } from '@/change-requests/lib/controlAct';
import { InputsCheck } from '@/dispatch/components/InputsCheck';
import { Button } from '@/shared/components/ui/button';

import { DesignReviewEmpty } from './DesignReviewEmpty';
import { MustAnswerPanel } from './MustAnswerPanel';
import { ProgressRail } from './ProgressRail';
import { ReviewSummaryCard } from './ReviewSummaryCard';
import {
  buildVerdict,
  prefilledConditions,
  prefilledReviseComments,
  progress,
  reviewableSections,
  summarySections,
  verdictGates,
} from './reviewReducer';
import { SectionCard } from './SectionCard';
import { useDesignReview } from './useDesignReview';
import { VerdictBar } from './VerdictBar';

export interface DesignReviewSurfaceProps {
  readonly apiUrl: string;
  readonly accessToken: string;
  readonly crId: string;
  readonly crNumber: number;
  readonly crTitle: string;
  readonly ticketId: string;
}

// The step a judgement names, for a page that does not hold the change request's steps. A brief
// is not redone here (the Epic's plan is reworked, or the brief edited).
const REDO_STEP_WORDS = new Map<RedoTarget, string>([
  ['high_level_design', 'the high-level design'],
  ['detailed_design', 'the detailed design'],
  ['plan', 'the plan'],
  ['implementation', 'the implementation'],
]);

/** The words for the step a judgement names on this page; null for a brief, or none. */
export function redoStepWords(step: RedoTarget | null): string | null {
  return step === null ? null : (REDO_STEP_WORDS.get(step) ?? null);
}

export function DesignReviewSurface({
  apiUrl,
  accessToken,
  crId,
  crNumber,
  crTitle,
  ticketId,
}: DesignReviewSurfaceProps) {
  const api = useDesignReview({ apiUrl, accessToken, crId, ticketId });
  const browserApi = useMemo(() => ({ apiUrl, accessToken }), [apiUrl, accessToken]);
  const router = useRouter();
  const { state } = api;
  const review = state.review;
  const highLevelDesign = useMemo(
    () => (review === null ? null : fromSolutionDesign(review.highLevelDesign)),
    [review],
  );

  if (review === null) {
    return <DesignReviewEmpty crNumber={crNumber} crTitle={crTitle} crId={crId} api={api} />;
  }

  const summary = summarySections(state);
  const reviewable = reviewableSections(state);
  const counts = progress(state);
  const gates = verdictGates(state);

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <div className="text-xs text-muted-foreground">
          CR-{crNumber} · design review · revision {review.revisionId}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="min-w-0 flex-1 text-2xl font-semibold">{crTitle}</h1>
          {/* The revision under review's high-level design, one click (high-level-design 8.1). */}
          <HighLevelDesignDialog
            model={highLevelDesign}
            title={`CR-${String(crNumber)}’s high-level design`}
            className="shrink-0"
          />
        </div>
        <p className="text-sm text-muted-foreground">
          Give every section a verb, answer what blocks approval, then decide.{' '}
          <Button asChild variant="link" className="h-auto p-0 text-sm">
            <Link href={`/change-requests/${crId}?view=pipeline`}>Open the pipeline view</Link>
          </Button>
        </p>
      </header>

      <InputsCheck
        api={browserApi}
        changeRequestId={crId}
        redoLabel={redoStepWords}
        onRedo={(fill) => {
          router.push(redoHrefOf(crId, fill));
        }}
      />

      <ReviewSummaryCard
        sections={summary}
        revisionId={review.revisionId}
        priorRevisionId={review.priorRevisionId}
        reviewable={reviewable}
        traceability={review.traceability}
      />

      <ProgressRail sections={reviewable} done={counts.done} total={counts.total} />

      <MustAnswerPanel
        questions={review.mustAnswer}
        answers={state.answers}
        onAnswer={api.answerQuestion}
      />

      <div className="flex flex-col gap-6">
        {reviewable.map((entry) => (
          <SectionCard
            key={entry.section.id}
            section={entry.section}
            disposition={entry.disposition}
            hasPriorRevision={review.priorRevisionId !== null}
            onSet={(verb, note) => {
              api.setDisposition(entry.section.id, verb, note);
            }}
            onClear={() => {
              api.clearDisposition(entry.section.id);
            }}
          />
        ))}
      </div>

      <VerdictBar
        revisionId={review.revisionId}
        gates={gates}
        prefilledConditions={prefilledConditions(state)}
        prefilledComments={prefilledReviseComments(state)}
        busy={api.busy}
        posted={state.verdictPosted}
        error={state.error}
        onSubmit={(choice, extras) => {
          void api.submitVerdict(buildVerdict(state, choice, extras));
        }}
      />
    </div>
  );
}
