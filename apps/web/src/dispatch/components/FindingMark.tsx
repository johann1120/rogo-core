'use client';

// The Dispatcher's mark on a piece of work (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 7c "On the Dashboard"; the prototype's `fm()` and `findingMarks()`): a small ink mark beside a
// row's state when it is held, out of date or overlaps other open work. Ink, never amber: amber is
// only ever work that waits for you (stage 3, decision 3). Hovering or focusing it names the
// finding.
//
// Held (_plans/functional-areas/functional-area-hierarchy.md, Phase 5, 1.7): it waits for started
// work it overlaps — a draft whose turn has come, or the later-started of two running ones — or its
// code map is invalid. The mark carries the facts (`held`), so a surface beside it can offer Allow
// together: the Work Items pane's readiness line, the change request page, the Dashboard's card.
//
// Used by the line, the column's Your turn items, the Work Items pane's rows and the change
// request page. A caller fills the marks from the wire with `findingMarksOf` (one change request)
// or `findingMarksByChangeRequest` (all of them, once per read).
//
// The name shows in a bubble in the top layer (`popover="manual"`), so a row that clips its text
// never clips it, and it opens nothing else's popover. The mark itself is named for a screen
// reader ("Out of date: …"); the bubble only shows the same words.

import type { DispatchReport, NextItem, Overlap } from '@rogo/api-schemas';
import { listOf } from '@rogo/api-schemas/primitives';
import { type KeyboardEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import type { AllowPair } from '@/dispatch/lib/dispatchClient';
import { Button } from '@/shared/components/ui/button';
import { cn } from '@/shared/lib/utils';

import { HeldIcon, LandedIcon, OverlapIcon } from './DispatchIcons';
import {
  BARE_LOOKUPS,
  type DispatchLookups,
  judgementLine,
  outOfDateWhy,
  STRENGTH_WORDS,
  type WaitsForNamed,
  waitsNoteText,
  waitsNoteWords,
} from './dispatchWords';

/** Which finding a mark stands for. */
export type FindingKind = 'held' | 'out_of_date' | 'overlap';

/** What holds a change request, for a surface that offers Allow together beside the mark. */
export interface HeldFacts {
  readonly reason: 'overlap' | 'code_map_invalid';
  /** Every piece of started work it waits for, its functional areas named. */
  readonly waitsFor: readonly WaitsForNamed[];
  /** A person may start it, warned (the Dispatcher is off, or the code map is invalid). */
  readonly startable: boolean;
  /** The permissions that let it run beside each: Allow together. */
  readonly allow: readonly AllowPair[];
}

/** One mark, as a caller fills it from the wire: the finding, and its one line of why. */
export interface FindingMarkProps {
  readonly kind: FindingKind;
  readonly why: string;
  readonly className?: string | undefined;
  /** `held` only: what holds it. */
  readonly held?: HeldFacts | undefined;
}

export const FINDING_TITLE: ReadonlyMap<FindingKind, string> = new Map([
  ['held', 'Held'],
  ['out_of_date', 'Out of date'],
  ['overlap', 'Overlaps'],
]);

function FindingIcon({ kind }: { readonly kind: FindingKind }) {
  switch (kind) {
    case 'held': {
      return <HeldIcon className="size-3" />;
    }
    case 'out_of_date': {
      return <LandedIcon className="size-3" />;
    }
    case 'overlap': {
      return <OverlapIcon className="size-3" />;
    }
  }
}

/** Between the bubble and the mark, and the least kept from the viewport's edges. */
const GAP = 6;
const EDGE = 8;

// Under the mark (above when there is no room), its left edge at the mark's, inside the viewport.
function place(tip: HTMLElement, anchor: HTMLElement): void {
  const rect = anchor.getBoundingClientRect();
  const viewportWidth = document.documentElement.clientWidth;
  const width = tip.offsetWidth;
  const height = tip.offsetHeight;
  const left = Math.max(EDGE, Math.min(rect.left - 6, viewportWidth - width - EDGE));
  let top = rect.bottom + GAP;
  if (top + height > window.innerHeight - EDGE) top = Math.max(EDGE, rect.top - GAP - height);
  tip.style.left = `${String(left)}px`;
  tip.style.top = `${String(top)}px`;
}

function isShowing(element: HTMLElement): boolean {
  try {
    return element.matches(':popover-open');
  } catch {
    return false;
  }
}

export function FindingMark({ kind, why, className }: FindingMarkProps) {
  const title = FINDING_TITLE.get(kind) ?? 'Finding';
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const tipId = useId();

  useLayoutEffect(() => {
    const tip = tipRef.current;
    const anchor = anchorRef.current;
    if (!open || tip === null || anchor === null) return;
    if (typeof tip.showPopover === 'function' && !isShowing(tip)) tip.showPopover();
    place(tip, anchor);
    return () => {
      if (typeof tip.hidePopover === 'function' && isShowing(tip)) tip.hidePopover();
    };
  }, [open]);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== 'Escape' || !open) return;
    // Esc closes the bubble, and nothing else (not the row's card).
    event.stopPropagation();
    setOpen(false);
  };

  return (
    <>
      {/* A button, so it is reached with Tab and named there; a tap shows the bubble too
          (no hover on a touch screen), and does not open the row it sits in. */}
      <Button
        ref={anchorRef}
        type="button"
        variant="ghost"
        size="icon"
        aria-label={`${title}: ${why}`}
        data-slot="finding-mark"
        data-kind={kind}
        data-open={open ? true : undefined}
        className={cn(
          'relative z-[1] size-4.25 cursor-help rounded-sm align-middle text-foreground focus-visible:bg-muted',
          className,
        )}
        onMouseEnter={() => {
          setOpen(true);
        }}
        onMouseLeave={() => {
          setOpen(false);
        }}
        onFocus={() => {
          setOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
        }}
        onClick={(event) => {
          event.stopPropagation();
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
      >
        <FindingIcon kind={kind} />
      </Button>
      {open ? (
        <div
          ref={tipRef}
          id={tipId}
          popover="manual"
          aria-hidden="true"
          data-slot="finding-mark-tip"
          className={cn(
            'pointer-events-none fixed inset-auto m-0 max-w-[min(21rem,calc(100vw-16px))] rounded-md border-0 bg-primary px-2.5 py-1.5 text-xs leading-[1.1rem] font-normal whitespace-normal text-primary-foreground shadow-lg',
            'transition-opacity duration-100 ease-out starting:opacity-0 motion-reduce:transition-none',
          )}
        >
          <b className="font-semibold">{title}</b> {why}
        </div>
      ) : null}
    </>
  );
}

/** The marks beside one state, ink, side by side; nothing when there are none. */
export function FindingMarks({
  marks,
  className,
}: {
  readonly marks: readonly FindingMarkProps[];
  readonly className?: string | undefined;
}) {
  if (marks.length === 0) return null;
  return (
    <span
      data-slot="finding-marks"
      className={cn('inline-flex shrink-0 items-center gap-px', className)}
    >
      {marks.map((mark) => (
        <FindingMark key={mark.kind} kind={mark.kind} why={mark.why} className={mark.className} />
      ))}
    </span>
  );
}

// ── Picking the marks out of a report ───────────────────────────────────────

type OutOfDateFinding = DispatchReport['outOfDate'][number];

// What a mark says of one out-of-date finding: its why, then its judgement in brief.
function outOfDateMarkWhy(
  finding: OutOfDateFinding,
  report: DispatchReport,
  lookups: DispatchLookups,
): string {
  const why = outOfDateWhy(finding, lookups);
  if (finding.kind === 'plan_moved') {
    return finding.what === '' ? why : `${why} What changes: ${finding.what}`;
  }
  if (finding.kind !== 'landed') return why;
  const line = judgementLine(
    finding.judgement,
    report.judged,
    lookups.waitsOn?.(finding.changeRequest.id) ?? [],
  );
  if (line.judged) return `${why} Judged: ${line.label.toLowerCase()}.`;
  return `${why} ${line.label} ${line.text}`;
}

// Where two pieces meet, for a mark: the functional areas, or the capability.
function meetWords(overlap: Overlap, lookups: DispatchLookups): string {
  if (overlap.capability !== null) {
    return `${overlap.capability.name}, across ${overlap.repositoryName} and ${overlap.capability.otherRepositoryName}`;
  }
  const names = [
    ...new Set(
      overlap.functionalAreas.flatMap((pair) => [
        lookups.functionalAreaName(overlap.repositoryId, pair.a),
        lookups.functionalAreaName(overlap.repositoryId, pair.b),
      ]),
    ),
  ];
  return listOf(names);
}

type Ready = Extract<NextItem, { kind: 'ready' }>;

// Its functional areas named, each once.
function named(lookups: DispatchLookups, repositoryId: string, ids: readonly string[]): string[] {
  return [...new Set(ids.map((id) => lookups.functionalAreaName(repositoryId, id)))];
}

// What it waits for, by the earlier one's id, and the permission that lets it run beside each.
interface Waits {
  readonly waits: Map<string, WaitsForNamed>;
  readonly allow: Map<string, AllowPair>;
}

// A held draft's own list, as Next has it.
function waitsOfNext(next: Ready | undefined, lookups: DispatchLookups, into: Waits): void {
  if (next === undefined) return;
  for (const wait of next.waitsFor) {
    into.waits.set(wait.changeRequestId, {
      changeRequestId: wait.changeRequestId,
      displayNumber: wait.ref.displayNumber,
      functionalAreas: named(lookups, next.changeRequest.repositoryId, wait.functionalAreas),
    });
    into.allow.set(wait.changeRequestId, wait.permission);
  }
}

// Every overlap whose permission would let it run beside the other one.
function waitsOfOverlaps(
  report: DispatchReport,
  changeRequestId: string,
  lookups: DispatchLookups,
  into: Waits,
): void {
  for (const overlap of report.overlaps) {
    const pair = overlap.permission;
    if (pair?.laterChangeRequestId !== changeRequestId) continue;
    const earlier = [overlap.a, overlap.b].find((ref) => ref.id === pair.earlierChangeRequestId);
    if (earlier === undefined) continue;
    // The held one's own functional areas where they meet; a capability's name across two.
    const side = overlap.a.id === changeRequestId ? 'a' : 'b';
    const ids = overlap.functionalAreas.map((met) => (side === 'a' ? met.a : met.b));
    const where =
      overlap.capability === null
        ? named(lookups, overlap.repositoryId, ids)
        : [overlap.capability.name];
    const have = into.waits.get(earlier.id)?.functionalAreas ?? [];
    into.waits.set(earlier.id, {
      changeRequestId: earlier.id,
      displayNumber: earlier.displayNumber,
      functionalAreas: [...new Set([...have, ...where])],
    });
    if (!into.allow.has(earlier.id)) into.allow.set(earlier.id, pair);
  }
}

// A report without Next (an older api, a stub that passed a shape check on the other lists)
// holds nothing: read as empty, never dereferenced.
function nextOf(report: DispatchReport): readonly DispatchReport['next'][number][] {
  return (report as { readonly next?: DispatchReport['next'] }).next ?? [];
}

/**
 * What holds one change request, from the report: a draft Next lists as held (`overlap` or
 * `code_map_invalid`, with every piece of started work it waits for), and every overlap whose
 * permission would let it run beside the other — a draft that meets started work, or the
 * later-started of two running ones (switched off, the one to pause). Null when nothing holds it.
 */
export function heldOf(
  report: DispatchReport | null,
  changeRequestId: string,
  lookups: DispatchLookups = BARE_LOOKUPS,
): HeldFacts | null {
  if (report === null) return null;
  const next = nextOf(report).find(
    (item): item is Ready =>
      item.kind === 'ready' &&
      item.changeRequest.id === changeRequestId &&
      (item.held === 'overlap' || item.held === 'code_map_invalid'),
  );
  const found: Waits = { waits: new Map(), allow: new Map() };
  waitsOfNext(next, lookups, found);
  waitsOfOverlaps(report, changeRequestId, lookups, found);
  if (next === undefined && found.waits.size === 0) return null;
  return {
    reason: next?.held === 'code_map_invalid' ? 'code_map_invalid' : 'overlap',
    waitsFor: [...found.waits.values()],
    startable: next !== undefined && next.proposes !== null,
    allow: [...found.allow.values()],
  };
}

/**
 * The marks of one change request: held (it waits for started work it overlaps, or its code map
 * is invalid), out of date (unless a model judged what landed does not affect it, or its base
 * cannot be read), and overlaps, each with its one line of why.
 */
export function findingMarksOf(
  report: DispatchReport | null,
  changeRequestId: string,
  lookups: DispatchLookups = BARE_LOOKUPS,
): FindingMarkProps[] {
  if (report === null) return [];
  const marks: FindingMarkProps[] = [];
  const held = heldOf(report, changeRequestId, lookups);
  if (held !== null) {
    const words = waitsNoteWords('held', held.reason, held.waitsFor.length);
    marks.push({
      kind: 'held',
      why: waitsNoteText(words, held.waitsFor, { lead: false }),
      held,
    });
  }
  const stale = report.outOfDate.filter(
    (finding) =>
      finding.changeRequest.id === changeRequestId &&
      finding.kind !== 'basis_unknown' &&
      !(finding.kind === 'landed' && finding.judgement.status === 'unaffected'),
  );
  if (stale.length > 0) {
    marks.push({
      kind: 'out_of_date',
      why: stale.map((finding) => outOfDateMarkWhy(finding, report, lookups)).join(' '),
    });
  }
  const overlaps = report.overlaps.filter(
    (overlap) => overlap.a.id === changeRequestId || overlap.b.id === changeRequestId,
  );
  if (overlaps.length > 0) {
    marks.push({
      kind: 'overlap',
      why: overlaps
        .map((overlap) => {
          const other = overlap.a.id === changeRequestId ? overlap.b : overlap.a;
          const strength = STRENGTH_WORDS.get(overlap.strength) ?? '';
          return `With ${other.displayNumber} in ${meetWords(overlap, lookups)}: ${strength}.`;
        })
        .join(' '),
    });
  }
  return marks;
}

/** Every change request's marks, once per read: what the line and the column look up. */
export function findingMarksByChangeRequest(
  report: DispatchReport | null,
  lookups: DispatchLookups = BARE_LOOKUPS,
): ReadonlyMap<string, readonly FindingMarkProps[]> {
  const out = new Map<string, readonly FindingMarkProps[]>();
  if (report === null) return out;
  const ids = new Set<string>([
    ...nextOf(report).flatMap((item) => (item.kind === 'ready' ? [item.changeRequest.id] : [])),
    ...report.outOfDate.map((finding) => finding.changeRequest.id),
    ...report.overlaps
      .flatMap((overlap) => [overlap.a, overlap.b])
      .filter((ref) => ref.kind === 'change_request')
      .map((ref) => ref.id),
  ]);
  for (const id of ids) {
    const marks = findingMarksOf(report, id, lookups);
    if (marks.length > 0) out.set(id, marks);
  }
  return out;
}
