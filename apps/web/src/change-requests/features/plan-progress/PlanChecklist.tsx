'use client';

// The whole ask (`_plans/plan-checklist-component.md`): a CR's implementation
// plan on screen the way a `_plans/*.md` progress index reads. Every phase,
// its items nested underneath, one box per row, the running phase marked. No
// counts, no bar, no step chain, no diffs, no disclosures. One button, and only
// where the host asks for it (`skippable`, the CR page): Skip on an open plan
// step (_plans/agent-cr-wait-note-and-step-handoff.md 5.2).
//
// Takes `CrSnapshot` and `useMemo`s `derivePlanProgress` — the same seam
// `PlanProgress` sits on. No new reads of the snapshot below this component.
// Renders the derived model only: no `connected` prop, no reconnect
// indicator — the page owns connection state, this owns plan state.

import Link from 'next/link';
import { useMemo } from 'react';

import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { type BrowserApi, useOptionalBrowserApi } from '@/shared/lib/browserApi';
import { cn } from '@/shared/lib/utils';

import { derivePlanProgress } from './derive';
import { SkipStepAction } from './SkipStepAction';
import { ItemTickIcon, itemStatusWord, PhaseTickIcon, phaseTone } from './tickGlyph';
import type { ItemRow, PhaseProgress } from './types';

export type PlanChecklistLayout = 'top' | 'page';

// Layouts differ on the root element only — same markup, one class set each.
// `top` is text only: whatever hosts it owns the scroll box (the CR page's
// plan pane, under the detail panel), so a second `max-h`/`overflow-auto`
// here would nest two. `page` is `/plan`, uncapped, one size up.
const LAYOUT_CLASS: Record<PlanChecklistLayout, string> = {
  top: 'text-xs',
  page: 'text-sm',
};

// A row whose label is a paragraph (a rollback note is beyond-code evidence,
// not a checklist line) stops at three lines — the list has to stay scannable.
//
// Label and detail stack rather than sharing a row. A done step's detail is
// the developer's completion note — a sentence or three, not a word — and as
// a `shrink-0` flex sibling it took the width it wanted and squeezed the
// label to a sliver, so the one thing the row exists to say (`s6-dashboard —
// Dashboard outstanding nets out payments`) was the thing that disappeared.
// The step's own name reads first, at full width; the note sits under it,
// muted and clamped.
// Where Skip is offered: the api to send it with and the change request; null where it is not.
interface SkipHost {
  readonly api: BrowserApi;
  readonly changeRequestId: string;
}

function ItemLine({ item, skip }: { readonly item: ItemRow; readonly skip: SkipHost | null }) {
  return (
    <li
      className="flex items-start gap-1.5 pl-4"
      data-testid="plan-checklist-item"
      data-tick={item.tick}
    >
      <span className="shrink-0 pt-0.5">
        <ItemTickIcon tick={item.tick} />
      </span>
      <div className="min-w-0 flex-1">
        <span
          className={cn('line-clamp-3 break-words', item.muted === true && 'text-muted-foreground')}
        >
          {item.label}
        </span>
        {item.detail === undefined ? (
          // No `detail` to carry the meaning for a screen reader — the glyph
          // alone is `aria-hidden`, so this sibling says what it means.
          <span className="sr-only">{itemStatusWord(item.tick)}</span>
        ) : (
          <span className="line-clamp-2 break-words text-muted-foreground">{item.detail}</span>
        )}
        {skip !== null && item.skippable !== undefined && (
          <SkipStepAction
            api={skip.api}
            changeRequestId={skip.changeRequestId}
            planPhaseId={item.skippable.planPhaseId}
            stepId={item.skippable.stepId}
          />
        )}
      </div>
    </li>
  );
}

function PhaseLine({
  phase,
  skip,
}: {
  readonly phase: PhaseProgress;
  readonly skip: SkipHost | null;
}) {
  const tone = phaseTone(phase.status);
  const now = tone === 'now';
  // The plan's own steps are the rows (`plan-phases-and-steps.md` Design §4):
  // the planner's words, ticked by the developer's own reports. The file /
  // requirement / beyond-code evidence rows are the fallback, for a CR whose
  // plan was written before steps existed — an old CR still reads as a
  // checklist rather than as a phase with nothing under it.
  const items =
    phase.planSteps.length > 0 ? phase.planSteps : phase.itemGroups.flatMap((group) => group.items);
  return (
    <li
      data-testid="plan-checklist-phase"
      data-status={phase.status}
      data-now={now ? 'true' : undefined}
    >
      {/* The tick is pinned and the rest is one text flow: a wrapping row
          left the glyph orphaned on a line of its own whenever the title was
          longer than the column. */}
      <div className="flex items-baseline gap-1.5">
        <span className="shrink-0">
          <PhaseTickIcon status={phase.status} />
        </span>
        <span className="min-w-0 break-words">
          <span className={cn('font-medium', now && 'text-accent')}>
            Phase {phase.phaseNumber}: {phase.title}
          </span>{' '}
          <span className="text-muted-foreground">— {phase.status}</span>
        </span>
      </div>
      {/* Item rows nested, flat — no group headings (files/requirements/
          beyond-code all read the same here), all visible, no disclosure. */}
      {items.length > 0 && (
        <ul className="mt-0.5 flex flex-col gap-0.5">
          {items.map((item) => (
            <ItemLine key={item.id} item={item} skip={skip} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function PlanChecklist({
  snapshot,
  layout,
  className,
  skippable = false,
}: {
  readonly snapshot: CrSnapshot;
  readonly layout: PlanChecklistLayout;
  readonly className?: string;
  // Offer Skip on each open plan step (the CR page). Off by default.
  readonly skippable?: boolean;
}) {
  const progress = useMemo(() => derivePlanProgress(snapshot), [snapshot]);
  const api = useOptionalBrowserApi();
  const skip: SkipHost | null =
    skippable && api !== null ? { api, changeRequestId: snapshot.changeRequest.id } : null;
  // eslint-disable-next-line security/detect-object-injection -- typed PlanChecklistLayout
  const rootClass = LAYOUT_CLASS[layout];

  if (progress.phases.length === 0) {
    return (
      <p className={cn(rootClass, 'text-muted-foreground', className)} data-testid="plan-checklist">
        {progress.planWritten
          ? 'Plan written — phases not synthesized yet.'
          : 'Plan not written yet.'}
      </p>
    );
  }

  return (
    <div className={cn(rootClass, className)} data-testid="plan-checklist">
      {/* The one link on the checklist. Rows stay text (the component's own
          rule) — the way to the plan itself is here, on the header, and it
          opens the release planner's card rather than a raw file. */}
      <p className="mb-1.5">
        <Link
          href={`/change-requests/${snapshot.changeRequest.id}?view=pipeline&step=release_planner`}
          className="text-muted-foreground underline-offset-2 hover:underline"
          data-testid="plan-checklist-doc-link"
        >
          Plan document →
        </Link>
      </p>
      {/* A stale resynthesis (plan names a different phase count than the
          live rows) is never silent — one muted notice, the list still
          renders the live rows below it. */}
      {progress.mismatch && (
        <p className="mb-1.5 text-muted-foreground" data-testid="plan-checklist-mismatch">
          The plan's phase count no longer matches the live phases — showing what actually ran
          below.
        </p>
      )}
      <ol className="flex flex-col gap-2">
        {progress.phases.map((phase) => (
          <PhaseLine key={phase.id} phase={phase} skip={skip} />
        ))}
      </ol>
    </div>
  );
}
