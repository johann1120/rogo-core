'use client';

// The reviewer's landing card (req §22): `review-summary.md`, rendered first
// and open, above every reviewable section.
//
// It is not itself reviewable — it is the designer's summary OF the sections
// below, and asking for a verb on it would mean reviewing the same design
// twice. That is why the reducer partitions it out of `reviewableSections`
// and it never counts toward progress.
//
// On revision 2 and up the card leads with the delta, because the delta is
// what a returning reviewer actually reads: "Revision 3 — 2 of 9 sections
// changed" is the sentence that decides where they look first.

import { Button } from '@/shared/components/ui/button';

import { RedlineView } from './RedlineView';
import type { DispositionedSection } from './reviewReducer';
import type { RedlineSection, Traceability } from './reviewTypes';
import { scrollToSection } from './SectionCard';

export interface ReviewSummaryCardProps {
  readonly sections: readonly RedlineSection[];
  readonly revisionId: number;
  readonly priorRevisionId: number | null;
  // The reviewable sections, so the delta line can count and link the changed
  // ones. Counting here rather than storing a `changedSections` field keeps
  // one source of truth for "what moved".
  readonly reviewable: readonly DispositionedSection[];
  readonly traceability: Traceability;
}

export function ReviewSummaryCard({
  sections,
  revisionId,
  priorRevisionId,
  reviewable,
  traceability,
}: ReviewSummaryCardProps) {
  const changed = reviewable.filter((entry) => entry.section.changed);
  return (
    <section
      aria-label="Review summary"
      data-testid="review-summary"
      className="flex flex-col gap-3 rounded-lg border p-4"
    >
      <header className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">Review summary</h2>
        <p className="text-sm text-muted-foreground" data-testid="revision-line">
          {priorRevisionId === null
            ? `Revision ${String(revisionId)} — the first design submitted for review.`
            : `Revision ${String(revisionId)} — ${String(changed.length)} of ${String(reviewable.length)} sections changed since revision ${String(priorRevisionId)}.`}
        </p>
      </header>

      {changed.length > 0 && (
        <ul className="flex flex-wrap items-center gap-2" data-testid="changed-sections">
          {changed.map((entry) => (
            <li key={entry.section.id}>
              <Button
                type="button"
                variant="link"
                className="h-auto p-0 text-xs"
                onClick={() => {
                  scrollToSection(entry.section.id);
                }}
              >
                {entry.section.title}
              </Button>
            </li>
          ))}
        </ul>
      )}

      <Coverage traceability={traceability} />

      {sections.map((section) => (
        <div key={section.id} className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{section.title}</h3>
          <RedlineView blocks={section.blocks} />
        </div>
      ))}

      {sections.length === 0 && (
        <p className="text-sm text-muted-foreground">
          This design rendered no review summary — read the sections below directly.
        </p>
      )}
    </section>
  );
}

// The coverage answer req §22 wants, from the structured traceability the
// server derived — never re-counted out of the rendered prose.
function Coverage({ traceability }: { readonly traceability: Traceability }) {
  const covered = traceability.rows.filter((row) => row.components.length > 0).length;
  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm" data-testid="coverage">
      <div className="flex items-baseline gap-1">
        <dt className="text-muted-foreground">Requirements covered</dt>
        <dd className="font-medium">
          {covered}/{traceability.rows.length}
        </dd>
      </div>
      <div className="flex items-baseline gap-1">
        <dt className="text-muted-foreground">Not addressed</dt>
        <dd className="font-medium">{traceability.notAddressed.length}</dd>
      </div>
      <div className="flex items-baseline gap-1">
        <dt className="text-muted-foreground">Derived by design</dt>
        <dd className="font-medium">{traceability.derivedRequirements.length}</dd>
      </div>
      {traceability.verificationIn !== undefined && (
        <div className="flex items-baseline gap-1" data-testid="verification-in">
          <dt className="text-muted-foreground">Verification</dt>
          <dd className="font-medium">in {traceability.verificationIn}</dd>
        </div>
      )}
    </dl>
  );
}
