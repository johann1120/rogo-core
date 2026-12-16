'use client';

// The Work Items list (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 3, "Sections", "Columns", "Rows"), drawn by `GroupedList`: the
// sections `listSections` made, each with its count, its fold and "+ New
// <kind>"; an Initiative with its Epics indented under it, its status strip
// and "n of m done", then "Add epic to I-3"; a context row muted, saying
// "shown for its epics". A work item a system filed carries the system's mark
// and name after its title (stage 4, 11).
//
// Columns drop as the list narrows: Change requests and Created first, then
// Project, then Functional areas, then Updated; Title and Status stay.
//
// The Change requests column (stage 2, chunk 4d) shows a row's CRs as
// `ChangeRequestRef` chips, the ones waiting for you first, two at most and
// "+n"; their summaries came with the page, from one read. An Initiative
// counts its Epics'. Where an intake waits for the person (chunk 4f), an
// amber Intake chip comes first, opening it, and one CR chip fewer shows.
//
// A row's status saves at once through the status route with the version the
// row was drawn from, then the page is refreshed. Until the refresh lands the
// row shows what was picked (`useOptimistic`); a 409 STALE refreshes and says
// the status was not saved. Its ⋯ opens it, copies its link, or deletes it.

import {
  type ChangeRequestSummary,
  type ChoiceProduct,
  CR_TERMINAL_STATUSES,
  type RepositoryFunctionalAreas,
  type WorkItem,
  type WorkItemKind,
  type WorkItemListRow,
  type WorkItemRef as WorkItemRefData,
} from '@rogo/api-schemas';
import { countOf, errorMessage } from '@rogo/api-schemas/primitives';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  type MouseEvent,
  type ReactNode,
  useOptimistic,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from 'react';

import { ChangeRequestRef } from '@/change-requests/components/ChangeRequestRef';
import type { OpenIntakeView } from '@/change-requests/lib/crIntakeClient';
import { FunctionalAreaChips } from '@/governance/components/functional-areas/FunctionalAreaChips';
import { OrgPaths } from '@/organization/components/org/OrgPath';
import { GroupedList, type GroupedListColumn } from '@/shared/components/data/GroupedList';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { ChevronRightIcon, MoreIcon, PlusIcon, XIcon } from '@/shared/components/ui/icons';
import { Menu, type MenuEntry } from '@/shared/components/ui/menu';
import { Popover } from '@/shared/components/ui/popover';
import { RelativeTime } from '@/shared/components/ui/relative-time';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { SEVERITY, WORK_ITEM_KIND, WORK_ITEM_STATUS } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import { KindIcon } from '@/work-tracking/components/work-items/KindIcon';
import { SeverityMark } from '@/work-tracking/components/work-items/SeverityMark';
import { StatusIcon } from '@/work-tracking/components/work-items/StatusIcon';
import { StatusPicker, type StatusValue } from '@/work-tracking/components/work-items/StatusPicker';
import { StatusStrip } from '@/work-tracking/components/work-items/StatusStrip';
import { SystemMark } from '@/work-tracking/components/work-items/SystemMark';
import { workItemHref } from '@/work-tracking/components/work-items/WorkItemRef';
import { setWorkItemStatus, staleCurrentOf } from '@/work-tracking/lib/workItemsClient';

import { DeleteWorkItemDialog } from './DeleteWorkItemDialog';
import type { ListSection } from './listModel';
import { intakeHref, intakeWords, waitsForPerson } from './paneIntakes';

export const WORK_ITEM_COLUMNS: readonly GroupedListColumn[] = [
  { id: 'title', header: 'Title', width: 'minmax(0,1fr)' },
  { id: 'status', header: 'Status', width: '8rem' },
  { id: 'areas', header: 'Functional areas', width: '9.5rem', priority: 3 },
  { id: 'project', header: 'Project', width: '10.5rem', priority: 2 },
  { id: 'crs', header: 'Change requests', width: '7.5rem', priority: 1 },
  { id: 'updated', header: 'Updated', width: '5.75rem', priority: 4 },
  { id: 'created', header: 'Created', width: '4.25rem', priority: 1 },
  { id: 'menu', header: <span className="sr-only">Actions</span>, width: '2rem', align: 'end' },
];

// ── Small parts ─────────────────────────────────────────────────────────────

// Hydration happens once and never reverts: nothing to subscribe to.
function unsubscribe(): void {
  // nothing to tear down
}

function subscribe(): () => void {
  return unsubscribe;
}

function hydratedSnapshot(): boolean {
  return true;
}

function serverSnapshot(): boolean {
  return false;
}

/** "Sep 3" in the viewer's timezone, the full date and time on hover; "—" until hydrated. */
function ShortDate({ iso }: { readonly iso: string }) {
  const hydrated = useSyncExternalStore(subscribe, hydratedSnapshot, serverSnapshot);
  const date = new Date(iso);
  if (!hydrated || Number.isNaN(date.getTime())) return <span>—</span>;
  return (
    <time
      dateTime={iso}
      title={date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
      className="whitespace-nowrap"
    >
      {date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
    </time>
  );
}

// A click the browser would take elsewhere (a new tab, a new window).
function isModified(event: MouseEvent<HTMLAnchorElement>): boolean {
  return event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

function epicsDone(row: WorkItemListRow): string {
  const rollup = row.rollup;
  if (rollup === null || rollup.epicCount === 0) return 'No epics yet';
  return `${String(rollup.statusCounts.done)} of ${String(rollup.epicCount)} done`;
}

function Muted({ children }: { readonly children: ReactNode }) {
  return <span className="truncate text-muted-foreground">{children}</span>;
}

function refOf(row: WorkItemListRow): WorkItemRefData {
  return {
    id: row.id,
    kind: row.kind,
    number: row.number,
    displayNumber: row.displayNumber,
    title: row.title,
    status: row.status,
  };
}

// A row's status as the picker reads it, a duplicate with what it points at.
function statusValueOf(row: WorkItemListRow): StatusValue {
  return {
    status: row.status,
    cancelReason: row.cancelReason,
    duplicateOfId: row.duplicateOfId,
  };
}

const ROW_ACTIONS: readonly MenuEntry[] = [
  { id: 'open', label: 'Open', kbd: '↵' },
  { id: 'link', label: 'Copy link' },
  { kind: 'separator', id: 'sep' },
  { id: 'delete', label: 'Delete…', danger: true },
];

// Shown on the row's hover, while it is open, while its menu is, and always
// where nothing hovers.
const ROW_MENU_TRIGGER =
  'size-6.5 text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 aria-expanded:opacity-100 [[data-slot=grouped-list-row]:hover_&]:opacity-100 [[data-selected]_&]:opacity-100 [@media(hover:none)]:opacity-100';

function RowMenu({
  row,
  onAction,
}: {
  readonly row: WorkItemListRow;
  readonly onAction: (action: string) => void;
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
        aria-label={`Actions for ${row.displayNumber}`}
        aria-haspopup="menu"
        aria-expanded={open}
        className={ROW_MENU_TRIGGER}
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        <MoreIcon className="size-3.75" />
      </Button>
      <Popover open={open} onOpenChange={setOpen} anchorRef={triggerRef} align="end" width={190}>
        <Menu
          aria-label={`Actions for ${row.displayNumber}`}
          items={ROW_ACTIONS}
          onSelect={(action) => {
            setOpen(false);
            onAction(action);
          }}
        />
      </Popover>
    </>
  );
}

// ── Cells ───────────────────────────────────────────────────────────────────

function SeverityTag({ row }: { readonly row: WorkItemListRow }) {
  const severity = row.kind === 'bug' ? row.severity : null;
  if (severity !== 'critical' && severity !== 'high') return null;
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  const { label, mark } = SEVERITY[severity];
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1 text-xs font-medium', mark)}>
      <SeverityMark severity={severity} size={12} />
      {label}
    </span>
  );
}

function TitleCell({
  row,
  expanded,
  onToggleFold,
  onOpen,
}: {
  readonly row: WorkItemListRow;
  readonly expanded: boolean;
  readonly onToggleFold: () => void;
  readonly onOpen: () => void;
}) {
  const initiative = row.kind === 'initiative';
  return (
    <>
      {initiative ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Hide' : 'Show'} the epics of ${row.displayNumber}`}
          className="size-4.5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
          onClick={onToggleFold}
        >
          <ChevronRightIcon
            className={cn(
              'transition-transform motion-reduce:transition-none',
              expanded && 'rotate-90',
            )}
          />
        </Button>
      ) : (
        <span aria-hidden="true" className="w-4.5 shrink-0" />
      )}
      <KindIcon kind={row.kind} />
      <span className="min-w-10 shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
        {row.displayNumber}
      </span>
      <a
        href={workItemHref(row.displayNumber)}
        className={cn(
          'min-w-12 truncate rounded-sm outline-none hover:underline hover:decoration-foreground/35 focus-visible:ring-2 focus-visible:ring-ring/50',
          initiative && 'font-semibold',
          row.context && 'font-medium text-muted-foreground',
        )}
        onClick={(event) => {
          if (isModified(event)) return;
          event.preventDefault();
          onOpen();
        }}
      >
        {row.title}
      </a>
      <SeverityTag row={row} />
      {row.createdBy?.kind === 'system' ? <SystemMark name={row.createdBy.name} /> : null}
      {initiative ? (
        <span className="inline-flex shrink-0 items-center gap-2 text-xs whitespace-nowrap text-muted-foreground">
          {row.rollup === null ? null : <StatusStrip counts={row.rollup.statusCounts} />}
          <span className="@max-[920px]/list:hidden">{epicsDone(row)}</span>
        </span>
      ) : null}
      {row.context ? (
        <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
          shown for its epics
        </span>
      ) : null}
    </>
  );
}

// A context row's status is shown, not changed: it is there for its Epics.
function PlainStatus({ row }: { readonly row: WorkItemListRow }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[13px] text-muted-foreground">
      <StatusIcon status={row.status} />
      {WORK_ITEM_STATUS[row.status].label}
    </span>
  );
}

function AreasCell({
  row,
  repositories,
}: {
  readonly row: WorkItemListRow;
  readonly repositories: readonly RepositoryFunctionalAreas[];
}) {
  if (row.rollup === null) {
    return <FunctionalAreaChips compact repositories={repositories} areas={row.functionalAreas} />;
  }
  const count = row.rollup.functionalAreas.length;
  return <Muted>{count === 0 ? '—' : countOf(count, 'functional area', 'functional areas')}</Muted>;
}

type Summaries = ReadonlyMap<string, ChangeRequestSummary>;

// A row's CRs that still exist, the ones waiting for you first, each group in
// the row's order.
export function chipsOf(row: WorkItemListRow, summaries: Summaries): ChangeRequestSummary[] {
  const crs = row.changeRequestIds.flatMap((id) => {
    const summary = summaries.get(id);
    return summary === undefined ? [] : [summary];
  });
  return [...crs.filter((cr) => cr.waitingForYou), ...crs.filter((cr) => !cr.waitingForYou)];
}

// Its CRs not closed, by number: what canceling it leaves running.
function stillRunning(row: WorkItemListRow, summaries: Summaries): string[] {
  return chipsOf(row, summaries)
    .filter((cr) => !CR_TERMINAL_STATUSES.has(cr.status))
    .map((cr) => cr.displayNumber);
}

const CHIPS_SHOWN = 2;

// An intake waiting for the person, as a chip: amber, opening it.
function IntakeChip({
  row,
  intake,
}: {
  readonly row: WorkItemListRow;
  readonly intake: OpenIntakeView;
}) {
  const name = `Intake ${String(intake.number)}`;
  return (
    <Link
      href={intakeHref(row.displayNumber, intake.number)}
      data-slot="intake-chip"
      title={`${name}: ${intakeWords(intake)}`}
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-sm border border-warning/30 bg-warning/10 px-1.5 text-[11px] leading-4.5 font-medium text-warning outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      Intake
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning" />
      <span className="sr-only">{` ${String(intake.number)}, waiting for you`}</span>
    </Link>
  );
}

// A work item ready to close (`row.readyToClose`), as a chip: amber, waiting for you to mark it
// Done in its pane.
function ReadyChip() {
  return (
    <span
      data-slot="ready-chip"
      title="Ready to close: its change requests are finished. Mark it done."
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-sm border border-warning/30 bg-warning/10 px-1.5 text-[11px] leading-4.5 font-medium text-warning"
    >
      Ready to close
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning" />
      <span className="sr-only">, waiting for you</span>
    </span>
  );
}

function ChangeRequestsCell({
  row,
  summaries,
  intake,
}: {
  readonly row: WorkItemListRow;
  readonly summaries: Summaries;
  // Its intake waiting for the person, if one is.
  readonly intake: OpenIntakeView | undefined;
}) {
  if (row.rollup !== null) {
    const count = row.rollup.changeRequestCount;
    return <Muted>{count === 0 ? '—' : `${String(count)} through epics`}</Muted>;
  }
  const chips = chipsOf(row, summaries);
  if (chips.length === 0 && intake === undefined && row.readyToClose !== true)
    return <Muted>—</Muted>;
  const marks = (intake === undefined ? 0 : 1) + (row.readyToClose === true ? 1 : 0);
  const shown = Math.max(0, CHIPS_SHOWN - marks);
  return (
    <span className="flex min-w-0 items-center gap-1 overflow-hidden">
      {row.readyToClose === true ? <ReadyChip /> : null}
      {intake === undefined ? null : <IntakeChip row={row} intake={intake} />}
      {chips.slice(0, shown).map((cr) => (
        <ChangeRequestRef key={cr.id} summary={cr} />
      ))}
      {chips.length > shown ? (
        <span className="shrink-0 text-xs text-muted-foreground">{`+${String(chips.length - shown)}`}</span>
      ) : null}
    </span>
  );
}

// ── The list ────────────────────────────────────────────────────────────────

export interface WorkItemListProps {
  readonly sections: readonly ListSection[];
  /** The folded sections and Initiatives (`fold=` in the URL). */
  readonly folded: readonly string[];
  readonly onToggleFold: (id: string) => void;
  readonly customerId: string;
  readonly products: readonly ChoiceProduct[];
  readonly repositories: readonly RepositoryFunctionalAreas[];
  /** Every work item of the customer: a duplicate's choices, an Initiative's Epics on delete. */
  readonly allItems: readonly WorkItemListRow[];
  /** The summaries of the rows' change requests, by id, read with the page. */
  readonly changeRequests?: Readonly<Record<string, ChangeRequestSummary>> | undefined;
  /** The customer's open intakes: an Intake chip where one waits for the person. */
  readonly openIntakes?: readonly OpenIntakeView[] | undefined;
  /** The work item open in the pane. */
  readonly selectedKey: string | null;
  readonly cursorKey: string | null;
  readonly flashKey: string | null;
  readonly onOpen: (row: WorkItemListRow) => void;
  readonly onCursorChange: (key: string) => void;
  /** "+ New <kind>", and "Add epic to I-3" with the Initiative's number. */
  readonly onNew: (kind: WorkItemKind, initiative?: string) => void;
  /** A row's ⋯ Delete went through. */
  readonly onDeleted: (row: WorkItemListRow) => void;
  /** A row's status was saved: the work item as it now is. */
  readonly onStatusSaved?: (item: WorkItem) => void;
  /** Shown when no section has a row. */
  readonly empty?: ReactNode;
}

type Pending = ReadonlyMap<string, StatusValue>;

const NO_PENDING: Pending = new Map();

function withPending(pending: Pending, next: { id: string; value: StatusValue }): Pending {
  return new Map(pending).set(next.id, next.value);
}

function failureNotice(row: WorkItemListRow, error: unknown): string {
  if (staleCurrentOf(error) !== null) {
    return `${row.displayNumber} had changed elsewhere, so its status was not saved. The list now shows the latest.`;
  }
  const why = errorMessage(error, 'the request failed');
  return `${row.displayNumber}'s status was not saved: ${why}`;
}

export function WorkItemList({
  sections,
  folded,
  onToggleFold,
  customerId,
  products,
  repositories,
  allItems,
  changeRequests,
  openIntakes,
  selectedKey,
  cursorKey,
  flashKey,
  onOpen,
  onCursorChange,
  onNew,
  onDeleted,
  onStatusSaved,
  empty,
}: WorkItemListProps) {
  const api = useBrowserApi();
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [pending, addPending] = useOptimistic(NO_PENDING, withPending);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<WorkItemListRow | null>(null);

  const rows = new Map(
    sections.flatMap((section) =>
      section.rows
        .filter((entry) => entry.footer !== true)
        .map((entry): [string, WorkItemListRow] => [entry.key, entry.row]),
    ),
  );
  const candidates = allItems.map((item) => refOf(item));
  const summaries: Summaries = new Map(Object.entries(changeRequests ?? {}));
  // The first intake waiting for the person, by work item.
  const waiting = new Map<string, OpenIntakeView>();
  for (const intake of openIntakes ?? []) {
    if (waitsForPerson(intake) && !waiting.has(intake.workItemId)) {
      waiting.set(intake.workItemId, intake);
    }
  }

  const changeStatus = (row: WorkItemListRow, value: StatusValue): void => {
    setNotice(null);
    startTransition(async () => {
      addPending({ id: row.id, value });
      try {
        const saved = await setWorkItemStatus(api, row.id, {
          customerId,
          status: value.status,
          cancelReason: value.cancelReason,
          duplicateOfId: value.duplicateOfId,
          updatedAt: row.updatedAt,
        });
        onStatusSaved?.(saved);
      } catch (error) {
        setNotice(failureNotice(row, error));
      }
      // Either way the list is read again: the change, or what changed it.
      startTransition(() => {
        router.refresh();
      });
    });
  };

  const copyLink = (row: WorkItemListRow): void => {
    const href = new URL(workItemHref(row.displayNumber), globalThis.location.origin).href;
    void (async () => {
      try {
        // Missing outside a secure context; that throws here too.
        await globalThis.navigator.clipboard.writeText(href);
        setNotice(`Link to ${row.displayNumber} copied.`);
      } catch {
        setNotice(`The link could not be copied: ${href}`);
      }
    })();
  };

  const rowAction = (row: WorkItemListRow, action: string): void => {
    switch (action) {
      case 'open': {
        onOpen(row);
        break;
      }
      case 'link': {
        copyLink(row);
        break;
      }
      case 'delete': {
        setDeleting(row);
        break;
      }
      default: {
        break;
      }
    }
  };

  const cells = new Map<string, (row: WorkItemListRow) => ReactNode>([
    [
      'title',
      (row) => (
        <TitleCell
          row={row}
          expanded={!folded.includes(row.displayNumber)}
          onToggleFold={() => {
            onToggleFold(row.displayNumber);
          }}
          onOpen={() => {
            onOpen(row);
          }}
        />
      ),
    ],
    [
      'status',
      (row) =>
        row.context ? (
          <PlainStatus row={row} />
        ) : (
          <StatusPicker
            compact
            kind={row.kind}
            value={pending.get(row.id) ?? statusValueOf(row)}
            items={candidates}
            selfId={row.id}
            stillRunning={stillRunning(row, summaries)}
            onChange={(value) => {
              changeStatus(row, value);
            }}
          />
        ),
    ],
    ['areas', (row) => <AreasCell row={row} repositories={repositories} />],
    [
      'project',
      (row) => (
        <OrgPaths
          compact
          products={products}
          projectIds={row.rollup === null ? row.projectIds : row.rollup.projectIds}
          className="text-muted-foreground"
        />
      ),
    ],
    [
      'crs',
      (row) => <ChangeRequestsCell row={row} summaries={summaries} intake={waiting.get(row.id)} />,
    ],
    [
      'updated',
      (row) => <RelativeTime iso={row.updatedAt} className="text-muted-foreground tabular-nums" />,
    ],
    [
      'created',
      (row) => (
        <span className="text-muted-foreground tabular-nums">
          <ShortDate iso={row.createdAt} />
        </span>
      ),
    ],
    [
      'menu',
      (row) => (
        <RowMenu
          row={row}
          onAction={(action) => {
            rowAction(row, action);
          }}
        />
      ),
    ],
  ]);

  const deletingEpics =
    deleting?.kind === 'initiative'
      ? allItems.filter((item) => item.initiativeId === deleting.id).map((item) => refOf(item))
      : [];
  const cancelInstead =
    deleting === null || deleting.status === 'canceled'
      ? {}
      : {
          onCancelInstead: () => {
            changeStatus(deleting, {
              status: 'canceled',
              cancelReason: 'wont_do',
              duplicateOfId: null,
            });
          },
        };

  return (
    <div data-slot="work-item-list" className="flex min-h-0 flex-1 flex-col">
      {notice === null ? null : (
        <Banner
          tone="info"
          role="status"
          className="m-2 mb-0 flex items-center gap-2 rounded-md py-1.5 text-[13px]"
        >
          <span className="flex-1">{notice}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Dismiss"
            className="size-6 text-current"
            onClick={() => {
              setNotice(null);
            }}
          >
            <XIcon />
          </Button>
        </Banner>
      )}
      <GroupedList<WorkItemListRow>
        label="Work items"
        className="flex-1"
        columns={WORK_ITEM_COLUMNS}
        sections={sections.map((section) => ({
          id: section.id,
          title: section.title,
          count: section.count,
          collapsed: folded.includes(section.id),
          onToggle: () => {
            onToggleFold(section.id);
          },
          action: (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6.5 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => {
                onNew(section.kind);
              }}
            >
              <PlusIcon className="size-3" />
              {`New ${WORK_ITEM_KIND[section.kind].label.toLowerCase()}`}
            </Button>
          ),
          rows: section.rows,
        }))}
        renderCell={(row, columnId) => cells.get(columnId)?.(row) ?? null}
        renderFooter={(row) => (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-4.5 h-6.5 gap-1 px-2 text-xs font-normal text-muted-foreground hover:text-foreground"
            onClick={() => {
              onNew('epic', row.displayNumber);
            }}
          >
            <PlusIcon className="size-3" />
            {`Add epic to ${row.displayNumber}`}
          </Button>
        )}
        rowLabel={(row) => `${row.displayNumber} ${row.title}`}
        selectedKey={selectedKey}
        cursorKey={cursorKey}
        flashKey={flashKey}
        onOpen={(key) => {
          const row = rows.get(key);
          if (row !== undefined) onOpen(row);
        }}
        onCursorChange={onCursorChange}
        empty={empty}
      />
      {deleting === null ? null : (
        <DeleteWorkItemDialog
          open
          item={{
            id: deleting.id,
            kind: deleting.kind,
            displayNumber: deleting.displayNumber,
            title: deleting.title,
            customerId,
            status: deleting.status,
          }}
          epics={deletingEpics}
          changeRequests={chipsOf(deleting, summaries)}
          onClose={() => {
            setDeleting(null);
          }}
          onDeleted={() => {
            setDeleting(null);
            onDeleted(deleting);
            router.refresh();
          }}
          {...cancelInstead}
        />
      )}
    </div>
  );
}
