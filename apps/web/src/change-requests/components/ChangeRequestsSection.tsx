'use client';

// A work item's change requests (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunks 4d and 4f "Starting"), composed by the web from what the work items
// feature keeps — the links, in the work item's order, and an Epic's plan —,
// the CR workflow's summaries it hands on, and change request intake's
// intakes. In order:
//
// - each intake as a row: "Intake 1", its state in words, amber while it
//   waits for the person; the row opens it. What is left of a verdict half
//   done (Close intake, Go on as an Epic) is offered on its row
// - on an Epic, its plan: each wave on one line, the CRs in it
// - each CR as a row (stage 4, 7a "Screens"), on up to three lines: its
//   state's mark, its number, its repository, its title, and its state or
//   Waiting for you, with the Dispatcher's marks; what it comes after, in any
//   work item, each with its note's first words (`ComesAfterChips`: a click
//   edits the link while it is a draft, Add adds one); and a draft's
//   readiness: Ready with Start, what it waits on and where that is, or Ended
//   with Start anyway and Cancel. Whether its turn has come is the api's
//   (stage 3, 6b; stage 4, 7a), read from each link and never derived here. A
//   ready one the Dispatcher's report holds (its held mark; _plans/
//   functional-areas/functional-area-hierarchy.md, Phase 5) says what started
//   work it waits for, with Allow together, and Start only where a person may
//   start it; a Start the api refused for the same reason says so instead,
//   with Allow together (held) or Start anyway (warned). A link made by hand
//   says so, and ⋯ unlinks it
// - every "Done when" line no CR covers, marked
// - Start intake, or Continue intake while one is open
// - "Link a change request"
//
// The caller words the intakes and decides what may start: this draws them.

import type {
  ChangeRequestSummary,
  EndedPredecessor,
  PredecessorRef,
  WorkItemChangeRequest,
  WorkItemChangeRequestsView,
} from '@rogo/api-schemas';
import { listOf } from '@rogo/api-schemas/primitives';
import Link from 'next/link';
import { type ReactNode, useRef, useState } from 'react';
import { HighLevelDesignDialog } from '@/change-requests/components/high-level-design/HighLevelDesignDialog';
import {
  fromEpicPlan,
  type HighLevelDesignModel,
} from '@/change-requests/components/high-level-design/view-model';
import {
  type FindingMarkProps,
  FindingMarks,
  type HeldFacts,
} from '@/dispatch/components/FindingMark';
import { namedRefusal, type StartRefusal } from '@/dispatch/components/startRefusal';
import { WaitsNote } from '@/dispatch/components/WaitsNote';
import { Button } from '@/shared/components/ui/button';
import { ChevronRightIcon, MoreIcon, PlusIcon } from '@/shared/components/ui/icons';
import { Menu } from '@/shared/components/ui/menu';
import { Popover } from '@/shared/components/ui/popover';
import { CR_STATE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { changeRequestHref, crNumber, spansRepositories } from './ChangeRequestRef';
import { ComesAfterChips, type ComesAfterItem } from './ComesAfter';
import { CrStateIcon } from './CrStateIcon';

const HEADING = 'text-xs font-medium uppercase tracking-wide text-muted-foreground';
const ROW = 'flex min-h-8.5 items-center gap-2 px-3 py-1.5 text-[13px]';
const ROW_LINK =
  'flex min-w-0 flex-1 items-center gap-2 rounded-sm outline-none hover:underline hover:decoration-foreground/35 focus-visible:ring-2 focus-visible:ring-ring/50';
const ROW_BUTTON = 'h-6.5 shrink-0 px-2 text-xs';
// A CR row's second and third lines start under its title, past the state's mark.
const UNDER = 'pl-5.5';
const ADD_ROW =
  'h-auto min-h-8.5 w-full justify-start gap-2 rounded-none px-3 py-1.5 text-left text-[13px] font-normal text-muted-foreground hover:text-foreground';

// A change request or a work item a draft waits on or was ended by, named: by the work item's
// own summary when it is one of them (so it can name its repository), else by its number. The
// readiness itself is the api's, read from each link and never worked out here (stage 4, 7a:
// `rule.readiness-decided-once`); a predecessor may be in any work item.
function predecessorName(
  ref: PredecessorRef | EndedPredecessor,
  byId: ReadonlyMap<string, ChangeRequestSummary>,
  multi: boolean,
): string {
  if (ref.kind === 'work_item') return ref.displayNumber;
  const summary = byId.get(ref.id);
  return summary === undefined ? ref.displayNumber : crNumber(summary, multi);
}

// "CR-54 failed and B-7 was cancelled."
function endedWords(
  by: readonly EndedPredecessor[],
  byId: ReadonlyMap<string, ChangeRequestSummary>,
  multi: boolean,
): string {
  const each = by.map(
    (ref) =>
      `${predecessorName(ref, byId, multi)} ${ref.status === 'failed' ? 'failed' : 'was cancelled'}`,
  );
  return `${listOf(each)}.`;
}

// Where a change request it waits on is: "waiting for you", "implementation", "draft". The
// work item's own summaries and those its order named say whether someone has to act.
function whereWords(
  ref: Extract<PredecessorRef, { kind: 'change_request' }>,
  known: ReadonlyMap<string, ChangeRequestSummary>,
): string {
  if (known.get(ref.id)?.waitingForYou === true) return 'waiting for you';
  return CR_STATE[ref.status].label.toLowerCase();
}

/**
 * What a draft waits on, as the api said it: "Waits on CR-9" and where it is (", implementation");
 * a work item with no change request yet says so (": B-11 has no change request yet.").
 */
export function waitsWords(
  on: readonly PredecessorRef[],
  byId: ReadonlyMap<string, ChangeRequestSummary>,
  multi: boolean,
  known: ReadonlyMap<string, ChangeRequestSummary> = byId,
): { readonly head: string; readonly detail: string } {
  const name = (ref: PredecessorRef): string => predecessorName(ref, byId, multi);
  const head = `Waits on ${listOf(on.map((ref) => name(ref)))}`;
  const [only] = on;
  if (on.length === 1 && only !== undefined) {
    return {
      head,
      detail:
        only.kind === 'work_item'
          ? `: ${only.displayNumber} has no change request yet.`
          : `, ${whereWords(only, known)}`,
    };
  }
  const each = on.map((ref) =>
    ref.kind === 'work_item'
      ? `${name(ref)} has no change request yet`
      : `${name(ref)}, ${whereWords(ref, known)}`,
  );
  return { head, detail: `: ${each.join('; ')}` };
}

// An intake as a row, worded by the caller.
export interface IntakeRowView {
  readonly id: string;
  readonly number: number;
  // Its page: `/work-items/RQ-22/intake/1`.
  readonly href: string;
  // Its state in words: "Reading the code", "Approved Sep 27, created CR-51".
  readonly words: string;
  // It waits for the person: amber, and "Waiting for you".
  readonly waiting: boolean;
  // Approved, closed, cancelled or failed: it only reads.
  readonly settled: boolean;
  // What is left of a verdict half done, when something is.
  readonly action?: IntakeRowAction | null | undefined;
}

export interface IntakeRowAction {
  readonly label: string;
  // Why it is offered: "RQ-22 is canceled".
  readonly note: string;
  readonly onAction: () => void;
}

// Start intake (or Start another intake on an Epic), or Continue intake while
// one is open.
export type IntakeEntry =
  | {
      readonly kind: 'start';
      readonly label: string;
      readonly note?: string | undefined;
      readonly onStart: () => void;
    }
  | { readonly kind: 'continue'; readonly href: string };

function IntakeRow({ intake, busy }: { readonly intake: IntakeRowView; readonly busy: boolean }) {
  const { action } = intake;
  let where = 'In progress';
  if (intake.settled) where = 'Read only';
  return (
    <li className={cn(ROW, intake.waiting && 'bg-warning/10')}>
      <Link href={intake.href} className={ROW_LINK}>
        <span className="shrink-0 text-xs font-medium text-muted-foreground">{`Intake ${String(intake.number)}`}</span>{' '}
        <span className={cn('min-w-0 truncate', intake.waiting && 'font-medium text-warning')}>
          {intake.words}
        </span>
      </Link>
      {action === undefined || action === null ? null : (
        <>
          <span className="shrink-0 text-xs text-muted-foreground">{action.note}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={ROW_BUTTON}
            disabled={busy}
            onClick={action.onAction}
          >
            {action.label}
          </Button>
        </>
      )}
      {intake.waiting ? (
        <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-warning">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />
          Waiting for you
        </span>
      ) : (
        <span className="shrink-0 text-xs text-muted-foreground">{where}</span>
      )}
    </li>
  );
}

/** A piece of started work a draft waits for, by number: what Allow together names. */
export interface WaitsForPick {
  readonly changeRequestId: string;
  readonly displayNumber: string;
}

/** A draft's Start the api refused because it overlaps started work. */
export interface RefusedStartRow {
  readonly changeRequestId: string;
  readonly refusal: StartRefusal;
}

// What starts a draft, decides for one whose earlier CR ended, or orders one; and, for one that
// overlaps started work, Start anyway and Allow together.
interface DraftActions {
  readonly onStart?: ((changeRequestId: string) => void) | undefined;
  readonly onStartAnyway?: ((changeRequestId: string) => void) | undefined;
  readonly onAllow?:
    | ((changeRequestId: string, waitsFor: readonly WaitsForPick[]) => void)
    | undefined;
  readonly onCancel?: ((changeRequestId: string) => void) | undefined;
  readonly onOrder?: ((changeRequestId: string, afterId: string | null) => void) | undefined;
  readonly refused: RefusedStartRow | null;
  readonly areaName: ((repositoryId: string, functionalAreaId: string) => string) | undefined;
  readonly busy: boolean;
}

// Its state on its first line: Waiting for you, or the state's name ("Draft", "Implementation").
function StateWord({ summary }: { readonly summary: ChangeRequestSummary }) {
  if (summary.waitingForYou) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-foreground">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
        Waiting for you
      </span>
    );
  }
  return (
    <span className="shrink-0 text-xs text-muted-foreground">{CR_STATE[summary.status].label}</span>
  );
}

const HOLD_LINE = cn('flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1', UNDER);

// A Start the api refused because the draft overlaps started work: warned, Start anyway; held,
// Allow together.
function RefusedLine({
  summary,
  number,
  refusal,
  actions,
}: {
  readonly summary: ChangeRequestSummary;
  readonly number: string;
  readonly refusal: StartRefusal;
  readonly actions: DraftActions;
}) {
  const { onStartAnyway, onAllow, busy, areaName } = actions;
  const shown =
    areaName === undefined
      ? refusal
      : namedRefusal(refusal, (id) => areaName(summary.repositoryId, id));
  const anyway =
    shown.held || onStartAnyway === undefined
      ? undefined
      : () => {
          onStartAnyway(summary.id);
        };
  const allow =
    !shown.held || shown.waitsFor.length === 0 || onAllow === undefined
      ? undefined
      : () => {
          onAllow(summary.id, shown.waitsFor);
        };
  return (
    <div data-slot="readiness" data-readiness="ready" data-refused="true" className={HOLD_LINE}>
      <WaitsNote
        tone={shown.held ? 'refused' : 'warned'}
        reason={shown.reason}
        waitsFor={shown.waitsFor}
        subject={number}
        role="status"
        busy={busy}
        onAnyway={anyway}
        onAllow={allow}
      />
    </div>
  );
}

// A ready draft the Dispatcher's report holds (its held mark): what it waits for, Allow together,
// and Start only where a person may start it — switched on, the api refuses a held one's Start.
function HeldLine({
  summary,
  number,
  held,
  actions,
}: {
  readonly summary: ChangeRequestSummary;
  readonly number: string;
  readonly held: HeldFacts;
  readonly actions: DraftActions;
}) {
  const { onStart, onAllow, busy } = actions;
  const allow =
    held.allow.length === 0 || onAllow === undefined
      ? undefined
      : () => {
          onAllow(summary.id, held.waitsFor);
        };
  return (
    <div data-slot="readiness" data-readiness="ready" data-held="true" className={HOLD_LINE}>
      <WaitsNote
        tone="held"
        reason={held.reason}
        waitsFor={held.waitsFor}
        subject={number}
        busy={busy}
        onAllow={allow}
      />
      {onStart === undefined || !held.startable ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={ROW_BUTTON}
          aria-label={`Start ${number}`}
          disabled={busy}
          onClick={() => {
            onStart(summary.id);
          }}
        >
          Start
        </Button>
      )}
    </div>
  );
}

// A draft's readiness, the api's: Ready with Start; Ended with Start anyway and Cancel; or what
// it waits on and where that is. A ready one held by started work says so instead (`HeldLine`,
// `RefusedLine`).
function ReadinessLine({
  entry,
  byId,
  known,
  multi,
  actions,
  marks,
}: {
  readonly entry: WorkItemChangeRequest;
  readonly byId: ReadonlyMap<string, ChangeRequestSummary>;
  readonly known: ReadonlyMap<string, ChangeRequestSummary>;
  readonly multi: boolean;
  readonly actions: DraftActions;
  readonly marks: readonly FindingMarkProps[];
}) {
  const { summary, readiness } = entry;
  const number = crNumber(summary, multi);
  const { onStart, onCancel, busy } = actions;
  const line = cn(
    'flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground',
    UNDER,
  );
  if (readiness.kind === 'ended') {
    return (
      <div data-slot="readiness" data-readiness="ended" className={line}>
        <span className="font-medium text-destructive">Ended:</span>
        <span>
          {endedWords(readiness.by, byId, multi)}
          {onStart === undefined ? '' : ' Start anyway, or cancel it.'}
        </span>
        {onStart === undefined ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={ROW_BUTTON}
            aria-label={`Start ${number} anyway`}
            disabled={busy}
            onClick={() => {
              onStart(summary.id);
            }}
          >
            Start anyway
          </Button>
        )}
        {onCancel === undefined ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={ROW_BUTTON}
            aria-label={`Cancel ${number}`}
            disabled={busy}
            onClick={() => {
              onCancel(summary.id);
            }}
          >
            Cancel
          </Button>
        )}
      </div>
    );
  }
  if (readiness.kind === 'waits') {
    const { head, detail } = waitsWords(readiness.on, byId, multi, known);
    return (
      <div data-slot="readiness" data-readiness="waits" className={line}>
        <span>
          <span className="font-medium text-foreground">{head}</span>
          {detail}
        </span>
      </div>
    );
  }
  // Held by started work it overlaps (Phase 5): a refused Start, the fresher word, over the
  // report's held mark.
  if (actions.refused?.changeRequestId === summary.id) {
    return (
      <RefusedLine
        summary={summary}
        number={number}
        refusal={actions.refused.refusal}
        actions={actions}
      />
    );
  }
  const held = marks.find((mark) => mark.kind === 'held')?.held;
  if (held !== undefined) {
    return <HeldLine summary={summary} number={number} held={held} actions={actions} />;
  }
  return (
    <div data-slot="readiness" data-readiness="ready" className={line}>
      <span className="font-medium text-success">Ready</span>
      <span>its turn has come.</span>
      {onStart === undefined ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={ROW_BUTTON}
          aria-label={`Start ${number}`}
          disabled={busy}
          onClick={() => {
            onStart(summary.id);
          }}
        >
          Start
        </Button>
      )}
    </div>
  );
}

function UnlinkMenu({
  label,
  onUnlink,
}: {
  readonly label: string;
  readonly onUnlink: () => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={triggerRef}
        type="button"
        variant="ghost"
        size="icon"
        aria-label={`Actions for ${label}`}
        aria-haspopup="menu"
        aria-expanded={open}
        className="size-6.5 shrink-0 text-muted-foreground hover:text-foreground"
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        <MoreIcon className="size-3.75" />
      </Button>
      <Popover open={open} onOpenChange={setOpen} anchorRef={triggerRef} align="end" width={240}>
        <Menu
          aria-label={`Actions for ${label}`}
          items={[
            {
              id: 'unlink',
              label: 'Unlink',
              description: 'It stays a change request; only the link to this work item goes.',
              danger: true,
            },
          ]}
          onSelect={() => {
            setOpen(false);
            onUnlink();
          }}
        />
      </Popover>
    </>
  );
}

function Row({
  entry,
  byId,
  multi,
  onUnlink,
  actions,
  comesAfter,
  marks,
}: {
  readonly entry: WorkItemChangeRequest;
  readonly byId: ReadonlyMap<string, ChangeRequestSummary>;
  readonly multi: boolean;
  readonly onUnlink: ((changeRequestId: string) => void) | undefined;
  readonly actions: DraftActions;
  /** What it comes after; null while the order is unread. */
  readonly comesAfter: readonly ComesAfterItem[] | null;
  readonly marks: readonly FindingMarkProps[];
}) {
  const { summary } = entry;
  const number = crNumber(summary, multi);
  const draft = summary.status === 'draft';
  const byHand = entry.source.feature === 'manual';
  const covers = entry.covers.map((line) => line.id).join(', ');
  const { onOrder } = actions;
  const orders = draft && onOrder !== undefined;
  // What it waits on may be outside the work item: its order names those.
  const known = new Map(byId);
  for (const item of comesAfter ?? []) {
    if (item.changeRequest !== null) known.set(item.id, item.changeRequest);
  }
  return (
    <li
      data-slot="change-request-row"
      className="flex flex-col gap-1 px-3 py-2 text-[13px]"
      title={covers === '' ? summary.title : `Covers ${covers}`}
    >
      <div className="flex min-h-6.5 min-w-0 items-center gap-2">
        <CrStateIcon status={summary.status} labelled />
        <Link href={changeRequestHref(summary.id)} className={ROW_LINK}>
          <span className="shrink-0 font-mono text-xs text-muted-foreground">
            {summary.displayNumber}
          </span>{' '}
          <span className="shrink-0 rounded-sm border px-1 text-[11px] leading-4 text-muted-foreground">
            {summary.repositoryName}
          </span>{' '}
          <span className="min-w-0 truncate">{summary.title}</span>
        </Link>
        <StateWord summary={summary} />
        <FindingMarks marks={marks} />
        {byHand ? (
          <span className="shrink-0 text-xs text-muted-foreground">linked by hand</span>
        ) : null}
        {byHand && onUnlink !== undefined ? (
          <UnlinkMenu
            label={number}
            onUnlink={() => {
              onUnlink(summary.id);
            }}
          />
        ) : null}
      </div>
      {comesAfter !== null && (comesAfter.length > 0 || orders) ? (
        <ComesAfterChips
          className={UNDER}
          label="Comes after"
          items={comesAfter}
          subject={summary.displayNumber}
          editable={orders}
          busy={actions.busy}
          onEdit={(afterId) => {
            onOrder?.(summary.id, afterId);
          }}
          onAdd={() => {
            onOrder?.(summary.id, null);
          }}
        />
      ) : null}
      {draft ? (
        <ReadinessLine
          entry={entry}
          byId={byId}
          known={known}
          multi={multi}
          actions={actions}
          marks={marks}
        />
      ) : null}
    </li>
  );
}

// The stored plan's high-level design (_plans/high-level-design/plan.md, 8.2): its waves hold
// change request ids, named by the section's own rows; null without one.
function planHighLevelDesign(
  plan: NonNullable<WorkItemChangeRequestsView['plan']>,
  byId: ReadonlyMap<string, ChangeRequestSummary>,
  multi: boolean,
  areaName?: (repositoryId: string, functionalAreaId: string) => string,
): HighLevelDesignModel | null {
  return fromEpicPlan(
    plan.plan['highLevel'],
    plan.plan,
    (id) => {
      const summary = byId.get(id);
      return summary === undefined
        ? null
        : { label: crNumber(summary, multi), title: summary.title };
    },
    areaName === undefined
      ? {}
      : {
          areaLabel: (id, repositoryId) =>
            repositoryId === undefined ? id : areaName(repositoryId, id),
        },
  );
}

// An Epic's plan, one line per wave, and its high-level design one click away.
function PlanWaves({
  view,
  byId,
  multi,
  action,
  areaName,
}: {
  readonly view: WorkItemChangeRequestsView;
  readonly byId: ReadonlyMap<string, ChangeRequestSummary>;
  readonly multi: boolean;
  readonly action: ReactNode;
  readonly areaName?: ((repositoryId: string, functionalAreaId: string) => string) | undefined;
}) {
  if (view.plan === null || view.plan.plan.waves.length === 0) return null;
  const highLevel = planHighLevelDesign(view.plan, byId, multi, areaName);
  const hasAction = action !== undefined && action !== null;
  return (
    <li className="flex flex-col gap-1 px-3 py-2 text-[13px]">
      <div className="flex items-baseline gap-2">
        <span className="font-medium">Plan</span>
        <span className="text-xs text-muted-foreground">{`version ${String(view.plan.version)}`}</span>
        {highLevel === null && !hasAction ? null : (
          <span className="ml-auto flex items-center gap-2">
            <HighLevelDesignDialog
              model={highLevel}
              title={`The plan’s high-level design, version ${String(view.plan.version)}`}
              className={ROW_BUTTON}
            />
            {hasAction ? action : null}
          </span>
        )}
      </div>
      <ol className="flex flex-col gap-0.5">
        {view.plan.plan.waves.map((wave, index) => {
          const names = wave.changeRequests.flatMap((id) => {
            const summary = byId.get(id);
            return summary === undefined ? [] : [crNumber(summary, multi)];
          });
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: a wave is its place in the plan
            <li key={index} className="flex min-w-0 gap-2">
              <span className="w-14 shrink-0 text-muted-foreground">{`Wave ${String(index + 1)}`}</span>
              <span className="shrink-0">{names.length === 0 ? '—' : names.join(', ')}</span>
              <span className="min-w-0 truncate text-muted-foreground">{wave.why}</span>
            </li>
          );
        })}
      </ol>
    </li>
  );
}

function EntryRow({ entry }: { readonly entry: IntakeEntry }) {
  if (entry.kind === 'continue') {
    return (
      <li>
        <Link
          href={entry.href}
          className={cn(
            ROW,
            'text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50',
          )}
        >
          <ChevronRightIcon className="size-3.25" />
          Continue intake
        </Link>
      </li>
    );
  }
  return (
    <li>
      <Button type="button" variant="ghost" className={ADD_ROW} onClick={entry.onStart}>
        <PlusIcon className="size-3.25" />
        {entry.label}
        {entry.note === undefined ? null : (
          <span className="ml-auto truncate text-xs">{entry.note}</span>
        )}
      </Button>
    </li>
  );
}

export interface ChangeRequestsSectionProps {
  /** Null when they could not be read. */
  readonly view: WorkItemChangeRequestsView | null;
  /** Change request intake's intakes, first to last, above the CRs (chunk 4f). */
  readonly intakes?: readonly IntakeRowView[] | undefined;
  /** Start intake, or Continue intake; absent where neither is offered. */
  readonly intakeEntry?: IntakeEntry | null | undefined;
  /** Its intakes could not be read. */
  readonly intakesUnread?: boolean | undefined;
  /** What shows while it has no CR and no intake; a line saying so by default. */
  readonly empty?: ReactNode;
  /** "Link a change request"; absent where it cannot be offered. */
  readonly onLink?: (() => void) | undefined;
  /** Unlink a link made by hand; absent where it cannot be offered. */
  readonly onUnlink?: ((changeRequestId: string) => void) | undefined;
  /** Start a draft: Start, or Start anyway; absent where it cannot be offered. */
  readonly onStart?: ((changeRequestId: string) => void) | undefined;
  /** Start anyway, past the api's warning that it overlaps started work (Phase 5). */
  readonly onStartAnyway?: ((changeRequestId: string) => void) | undefined;
  /** Allow together: let a draft run beside the started work it waits for (Phase 5, 5.4). */
  readonly onAllow?:
    | ((changeRequestId: string, waitsFor: readonly WaitsForPick[]) => void)
    | undefined;
  /** A Start the api refused for overlapping started work; null or absent: none. */
  readonly refused?: RefusedStartRow | null | undefined;
  /** A functional area's name in its repository's code map, for a refusal; its id when absent. */
  readonly areaName?: ((repositoryId: string, functionalAreaId: string) => string) | undefined;
  /** Cancel a draft whose earlier CR ended; absent where it cannot be offered. */
  readonly onCancel?: ((changeRequestId: string) => void) | undefined;
  /** An action is in flight: the others wait. */
  readonly busy?: boolean | undefined;
  /** At the end of an Epic's plan line: Rework plan (stage 4, 9b); shown only with the plan. */
  readonly planAction?: ReactNode | undefined;
  /** What each change request comes after, by its id (stage 4, 7a); null or absent while unread. */
  readonly comesAfter?: ReadonlyMap<string, readonly ComesAfterItem[]> | null | undefined;
  /**
   * Add what a draft comes after (`afterId` null), or edit one of its links; absent where it
   * cannot be offered.
   */
  readonly onOrder?: ((changeRequestId: string, afterId: string | null) => void) | undefined;
  /** The Dispatcher's marks on each change request, by its id (stage 4, 7c). */
  readonly marks?: ReadonlyMap<string, readonly FindingMarkProps[]> | undefined;
  readonly className?: string | undefined;
}

export function ChangeRequestsSection({
  view,
  intakes = [],
  intakeEntry = null,
  intakesUnread = false,
  empty,
  onLink,
  onUnlink,
  onStart,
  onStartAnyway,
  onAllow,
  refused = null,
  areaName,
  onCancel,
  busy = false,
  planAction,
  comesAfter = null,
  onOrder,
  marks,
  className,
}: ChangeRequestsSectionProps) {
  const entries = view?.changeRequests ?? [];
  const byId = new Map(entries.map((entry) => [entry.summary.id, entry.summary]));
  const multi = spansRepositories(entries.map((entry) => entry.summary));
  const nothing = entries.length === 0 && intakes.length === 0;
  const actions: DraftActions = {
    onStart,
    onStartAnyway,
    onAllow,
    onCancel,
    onOrder,
    refused,
    areaName,
    busy,
  };
  // Its intakes are change request intake's: they show even when its change
  // requests could not be read, and Link a change request does not.
  const link = view === null ? undefined : onLink;
  const listed =
    view === null
      ? intakes.length > 0 || intakeEntry !== null
      : !nothing || link !== undefined || intakeEntry !== null;

  return (
    <section aria-label="Change requests" className={cn('flex flex-col gap-1.5', className)}>
      <div className="flex items-baseline gap-2">
        <h3 className={HEADING}>Change requests</h3>
        {entries.length > 0 ? (
          <span className="text-[11px] text-muted-foreground">{entries.length}</span>
        ) : null}
      </div>
      {view === null ? (
        <p role="status" className="text-xs text-destructive">
          Its change requests could not be read. Reload to try again.
        </p>
      ) : null}
      {intakesUnread ? (
        <p className="text-xs text-destructive">
          Its intakes could not be read. Reload to try again.
        </p>
      ) : null}
      {view !== null && nothing
        ? (empty ?? <p className="text-xs text-muted-foreground">No change requests yet.</p>)
        : null}
      {listed ? (
        <ul className="flex flex-col divide-y overflow-hidden rounded-md border">
          {intakes.map((intake) => (
            <IntakeRow key={intake.id} intake={intake} busy={busy} />
          ))}
          {view === null ? null : (
            <PlanWaves
              view={view}
              byId={byId}
              multi={multi}
              action={planAction}
              areaName={areaName}
            />
          )}
          {entries.map((entry) => (
            <Row
              key={entry.changeRequestId}
              entry={entry}
              byId={byId}
              multi={multi}
              onUnlink={onUnlink}
              actions={actions}
              comesAfter={
                comesAfter === null ? null : (comesAfter.get(entry.changeRequestId) ?? [])
              }
              marks={marks?.get(entry.changeRequestId) ?? []}
            />
          ))}
          {(view?.uncovered ?? []).map((line) => (
            <li key={line.id} className={cn(ROW, 'text-xs text-muted-foreground')}>
              <span className="shrink-0 font-mono text-warning">{line.id}</span>
              <span className="min-w-0 flex-1">{line.text}</span>
              <span className="shrink-0 text-warning">not covered by a change request</span>
            </li>
          ))}
          {intakeEntry === null ? null : <EntryRow entry={intakeEntry} />}
          {link === undefined ? null : (
            <li>
              <Button type="button" variant="ghost" className={ADD_ROW} onClick={link}>
                <PlusIcon className="size-3.25" />
                Link a change request
              </Button>
            </li>
          )}
        </ul>
      ) : null}
    </section>
  );
}
