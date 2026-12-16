'use client';

// One reviewable section: the redline body plus the four verbs.
//
// Collapse rule (req §19): from revision 2 on, a section that did not change
// renders collapsed to its header — the reviewer's attention belongs on the
// delta, and a nine-section re-read to find two edits is how review becomes a
// rubber stamp. Revision 1 has no delta, so everything opens. Collapse is
// LOCAL state: it is a view concern, and putting it in the reducer would make
// "did I scroll past this" part of the review record.

import { useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Pill } from '@/shared/components/ui/pill';
import { dispositionChip, sectionStatusChip } from '@/shared/lib/status';

import { DispositionBar, idSlug } from './DispositionBar';
import { RedlineView } from './RedlineView';
import type { DispositionVerb, SectionDisposition } from './reviewReducer';
import type { RedlineSection } from './reviewTypes';

export interface SectionCardProps {
  readonly section: RedlineSection;
  readonly disposition: SectionDisposition | null;
  // The review has a prior revision to diff against — the switch the collapse
  // rule turns on.
  readonly hasPriorRevision: boolean;
  readonly onSet: (verb: DispositionVerb, note: string) => void;
  readonly onClear: () => void;
}

export function SectionCard({
  section,
  disposition,
  hasPriorRevision,
  onSet,
  onClear,
}: SectionCardProps) {
  const collapsible = hasPriorRevision && !section.changed;
  const [open, setOpen] = useState(!collapsible);

  return (
    <article
      id={anchorId(section.id)}
      data-testid={`section-${idSlug(section.id)}`}
      className="flex flex-col gap-3 rounded-lg border p-4"
    >
      <header className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted-foreground">{section.doc}</p>
          <h3 className="text-base font-semibold">{section.title}</h3>
        </div>
        {section.status !== 'unchanged' && (
          <Pill className={sectionStatusChip(section.status)}>{section.status}</Pill>
        )}
        {disposition !== null && (
          <Pill className={dispositionChip(disposition.verb)}>{disposition.verb}</Pill>
        )}
        {collapsible && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-expanded={open}
            data-testid="section-toggle"
            onClick={() => {
              setOpen((value) => !value);
            }}
          >
            {open ? 'Hide' : 'Show'}
          </Button>
        )}
      </header>

      {open && <RedlineView blocks={section.blocks} />}

      <DispositionBar
        sectionId={section.id}
        disposition={disposition}
        onSet={onSet}
        onClear={onClear}
      />
    </article>
  );
}

// The scroll target the progress rail's dots jump to.
export function anchorId(sectionId: string): string {
  return `design-section-${idSlug(sectionId)}`;
}

/** Jump to a section — the one implementation, shared by the rail and the summary. */
export function scrollToSection(sectionId: string): void {
  document
    .querySelector(`#${anchorId(sectionId)}`)
    ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
