'use client';

// Where a change request came from, under its title
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunks 4d and 4f,
// "The CR page"): "from RQ-22 <title>, intake 1", a link to that intake, and
// what the analyst understood the work item to ask.
//
// A CR made by intake says so in `metadata.origin` (feature `cr-intake`); only
// then is its intake read (`/api/cr-intake/by-change-request/:id`, then the
// intake itself for its proposal). A CR that began before chunk 4c has no such
// origin: it keeps its intake step on the rail, and here only its work item.
// Every read is best-effort: without it the line names the work item alone.

import type { IntakeView, LinkedWorkItem, ProposalVersionView } from '@rogo/api-schemas';
import Link from 'next/link';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fetchIntake, fetchIntakeOfChangeRequest } from '@/change-requests/lib/crIntakeClient';
import { Button } from '@/shared/components/ui/button';
import type { BrowserApi } from '@/shared/lib/browserApi';
import { WorkItemRef } from '@/work-tracking/components/work-items/WorkItemRef';

// The feature a CR made by change request intake names as its origin.
const CR_INTAKE_FEATURE = 'cr-intake';

/** Whether the CR's metadata says change request intake made it. */
export function madeByIntake(metadata?: Record<string, unknown>): boolean {
  const origin = metadata?.['origin'];
  if (typeof origin !== 'object' || origin === null) return false;
  return (origin as { feature?: unknown }).feature === CR_INTAKE_FEATURE;
}

/**
 * What the analyst understood, in a line or two: the summary of the proposal's
 * "understood" — its first entry (_plans/reason-lists-headline-first.md). The
 * rest is one click away, on the intake this line links to.
 */
export function summaryOf(proposal: ProposalVersionView | null): string | null {
  return proposal?.proposal.understood?.[0] ?? null;
}

export function originKeyOf(metadata?: Record<string, unknown>): string | null {
  const origin = metadata?.['origin'];
  if (typeof origin !== 'object' || origin === null) return null;
  const key = (origin as { key?: unknown }).key;
  return typeof key === 'string' ? key : null;
}

export interface IntakeOriginRead {
  readonly intake: IntakeView;
  readonly proposal: ProposalVersionView | null;
}

export function useIntakeOrigin(
  api: BrowserApi,
  changeRequestId: string,
  metadata: Record<string, unknown> | undefined,
): IntakeOriginRead | null {
  const enabled = madeByIntake(metadata);
  const { apiUrl, accessToken } = api;
  const [origin, setOrigin] = useState<IntakeOriginRead | null>(null);
  useEffect(() => {
    if (!enabled) return;
    // Aborted when the CR changes or the page goes: a late answer is dropped.
    const gone = new AbortController();
    const stopped = (): boolean => gone.signal.aborted;
    const reader = { apiUrl, accessToken };
    void (async () => {
      try {
        const intake = await fetchIntakeOfChangeRequest(reader, changeRequestId);
        if (intake === null || stopped()) return;
        setOrigin({ intake, proposal: null });
        const detail = await fetchIntake(reader, intake.customerId, intake.id);
        if (!stopped()) setOrigin({ intake, proposal: detail.proposal });
      } catch {
        // Best-effort: the line keeps what it has.
      }
    })();
    return () => {
      gone.abort();
    };
  }, [apiUrl, accessToken, changeRequestId, enabled]);
  return enabled ? origin : null;
}

// The summary on one line, the page's full width; "more" opens the rest when
// it does not fit (_plans/cr-focus-view-declutter.md 6.1). A summary that fits
// shows no affordance.
function Summary({ text }: { readonly text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null || expanded) return;
    const measure = () => {
      setOverflows(el.scrollWidth > el.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [expanded]);
  return (
    <p className="flex min-w-0 items-baseline gap-2 text-xs text-muted-foreground">
      <span
        ref={ref}
        className={expanded ? 'min-w-0' : 'min-w-0 truncate'}
        data-testid="cr-intake-summary"
      >
        {text}
      </span>
      {overflows || expanded ? (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto shrink-0 p-0 text-xs"
          aria-expanded={expanded}
          onClick={() => {
            setExpanded(!expanded);
          }}
          data-testid="cr-intake-summary-toggle"
        >
          {expanded ? 'less' : 'more'}
        </Button>
      ) : null}
    </p>
  );
}

export function intakeWorkItemRef(
  intake: IntakeView | undefined,
  workItem: LinkedWorkItem | null,
): string {
  return intake === undefined || workItem?.id === intake.workItemId
    ? (workItem?.displayNumber ?? '')
    : intake.workItemRef;
}

export function IntakeOrigin({
  origin,
  workItem,
}: {
  readonly origin: IntakeOriginRead | null;
  /** Its work item (chunk 4d); null when it has none or it could not be read. */
  readonly workItem: LinkedWorkItem | null;
}) {
  if (workItem === null && origin === null) return null;
  const intake = origin?.intake;
  const summary = summaryOf(origin?.proposal ?? null);
  const ref = intakeWorkItemRef(intake, workItem);
  return (
    <>
      <p
        className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
        data-testid="cr-work-item"
      >
        from{' '}
        <span className="inline-flex min-w-0 items-center">
          {workItem === null ? (
            <span className="font-mono">{intake?.workItemRef}</span>
          ) : (
            <WorkItemRef item={workItem} className="text-foreground" />
          )}
          {intake === undefined ? null : ','}
        </span>
        {/* The space is for the line's text; a flex row lays it out as nothing. */}
        {intake === undefined ? null : ' '}
        {intake === undefined ? null : (
          <Link
            href={`/work-items/${encodeURIComponent(ref)}/intake/${String(intake.number)}`}
            className="shrink-0 text-info hover:underline"
          >
            intake {intake.number}
          </Link>
        )}
      </p>
      {summary === null ? null : <Summary key={summary} text={summary} />}
    </>
  );
}
