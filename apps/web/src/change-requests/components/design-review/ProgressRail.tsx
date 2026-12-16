'use client';

// "6 of 9 sections reviewed", plus one dot per section (req §20).
//
// The count is DERIVED by the reducer's `progress` selector and passed in —
// nothing here counts anything, and nothing stores a second copy of it. A dot
// jumps to its section, which is what makes a long document reviewable
// without scrolling for the one thing left open.

import { Button } from '@/shared/components/ui/button';
import type { DispositionedSection } from './reviewReducer';
import { scrollToSection } from './SectionCard';

const DOT = {
  accepted: 'bg-success',
  objection: 'bg-warning',
  open: 'bg-muted-foreground/40',
} as const;

export interface ProgressRailProps {
  readonly sections: readonly DispositionedSection[];
  readonly done: number;
  readonly total: number;
}

export function ProgressRail({ sections, done, total }: ProgressRailProps) {
  return (
    <nav
      aria-label="Review progress"
      data-testid="progress-rail"
      className="sticky top-0 z-10 flex flex-wrap items-center gap-3 rounded-lg border bg-card p-4"
    >
      <p className="text-sm font-medium" data-testid="progress-count">
        {done} of {total} sections reviewed
      </p>
      <ul className="flex flex-wrap items-center gap-1">
        {sections.map((entry) => (
          <li key={entry.section.id}>
            <Button
              type="button"
              variant="ghost"
              className="h-auto p-1"
              title={`${entry.section.doc} — ${entry.section.title}`}
              onClick={() => {
                scrollToSection(entry.section.id);
              }}
            >
              <span className="sr-only">
                {entry.section.title}: {entry.disposition?.verb ?? 'not reviewed'}
              </span>
              <span aria-hidden className={`block size-2 rounded-full ${dotClass(entry)}`} />
            </Button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function dotClass(entry: DispositionedSection): string {
  if (entry.disposition === null) return DOT.open;
  return entry.disposition.verb === 'accept' ? DOT.accepted : DOT.objection;
}
