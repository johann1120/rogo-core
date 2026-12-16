'use client';

// The Dispatcher's section of the Dashboard's column (_plans/initiatives-and-epics/
// detailed-design-stage4.md, 7c "On the Dashboard" and 8 "The switch"; the prototype's
// `dispatcherSection`): its switch in the header, Acts on its own: Off / On; then Next, in order;
// Out of date, longest first, with what a model judged unaffected folded under "Judged
// unaffected"; Overlaps, strongest first; then "Done by the Dispatcher", its log. Each list shows
// only with something in it. Each item is a finding with its one line of why and what it offers
// (`Suggestion`, its offers through `<ItemOffers>`; _plans/next-actions.md 8.1).
//
// The Dashboard's filters narrow it as they narrow the column: the caller says which pieces of
// work are shown (`visible`), and the section says how many findings the filters hide.
//
// It owns no read: the report, a failed read and every call but the offers' are the caller's;
// an offer done asks the caller to read again (`onActed`). An overlap of two started change
// requests offers only Dismiss, unless one should wait for the other.
//
// Phase 5 (_plans/functional-areas/functional-area-hierarchy.md, 1.7, 1.10, 5.4 and 5.6): a draft
// held because it overlaps started work says what it waits for — each change request a link,
// with the functional areas where they meet — and offers Allow together; an overlap that holds one
// of its two offers Allow together too, and, switched off, the pause of the later-started one
// ("Pause CR-43 until CR-41 lands"). "Running together" lists the permissions in force, each with
// Revoke. The log says what the Dispatcher paused and resumed. A held draft whose blocker is a
// completed change request whose merge is still waited for offers "Release CR-41 (won't merge)":
// its pull request closed unmerged, and nothing else would ever release it.

import type {
  DispatchPermission,
  DispatchReport,
  DispatchWorkRef,
  NextItem,
  OutOfDate,
  Overlap,
} from '@rogo/api-schemas';
import { countOf, errorMessage } from '@rogo/api-schemas/primitives';
import { type ReactNode, useId, useState } from 'react';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { CheckIcon, ChevronRightIcon } from '@/shared/components/ui/icons';
import { SegmentedControl } from '@/shared/components/ui/segmented-control';
import { KindIcon } from '@/work-tracking/components/work-items/KindIcon';

import { ActedLog } from './ActedLog';
import { DispatchIcon, OverlapIcon } from './DispatchIcons';
import {
  ageWords,
  changeRequestNumberIn,
  type DispatchLookups,
  isJudgedUnaffected,
  judgedTodayWords,
  nextWhat,
  nextWhy,
  outOfDateJudgement,
  outOfDateSince,
  outOfDateWhy,
  overlapTitle,
  overlapWhere,
  overlapWhy,
  permissionWords,
  STRENGTH_WORDS,
} from './dispatchWords';
import { ItemOffers } from './in-flight/ItemOffers';
import { Suggestion } from './Suggestion';
import { WaitsForLinks } from './WaitsNote';

export interface DispatcherSectionProps {
  readonly showControl?: boolean;
  /** Null until the first read. */
  readonly report: DispatchReport | null;
  /** Why the report cannot be read; null when it can (a stale report is kept and shown). */
  readonly error: string | null;
  readonly lookups: DispatchLookups;
  readonly nowMs: number;
  /** Whether the Dashboard's filters show a piece of work; every finding names one or two. */
  readonly visible?: ((refs: readonly DispatchWorkRef[]) => boolean) | undefined;
  /** Whether a piece of work has a row on the line to mark and open. */
  readonly hasRow?: ((id: string) => boolean) | undefined;
  readonly hotId?: string | null;
  readonly onHover?: ((id: string | null) => void) | undefined;
  readonly onOpen?: ((id: string) => void) | undefined;
  /** A finding's offer was done: read again what it changed. */
  readonly onActed?: (() => void) | undefined;
  /** The live permissions, "Running together"; null or absent while unread. */
  readonly permissions?: readonly DispatchPermission[] | null | undefined;
  /** Revoke a permission; rejects with what went wrong. Absent: not offered. */
  readonly onRevoke?: ((permissionId: string) => Promise<void>) | undefined;
  /**
   * Release (won't merge): a completed change request whose merge is waited for stops holding;
   * rejects with what went wrong. Absent: not offered.
   */
  readonly onRelease?: ((changeRequestId: string) => Promise<void>) | undefined;
  /** The switch; rejects with what went wrong. */
  readonly onSwitch: (acts: boolean) => Promise<void>;
  /** Reset the filters that hide findings. */
  readonly onShowAll?: (() => void) | undefined;
  /** Read the report again, after a failed read. */
  readonly onRetry?: (() => void) | undefined;
}

type Switch = 'off' | 'on';

const SWITCH_OPTIONS: readonly { value: Switch; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'on', label: 'On' },
];

const everything = (): boolean => true;
const noRow = (): boolean => false;

function Empty({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex items-center gap-2.5 px-3.5 pt-1 pb-3 text-[13px] text-muted-foreground">
      <span className="grid size-5 shrink-0 place-items-center rounded-full bg-success/15 text-success">
        <CheckIcon className="size-3" />
      </span>
      {children}
    </div>
  );
}

function SubHead({
  id,
  title,
  count,
  hint,
}: {
  readonly id: string;
  readonly title: string;
  readonly count: number;
  readonly hint: string;
}) {
  return (
    <div className="flex items-baseline gap-2 px-3.5 pt-3 pb-1 pl-10">
      <h3 id={id} className="text-[13px] font-semibold">
        {title}
      </h3>
      <span className="text-[13px] text-muted-foreground tabular-nums">{count}</span>
      <span className="ml-auto text-xs text-muted-foreground">{hint}</span>
    </div>
  );
}

function ChangeRequestSubject({
  displayNumber,
  title,
}: {
  readonly displayNumber: string;
  readonly title: string;
}) {
  return (
    <>
      <span className="shrink-0 font-mono text-xs text-muted-foreground">{displayNumber}</span>
      <span className="min-w-0 truncate">{title}</span>
    </>
  );
}

function RefSubject({ work }: { readonly work: DispatchWorkRef }) {
  if (work.kind === 'change_request') {
    return <ChangeRequestSubject displayNumber={work.displayNumber} title={work.title} />;
  }
  return (
    <>
      <KindIcon kind={work.workItemKind} size={13} />
      <span className="shrink-0 font-mono text-xs text-muted-foreground">{work.displayNumber}</span>
      <span className="min-w-0 truncate">{work.title}</span>
    </>
  );
}

// "Release CR-41 (won't merge)": a blocker that completed and whose merge is waited for — its
// pull request closed unmerged — released by a person.
function ReleaseButton({
  changeRequestId,
  displayNumber,
  onRelease,
}: {
  readonly changeRequestId: string;
  readonly displayNumber: string;
  readonly onRelease: (changeRequestId: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const release = (): void => {
    setBusy(true);
    setFailed(null);
    onRelease(changeRequestId).then(
      () => {
        setBusy(false);
      },
      (error: unknown) => {
        setBusy(false);
        const message = errorMessage(error, 'the api did not answer');
        setFailed(`${displayNumber} was not released: ${message}. Try again.`);
      },
    );
  };
  return (
    <span className="flex flex-col items-start gap-0.5">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-7 px-2.5"
        disabled={busy}
        onClick={release}
      >
        {`Release ${displayNumber} (won’t merge)`}
      </Button>
      {failed === null ? null : (
        <span role="alert" className="text-xs text-destructive">
          {failed}
        </span>
      )}
    </span>
  );
}

// Under a held draft's why: "Waits for CR-41 (Workflow) and CR-43", each a link; and for each
// one that completed with its merge still waited for, its release.
function WaitsForLine({
  item,
  lookups,
  onRelease,
}: {
  readonly item: NextItem;
  readonly lookups: DispatchLookups;
  readonly onRelease: ((changeRequestId: string) => Promise<void>) | undefined;
}) {
  if (item.kind !== 'ready' || item.waitsFor.length === 0) return null;
  const repositoryId = item.changeRequest.repositoryId;
  const waits = item.waitsFor.map((wait) => ({
    changeRequestId: wait.changeRequestId,
    displayNumber: wait.ref.displayNumber,
    functionalAreas: [
      ...new Set(wait.functionalAreas.map((id) => lookups.functionalAreaName(repositoryId, id))),
    ],
  }));
  // Completed, its merge not seen: the only started work a report names as `done`.
  const unmerged = item.waitsFor.filter((wait) => wait.ref.state === 'done');
  const line = (
    <p data-slot="waits-for" className="text-muted-foreground">
      <span className="font-medium text-foreground">Waits for</span> <WaitsForLinks waits={waits} />
    </p>
  );
  if (onRelease === undefined || unmerged.length === 0) return line;
  return (
    <>
      {line}
      <span className="flex flex-wrap gap-2 pt-1">
        {unmerged.map((wait) => (
          <ReleaseButton
            key={wait.changeRequestId}
            changeRequestId={wait.changeRequestId}
            displayNumber={wait.ref.displayNumber}
            onRelease={onRelease}
          />
        ))}
      </span>
    </>
  );
}

function nextRefs(item: NextItem): DispatchWorkRef[] {
  return [item.kind === 'start_intake' ? item.workItem : item.changeRequest];
}

/** What the filters leave of the report, and how many findings they hide. */
export function narrowReport(
  report: DispatchReport,
  visible: (refs: readonly DispatchWorkRef[]) => boolean,
): {
  readonly next: NextItem[];
  readonly outOfDate: OutOfDate[];
  readonly unaffected: OutOfDate[];
  readonly overlaps: Overlap[];
  readonly hidden: number;
} {
  const next = report.next.filter((item) => visible(nextRefs(item)));
  const stale = report.outOfDate.filter((finding) => visible([finding.changeRequest]));
  const overlaps = report.overlaps.filter((overlap) => visible([overlap.a, overlap.b]));
  const hidden =
    report.next.length -
    next.length +
    (report.outOfDate.length - stale.length) +
    (report.overlaps.length - overlaps.length);
  return {
    next,
    outOfDate: stale.filter((finding) => !isJudgedUnaffected(finding)),
    unaffected: stale.filter((finding) => isJudgedUnaffected(finding)),
    overlaps,
    hidden,
  };
}

export function DispatcherControl({
  titleId,
  report,
  onSwitch,
}: {
  readonly titleId: string;
  readonly report: DispatchReport | null;
  readonly onSwitch: (acts: boolean) => Promise<void>;
}) {
  const labelId = useId();
  const [switching, setSwitching] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const acts = report?.acts ?? false;

  const change = (value: Switch): void => {
    const next = value === 'on';
    if (report === null || next === acts || switching) return;
    setSwitching(true);
    setFailed(null);
    onSwitch(next).then(
      () => {
        setSwitching(false);
      },
      (error: unknown) => {
        setSwitching(false);
        const message = errorMessage(error, 'the api did not answer');
        setFailed(`The switch did not change: ${message}. Try again.`);
      },
    );
  };

  return (
    <div className="sticky top-0 z-[2] flex flex-col bg-card">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3.5 pt-3 pb-1.5">
        <DispatchIcon className="size-3.75 text-foreground" />
        <h2 id={titleId} className="text-sm font-semibold">
          Dispatcher
        </h2>
        <span className="ml-auto flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
          <span id={labelId}>Acts on its own</span>
          <SegmentedControl<Switch>
            aria-labelledby={labelId}
            size="sm"
            options={SWITCH_OPTIONS.map((option) => ({
              ...option,
              disabled: report === null || switching,
            }))}
            value={acts ? 'on' : 'off'}
            onValueChange={change}
          />
        </span>
      </div>
      {failed === null ? null : (
        <p role="alert" className="px-3.5 pb-1 pl-10 text-xs text-destructive">
          {failed}
        </p>
      )}
    </div>
  );
}

// What every item needs from the section.
interface ItemContext {
  readonly report: DispatchReport;
  readonly lookups: DispatchLookups;
  readonly nowMs: number;
  readonly hotId: string | null;
  readonly hasRow: (id: string) => boolean;
  readonly rowOf: (work: DispatchWorkRef) => string | null;
  readonly onHover: ((id: string | null) => void) | undefined;
  readonly onOpen: ((id: string) => void) | undefined;
  readonly onActed: (() => void) | undefined;
  readonly onRelease: ((changeRequestId: string) => Promise<void>) | undefined;
}

function NotRead({
  error,
  onRetry,
}: {
  readonly error: string | null;
  readonly onRetry: (() => void) | undefined;
}) {
  if (error === null) {
    return (
      <p className="px-3.5 pb-3 pl-10 text-xs text-muted-foreground">
        Reading what the Dispatcher found…
      </p>
    );
  }
  return (
    <div className="flex flex-col items-start gap-1.5 px-3.5 pb-3 pl-10 text-xs">
      <p role="alert" className="text-destructive">
        {`The Dispatcher’s report could not be read: ${error}. It is read again on the next change.`}
      </p>
      {onRetry === undefined ? null : (
        <Button type="button" variant="outline" size="sm" className="h-7 px-2.5" onClick={onRetry}>
          Read it again
        </Button>
      )}
    </div>
  );
}

function NextList({
  items,
  context,
  title = 'Next',
  slot = 'dispatch-next',
  hint = 'in order',
}: {
  readonly items: NextItem[];
  readonly context: ItemContext;
  readonly title?: string;
  readonly slot?: string;
  readonly hint?: string;
}) {
  const id = useId();
  const { report, lookups, nowMs, hotId, rowOf } = context;
  return (
    <section aria-labelledby={id} data-slot={slot}>
      <SubHead id={id} title={title} count={items.length} hint={hint} />
      <ul>
        {items.map((item) => {
          const work = item.kind === 'start_intake' ? item.workItem : item.changeRequest;
          return (
            <Suggestion
              key={`${item.kind}:${work.id}`}
              glyph={item.kind === 'start_intake' ? 'intake' : 'next'}
              what={nextWhat(item)}
              // A work item waiting for intake has no time of its own in the report.
              aside={item.kind === 'start_intake' ? null : ageWords(item.since, nowMs)}
              subject={<RefSubject work={work} />}
              why={nextWhy(item, report, lookups)}
              detail={
                item.kind === 'ready' && item.waitsFor.length > 0 ? (
                  <WaitsForLine item={item} lookups={lookups} onRelease={context.onRelease} />
                ) : null
              }
              offered={offeredOf(context, `next:${work.id}`)}
              rowId={rowOf(work)}
              hot={hotId === work.id}
              onHover={context.onHover}
              onOpen={context.onOpen}
            />
          );
        })}
      </ul>
    </section>
  );
}

function OutOfDateItem({
  finding,
  folded,
  context,
}: {
  readonly finding: OutOfDate;
  readonly folded: boolean;
  readonly context: ItemContext;
}) {
  const { report, lookups, nowMs, hotId, rowOf } = context;
  const since = outOfDateSince(finding);
  const cr = finding.changeRequest;
  return (
    <Suggestion
      glyph="out_of_date"
      what={`${cr.displayNumber} is out of date`}
      aside={since === null ? null : ageWords(since, nowMs)}
      subject={<ChangeRequestSubject displayNumber={cr.displayNumber} title={cr.title} />}
      why={outOfDateWhy(finding, lookups)}
      judgement={outOfDateJudgement(finding, report.judged, lookups)}
      offered={offeredOf(context, finding.key)}
      rowId={rowOf(cr)}
      hot={hotId === cr.id}
      folded={folded}
      onHover={context.onHover}
      onOpen={context.onOpen}
    />
  );
}

function OutOfDateList({
  listed,
  unaffected,
  context,
}: {
  readonly listed: OutOfDate[];
  readonly unaffected: OutOfDate[];
  readonly context: ItemContext;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} data-slot="dispatch-out-of-date">
      <SubHead id={id} title="Out of date" count={listed.length} hint="longest first" />
      {listed.length === 0 ? (
        <Empty>Nothing is out of date.</Empty>
      ) : (
        <ul>
          {listed.map((finding) => (
            <OutOfDateItem key={finding.key} finding={finding} folded={false} context={context} />
          ))}
        </ul>
      )}
      {unaffected.length === 0 ? null : (
        <Disclosure
          data-slot="dispatch-unaffected"
          className="group/fold border-t border-border/70"
          summaryClassName="flex min-h-8 list-none items-center gap-1.5 px-3.5 pl-10 text-xs text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden"
          summary={
            <>
              <ChevronRightIcon className="size-3 transition-transform group-open/fold:rotate-90 motion-reduce:transition-none" />
              Judged unaffected
              <span className="tabular-nums">{unaffected.length}</span>
            </>
          }
        >
          <ul>
            {unaffected.map((finding) => (
              <OutOfDateItem key={finding.key} finding={finding} folded context={context} />
            ))}
          </ul>
        </Disclosure>
      )}
    </section>
  );
}

function OverlapList({
  overlaps,
  context,
}: {
  readonly overlaps: Overlap[];
  readonly context: ItemContext;
}) {
  const id = useId();
  const { lookups, hotId, rowOf } = context;
  return (
    <section aria-labelledby={id} data-slot="dispatch-overlaps">
      <SubHead id={id} title="Overlaps" count={overlaps.length} hint="strongest first" />
      <ul>
        {overlaps.map((overlap) => (
          <Suggestion
            key={overlap.key}
            glyph="overlap"
            what={overlapTitle(overlap)}
            aside={STRENGTH_WORDS.get(overlap.strength) ?? null}
            subject={<span className="min-w-0 truncate">{overlapWhere(overlap, lookups)}</span>}
            why={overlapWhy(overlap, lookups)}
            offered={offeredOf(context, overlap.key)}
            // The later one: the one the order would make wait.
            rowId={rowOf(overlap.b) ?? rowOf(overlap.a)}
            hot={hotId === overlap.a.id || hotId === overlap.b.id}
            onHover={context.onHover}
            onOpen={context.onOpen}
          />
        ))}
      </ul>
    </section>
  );
}

// One live permission: which runs beside which, who allowed it when, and Revoke.
function PermissionItem({
  permission,
  numberOf,
  nowMs,
  onRevoke,
}: {
  readonly permission: DispatchPermission;
  readonly numberOf: (changeRequestId: string) => string;
  readonly nowMs: number;
  readonly onRevoke: ((permissionId: string) => Promise<void>) | undefined;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const words = permissionWords(permission, numberOf, nowMs);
  const revoke = (): void => {
    if (onRevoke === undefined) return;
    setBusy(true);
    setFailed(null);
    onRevoke(permission.id).then(
      () => {
        setBusy(false);
      },
      (error: unknown) => {
        setBusy(false);
        const message = errorMessage(error, 'the api did not answer');
        setFailed(`Revoke did not go through: ${message}. Try again.`);
      },
    );
  };
  return (
    <li
      data-slot="dispatch-permission"
      className="grid grid-cols-[1rem_minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-0.5 px-3.5 py-2 [&+&]:border-t [&+&]:border-border/70"
    >
      <OverlapIcon className="mt-1 size-3.25 justify-self-center text-foreground" />
      <span className="min-w-0 text-[13px] leading-5">
        <span className="font-medium">{words.what}</span>
        <span className="block text-xs text-muted-foreground">{words.by}</span>
      </span>
      {onRevoke === undefined ? null : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2.5"
          aria-label={`Revoke: ${words.what}`}
          disabled={busy}
          onClick={revoke}
        >
          Revoke
        </Button>
      )}
      {failed === null ? null : (
        <p role="alert" className="col-start-2 col-end-4 text-xs text-destructive">
          {failed}
        </p>
      )}
    </li>
  );
}

// "Running together": what a person let run beside started work it overlaps (5.4).
function PermissionList({
  permissions,
  report,
  lookups,
  nowMs,
  onRevoke,
}: {
  readonly permissions: readonly DispatchPermission[];
  readonly report: DispatchReport;
  readonly lookups: DispatchLookups;
  readonly nowMs: number;
  readonly onRevoke: ((permissionId: string) => Promise<void>) | undefined;
}) {
  const id = useId();
  const numberOf = (changeRequestId: string): string =>
    changeRequestNumberIn(report, lookups, changeRequestId);
  return (
    <section aria-labelledby={id} data-slot="dispatch-permissions">
      <SubHead id={id} title="Running together" count={permissions.length} hint="allowed" />
      <ul>
        {permissions.map((permission) => (
          <PermissionItem
            key={permission.id}
            permission={permission}
            numberOf={numberOf}
            nowMs={nowMs}
            onRevoke={onRevoke}
          />
        ))}
      </ul>
    </section>
  );
}

function ReportBody({
  context,
  visible,
  permissions,
  onRevoke,
  onShowAll,
}: {
  readonly context: ItemContext;
  readonly visible: (refs: readonly DispatchWorkRef[]) => boolean;
  readonly permissions: readonly DispatchPermission[];
  readonly onRevoke: ((permissionId: string) => Promise<void>) | undefined;
  readonly onShowAll: (() => void) | undefined;
}) {
  const logId = useId();
  const { report } = context;
  const shown = narrowReport(report, visible);
  return (
    <>
      <p
        aria-live="polite"
        className="px-3.5 pb-1 pl-10 text-xs leading-[1.1rem] text-muted-foreground"
      >
        {`${judgedTodayWords(report)}. `}
        {report.acts
          ? 'It starts a draft whose turn has come, and nothing else.'
          : 'Off: it reports; drafts whose turn has come wait in Your turn.'}
      </p>
      {/* Waiting at their stop point (_plans/mvp-rework/10-cr-orchestration.md): their own tier. */}
      {shown.next.some((item) => item.kind === 'ready_to_build') ? (
        <NextList
          title="Ready to build"
          slot="dispatch-ready-to-build"
          hint="longest waiting first"
          items={shown.next.filter((item) => item.kind === 'ready_to_build')}
          context={context}
        />
      ) : null}
      {shown.next.some((item) => item.kind !== 'ready_to_build') ? (
        <NextList
          items={shown.next.filter((item) => item.kind !== 'ready_to_build')}
          context={context}
        />
      ) : null}
      {shown.outOfDate.length === 0 && shown.unaffected.length === 0 ? null : (
        <OutOfDateList listed={shown.outOfDate} unaffected={shown.unaffected} context={context} />
      )}
      {shown.overlaps.length === 0 ? null : (
        <OverlapList overlaps={shown.overlaps} context={context} />
      )}
      {permissions.length === 0 ? null : (
        <PermissionList
          permissions={permissions}
          report={report}
          lookups={context.lookups}
          nowMs={context.nowMs}
          onRevoke={onRevoke}
        />
      )}
      {shown.hidden === 0 ? null : (
        <p className="px-3.5 pt-1 pb-3 pl-10 text-xs text-muted-foreground">
          {`${countOf(shown.hidden, 'more finding')} outside these filters. `}
          {onShowAll === undefined ? null : (
            <Button type="button" variant="link" className="h-auto p-0 text-xs" onClick={onShowAll}>
              Show all
            </Button>
          )}
        </p>
      )}
      {report.acted.length === 0 ? null : (
        <section aria-labelledby={logId} data-slot="dispatch-log">
          <SubHead
            id={logId}
            title="Done by the Dispatcher"
            count={report.acted.length}
            hint="last 24 h"
          />
          <ActedLog acted={report.acted} hasRow={context.hasRow} onHover={context.onHover} />
        </section>
      )}
    </>
  );
}

export function DispatcherSection({
  report,
  error,
  lookups,
  nowMs,
  visible = everything,
  hasRow = noRow,
  hotId = null,
  onHover,
  onOpen,
  onActed,
  permissions = null,
  onRevoke,
  onRelease,
  onSwitch,
  onShowAll,
  onRetry,
  showControl = true,
}: DispatcherSectionProps) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={showControl ? titleId : undefined}
      aria-label={showControl ? undefined : 'Dispatcher findings'}
      data-slot="dispatcher-section"
      className="border-t first:border-t-0 min-[700px]:max-[1180px]:col-span-full"
    >
      {showControl ? (
        <DispatcherControl titleId={titleId} report={report} onSwitch={onSwitch} />
      ) : null}
      {report === null ? (
        <NotRead error={error} onRetry={onRetry} />
      ) : (
        <ReportBody
          context={{
            report,
            lookups,
            nowMs,
            hotId,
            hasRow,
            rowOf: (work) => (hasRow(work.id) ? work.id : null),
            onHover,
            onOpen,
            onActed,
            onRelease,
          }}
          visible={visible}
          permissions={permissions ?? []}
          onRevoke={onRevoke}
          onShowAll={onShowAll}
        />
      )}
    </section>
  );
}

// A finding's offers as the report carries them (_plans/next-actions.md 6.3, 8.1): its only
// buttons; null when it carries none.
function offeredOf(context: ItemContext, key: string): ReactNode {
  const offers = new Map(Object.entries(context.report.offers ?? {})).get(key);
  if (offers === undefined || offers.length === 0) return null;
  return (
    <ItemOffers
      offers={offers}
      {...(context.onActed === undefined ? {} : { onDone: context.onActed })}
    />
  );
}
