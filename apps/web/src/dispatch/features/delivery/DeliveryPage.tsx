'use client';

import type {
  DeliveryGroupBy,
  DispatchReport,
  InFlightHistoryItem,
  InFlightView,
  ProductWorkSummary,
  RepositoryFunctionalAreas,
} from '@rogo/api-schemas';
import { useRouter, useSearchParams } from 'next/navigation';
import { type ReactNode, useEffect, useEffectEvent, useState } from 'react';
import { openWindow } from '@/agent-execution/components/agent-session/popout';
import { AskPanel } from '@/agent-execution/components/assist/AskButton';
import type { AskStart } from '@/agent-execution/components/assist/askRef';
import { UnreadableChangeRequests } from '@/change-requests/components/UnreadableChangeRequests';
import { ChangeRequestDetail } from '@/change-requests/features/detail/ChangeRequestDetail';
import { deleteCr } from '@/change-requests/lib/crControlClient';
import { findingMarksByChangeRequest } from '@/dispatch/components/FindingMark';
import {
  nameDeliveryWindow,
  onSelectHint,
  openDeliveryChannel,
} from '@/dispatch/lib/deliveryChannel';
import {
  type DeliveryItem,
  type DeliverySection,
  DONE_SECTION,
  deliverySections,
  sectionIds,
} from '@/dispatch/lib/deliverySections';
import {
  releaseUnmerged,
  revokeDispatchPermission,
  setDispatchActs,
} from '@/dispatch/lib/dispatchClient';
import { DEFAULT_VIEW, type FlightFilters } from '@/dispatch/lib/flightFilters';
import { postInFlightAction } from '@/dispatch/lib/inFlightClient';
import {
  expandAreas,
  liveFlightView,
  matches,
  naturalOrder,
  searchText,
} from '@/dispatch/lib/inFlightModel';
import type { Tenant } from '@/organization/components/tenant/tenant';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { FILL_REMAINING, FittedPage, REGION_MARK } from '@/shared/components/ui/fitted-page';
import { ChevronDownIcon, ChevronRightIcon } from '@/shared/components/ui/icons';
import { SegmentedControl, type SegmentedOption } from '@/shared/components/ui/segmented-control';
import { SplitView } from '@/shared/components/ui/split-view';
import { useNowSeconds } from '@/shared/hooks/useNow';
import { useShortcuts } from '@/shared/hooks/useShortcuts';
import { useStoredString } from '@/shared/hooks/useStoredString';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { cn } from '@/shared/lib/utils';
import { AreasView } from '../in-flight/AreasView';
import { dispatchLookups, dispatchVisible } from '../in-flight/dispatchModel';
import { OutageLine } from '../in-flight/OutageLine';
import { useDispatch } from '../in-flight/useDispatch';
import { useDispatchPermissions } from '../in-flight/useDispatchPermissions';
import { useHeldOrder } from '../in-flight/useHeldOrder';
import { useInFlight } from '../in-flight/useInFlight';
import { DeliveryFilters } from './DeliveryFilters';
import { DeliveryMenu } from './DeliveryMenu';
import styles from './DeliveryPage.module.css';
import { DeliveryRow, DraftWorkRow } from './DeliveryRows';
import { HidePane, PaneRail } from './PaneToggle';
import { useDeliveryFilters } from './useDeliveryFilters';
import { useDeliveryList } from './useDeliveryList';
import { readDrafts, readHistory, useDeliveryPages } from './useDeliveryPages';

export interface DeliveryPageProps {
  readonly tenant: Tenant;
  readonly initial: InFlightView;
  readonly functionalAreas: readonly RepositoryFunctionalAreas[];
  readonly initialDispatch?: DispatchReport | null;
  readonly mine?: ReactNode;
}
type DeliveryPane = 'list' | 'cr' | 'ask';
const MONITOR_PATH = '/windows/delivery-monitor';
const MONITOR_WINDOW = 'rogo-monitor';
const PANES = [
  { id: 'list', label: 'List' },
  { id: 'cr', label: 'CR' },
  { id: 'ask', label: 'Ask' },
] as const;
export function DeliveryPage({
  tenant,
  initial,
  functionalAreas,
  initialDispatch = null,
  mine,
}: DeliveryPageProps) {
  const [askHidden, setAskHidden] = useStoredString('delivery.ask-hidden');
  const hideAsk = (): void => {
    setAskHidden('1');
    setMobile('cr');
  };
  const showAsk = (): void => {
    setAskHidden(null);
    setMobile('ask');
  };
  const [listHidden, setListHidden] = useStoredString('delivery.list-hidden');
  const api = useBrowserApi(),
    router = useRouter();
  const { filters, without, change, setWithout, reset } = useDeliveryFilters();
  const {
    view: allView,
    reread,
    changes,
  } = useInFlight({
    initial,
    customerId: tenant.customerId,
    productId: tenant.productId,
    done: null,
  });
  const view = liveFlightView(allView),
    dispatch = useDispatch({ initial: initialDispatch, customerId: tenant.customerId }),
    permissions = useDispatchPermissions(tenant.customerId, dispatch.report);
  const seconds = useNowSeconds(true, 15),
    nowMs = seconds === null ? Date.parse(allView.generatedAt) : seconds * 1000;
  // `?cr=<id>` (the monitor's "Open in Delivery") opens that change request, read once on mount.
  const params = useSearchParams();
  const [linked] = useState(() => params.get('cr'));
  const [cursor, setCursor] = useState<string | null>(linked);
  const [selected, setSelected] = useState<string | null>(linked);
  const [mobile, setMobile] = useState<DeliveryPane>(linked === null ? 'list' : 'cr');
  const wantedAreas =
    filters.areas.length === 0 ? null : expandAreas(filters.areas, functionalAreas);
  const natural = useHeldOrder(
    naturalOrder(view.items, 'work_item'),
    `${tenant.customerId}:${tenant.productId ?? ''}`,
  );
  const ranks = new Map(natural.items.map((id, index) => [id, index]));
  const query = new URLSearchParams({ customerId: tenant.customerId });
  if (tenant.productId !== null) query.set('productId', tenant.productId);
  const { groupBy, folded, toggleFold, chooseGroupBy } = useDeliveryList();
  // Finished work is read only while the Done section is open: it is the one switch for it here.
  const doneOpen = filters.mode === 'pipeline' && !folded.has(DONE_SECTION);
  const history = useDeliveryPages('/api/in-flight/history', query, doneOpen, readHistory);
  const draftQuery = new URLSearchParams(query);
  draftQuery.set('withoutChangeRequests', 'true');
  const drafts = useDeliveryPages('/api/product/work-items', draftQuery, without, readDrafts);
  const liveItems = visibleLiveItems(allView, view, filters, wantedAreas, ranks);
  const needle = filters.q.trim().toLowerCase();
  const archived = history.items.filter(
    (item) => doneOpen && searchText(item, view).includes(needle),
  );
  const items: DeliveryItem[] = [...liveItems, ...archived];
  const shownDrafts = drafts.items.filter(
    (item) => without && `${item.displayNumber} ${item.title}`.toLowerCase().includes(needle),
  );
  const sections = deliverySections({
    items,
    drafts: shownDrafts,
    groupBy,
    view: allView,
    functionalAreas,
  });
  const lookups = dispatchLookups(view, functionalAreas),
    marks = findingMarksByChangeRequest(dispatch.report, lookups);
  const acted = (): void => {
    reread();
    dispatch.reread();
    permissions.reread();
  };
  const release = async (id: string): Promise<void> => {
    await releaseUnmerged(api, tenant.customerId, id);
    acted();
  };
  const revoke = async (id: string): Promise<void> => {
    await revokeDispatchPermission(api, tenant.customerId, id);
    acted();
  };
  const switchActs = async (acts: boolean): Promise<void> => {
    dispatch.adopt(await setDispatchActs(api, tenant.customerId, acts));
    reread();
  };
  const post = async (href: string): Promise<void> => {
    await postInFlightAction(api, href);
    acted();
  };
  const open = (id: string): void => {
    const item = allView.items.find((row) => row.id === id);
    if (item?.type === 'intake' || item?.type === 'work_item_ready') {
      router.push(item.href);
      return;
    }
    setSelected(id);
    setCursor(id);
    setMobile('cr');
  };
  // The monitor selects here by id, loaded or not (a finished CR under a folded Done included).
  const openHinted = useEffectEvent(open);
  useEffect(() => {
    nameDeliveryWindow();
  }, []);
  useEffect(() => {
    const channel = openDeliveryChannel(tenant.customerId);
    if (channel === null) return;
    const stop = onSelectHint(channel, openHinted);
    return () => {
      stop();
      channel.close();
    };
  }, [tenant.customerId]);
  const step = (by: 1 | -1) => (): boolean => {
    const ids = sectionIds(sections, folded),
      at = cursor === null ? -1 : ids.indexOf(cursor),
      next = ids[Math.max(0, Math.min(ids.length - 1, at + by))];
    if (next === undefined) return false;
    setCursor(next);
    if (selected !== null) open(next);
    return true;
  };
  useShortcuts({
    j: step(1),
    k: step(-1),
    arrowdown: step(1),
    arrowup: step(-1),
    enter: () => {
      if (cursor === null) return false;
      open(cursor);
      return true;
    },
    escape: () => {
      if (selected === null) return false;
      setMobile('list');
      return true;
    },
  });
  return (
    <FittedPage
      className={cn(styles['workspace'], 'min-h-0 bg-card [&>[data-fitted-region]]:min-h-0')}
      data-testid="delivery-page"
      data-fullscreen-workspace=""
    >
      <DeliveryMenu
        mode={filters.mode}
        onMode={(mode) => {
          change({ ...filters, mode });
        }}
        report={dispatch.report}
        error={dispatch.error}
        lookups={lookups}
        nowMs={nowMs}
        visible={dispatchVisible(view, filters, wantedAreas)}
        hasRow={(id) => allView.items.some((item) => item.id === id)}
        onOpen={open}
        onActed={acted}
        permissions={permissions.permissions}
        onRevoke={revoke}
        onRelease={release}
        onSwitch={switchActs}
        onShowAll={() => {
          change({ ...DEFAULT_VIEW });
        }}
        onRetry={dispatch.reread}
      />
      <div className="flex max-h-[40%] shrink-0 flex-col gap-3 overflow-y-auto border-b px-4 py-3">
        <DeliveryFilters
          filters={filters}
          view={view}
          trees={functionalAreas}
          withoutChangeRequests={without}
          onChange={change}
          onWithout={setWithout}
          onReset={reset}
          onSubmit={() => {
            if (items.length === 1 && items[0] !== undefined) open(items[0].id);
          }}
          count={items.length + shownDrafts.length}
        />
        {allView.outage === null ? null : (
          <OutageLine
            outage={allView.outage}
            held={allView.items.filter((item) => item.state === 'held').length}
            nowMs={nowMs}
          />
        )}
        <UnreadableChangeRequests
          crs={allView.unreadable}
          onRestart={(id) => post(`/api/change-requests/${id}/restart`)}
          onDelete={async (id) => {
            await deleteCr(api.apiUrl, api.accessToken, id);
            acted();
          }}
        />
      </div>
      {filters.mode === 'areas' ? (
        <AreasView
          customerId={tenant.customerId}
          productId={tenant.productId}
          view={view}
          filters={filters}
          repositoryId={filters.repo}
          areaId={filters.area}
          revision={changes.seq}
          onSelect={(repo, area) => {
            change({ ...filters, repo, area });
          }}
        />
      ) : (
        <>
          <DeliveryPanes
            selected={mobile}
            onSelect={(pane) => {
              if (pane === 'ask') showAsk();
              else setMobile(pane);
            }}
          />
          <div
            {...REGION_MARK}
            className={cn(FILL_REMAINING, 'flex min-h-0 min-w-0 overflow-hidden')}
          >
            <SplitView
              className="h-full min-w-0 flex-1"
              secondaryHidden={askHidden === '1'}
              storageKey="rogo.delivery.ask-width"
              defaultSecondaryPercent={36}
              minPrimaryWidth={600}
              minSecondaryWidth={320}
              separatorLabel="Resize Ask"
              narrowPane={mobile === 'ask' ? 'secondary' : 'primary'}
              primary={
                <div className={cn(styles['content'], listHidden === '1' && styles['listHidden'])}>
                  <ListPane
                    tools={
                      <>
                        <SegmentedControl
                          aria-label="Group by"
                          size="sm"
                          options={GROUP_BYS}
                          value={groupBy}
                          onValueChange={chooseGroupBy}
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          className="ml-auto h-6 px-2 text-xs"
                          title="Open the CR monitor in its own window"
                          onClick={openMonitor}
                        >
                          Monitor ⧉
                        </Button>
                      </>
                    }
                    hidden={listHidden === '1'}
                    mobileHidden={mobile !== 'list'}
                    onHidden={(hidden) => {
                      setListHidden(hidden ? '1' : null);
                    }}
                  >
                    <div className="min-h-0 flex-1 overflow-auto" data-testid="delivery-scroll">
                      <DeliveryList
                        mine={mine}
                        sections={sections}
                        folded={folded}
                        onToggle={toggleFold}
                        allView={allView}
                        nowMs={nowMs}
                        cursor={cursor}
                        open={open}
                        marks={marks}
                        acted={acted}
                        history={history}
                        without={without}
                        drafts={drafts}
                      />
                    </div>
                  </ListPane>
                  <div
                    className={cn(
                      styles['pane'],
                      styles['detailPane'],
                      mobile !== 'cr' && styles['mobileHidden'],
                    )}
                    data-slot="delivery-detail-pane"
                  >
                    {selected === null ? (
                      <p className="p-4 text-sm text-muted-foreground">
                        Select a change request to see its details.
                      </p>
                    ) : (
                      <section aria-label="Change request" className="h-full min-h-0 p-4">
                        <ChangeRequestDetail key={selected} id={selected} />
                      </section>
                    )}
                  </div>
                </div>
              }
              secondary={
                <aside aria-label="Ask" className="flex h-full min-h-0 flex-col p-4">
                  <div className="mb-1 flex shrink-0 items-center justify-between">
                    <h2 className="text-sm font-semibold">Ask</h2>
                    <HidePane label="Ask" side="right" onHide={hideAsk} />
                  </div>
                  <AskPanel
                    key={selected ?? 'delivery'}
                    start={deliveryAskStart(selected, tenant.customerId)}
                    placement="dock"
                  />
                </aside>
              }
            />
            {askHidden === '1' ? <PaneRail label="Ask" side="right" onShow={showAsk} /> : null}
          </div>
        </>
      )}
    </FittedPage>
  );
}

// Opens (or focuses) the CR monitor window. Called straight from the click: Safari blocks a
// `window.open` that comes later.
function openMonitor(): void {
  openWindow(MONITOR_PATH, MONITOR_WINDOW, 'monitor');
}

function ListPane({
  hidden,
  mobileHidden,
  onHidden,
  tools,
  children,
}: {
  readonly hidden: boolean;
  readonly tools?: ReactNode;
  readonly mobileHidden: boolean;
  readonly onHidden: (hidden: boolean) => void;
  readonly children: ReactNode;
}) {
  return (
    <>
      {hidden ? (
        <PaneRail
          label="List"
          side="left"
          onShow={() => {
            onHidden(false);
          }}
        />
      ) : null}
      <div
        className={cn(
          styles['pane'],
          styles['listPane'],
          mobileHidden && styles['mobileHidden'],
          hidden && styles['desktopHidden'],
        )}
        data-slot="delivery-list-pane"
      >
        <div
          role="toolbar"
          aria-label="List tools"
          className={cn(
            styles['paneHeader'],
            'flex shrink-0 items-center gap-1 border-b px-3 py-1',
          )}
        >
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">{tools}</div>
          <span className={styles['desktopOnly']}>
            <HidePane
              label="List"
              side="left"
              onHide={() => {
                onHidden(true);
              }}
            />
          </span>
        </div>
        {children}
      </div>
    </>
  );
}

function deliveryAskStart(selected: string | null, customerId: string): AskStart {
  return selected === null ? { kind: 'ask', customerId } : { kind: 'cr', subjectId: selected };
}

function DeliveryPanes({
  selected,
  onSelect,
}: {
  readonly selected: DeliveryPane;
  readonly onSelect: (pane: DeliveryPane) => void;
}) {
  return (
    <nav
      aria-label="Delivery panes"
      className={cn(styles['paneTabs'], 'shrink-0 items-center gap-1 border-b px-3 py-1')}
    >
      {PANES.map(({ id, label }) => (
        <Button
          key={id}
          variant={selected === id ? 'secondary' : 'ghost'}
          size="sm"
          onClick={() => {
            onSelect(id);
          }}
        >
          {label}
        </Button>
      ))}
    </nav>
  );
}

function visibleLiveItems(
  allView: InFlightView,
  view: ReturnType<typeof liveFlightView>,
  filters: FlightFilters,
  wantedAreas: Set<string> | null,
  ranks: Map<string, number>,
) {
  return allView.items
    .filter((item) => {
      if (item.state === 'done') return false;
      return matches(item, filters, { view, wantedAreas });
    })
    .toSorted(
      (a, b) =>
        (ranks.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (ranks.get(b.id) ?? Number.MAX_SAFE_INTEGER),
    );
}

function DeliveryList({
  mine,
  sections,
  folded,
  onToggle,
  allView,
  nowMs,
  cursor,
  open,
  marks,
  acted,
  history,
  without,
  drafts,
}: {
  readonly mine: ReactNode;
  readonly sections: readonly DeliverySection[];
  readonly folded: ReadonlySet<string>;
  readonly onToggle: (key: string) => void;
  readonly allView: InFlightView;
  readonly nowMs: number;
  readonly cursor: string | null;
  readonly open: (id: string) => void;
  readonly marks: ReturnType<typeof findingMarksByChangeRequest>;
  readonly acted: () => void;
  readonly history: ReturnType<typeof useDeliveryPages<InFlightHistoryItem>>;
  readonly without: boolean;
  readonly drafts: ReturnType<typeof useDeliveryPages<ProductWorkSummary>>;
}) {
  // Empty sections stay out of the way; Done is always there, as the switch for finished work.
  const shown = sections.filter(
    (section) => section.key === DONE_SECTION || section.rows.length > 0,
  );
  const stepInsAt = shown.find((section) => section.stepIns)?.key ?? null;
  return (
    <div className="flex min-w-0 flex-col" data-testid="delivery-list">
      {stepInsAt === null ? mine : null}
      {shown.map((section) => {
        const isFolded = folded.has(section.key);
        const isDone = section.key === DONE_SECTION;
        const count = isDone ? doneCount(section, isFolded, history) : section.rows.length;
        return (
          <section
            key={section.key}
            aria-label={section.label}
            className="border-b last:border-b-0"
          >
            <SectionHeading
              label={section.label}
              count={count}
              folded={isFolded}
              onToggle={() => {
                onToggle(section.key);
              }}
            />
            {isFolded ? null : (
              <>
                {section.key === stepInsAt ? mine : null}
                <ul>
                  {section.rows.map((row) =>
                    row.kind === 'item' ? (
                      <DeliveryRow
                        key={row.item.id}
                        item={row.item}
                        view={allView}
                        nowMs={nowMs}
                        selected={cursor === row.item.id}
                        onOpen={open}
                        marks={marks.get(row.item.id) ?? []}
                        onActed={acted}
                      />
                    ) : (
                      <DraftWorkRow key={row.draft.id} item={row.draft} />
                    ),
                  )}
                </ul>
                {isDone && history.nextCursor !== null ? (
                  <Button variant="link" disabled={history.sending} onClick={history.more}>
                    Load more history
                  </Button>
                ) : null}
                {section.drafts && without && drafts.nextCursor !== null ? (
                  <Button variant="link" disabled={drafts.sending} onClick={drafts.more}>
                    Load more work items
                  </Button>
                ) : null}
              </>
            )}
          </section>
        );
      })}
      {history.error === null ? null : (
        <Banner tone="destructive">History could not be read: {history.error}</Banner>
      )}
      {drafts.error === null || !without ? null : (
        <Banner tone="destructive">Work items could not be read: {drafts.error}</Banner>
      )}
    </div>
  );
}

// Done's count: what is loaded, with "+" while more history remains; none until it is read.
function doneCount(
  section: DeliverySection,
  folded: boolean,
  history: { readonly loading: boolean; readonly nextCursor: string | null },
): string | null {
  if (folded || history.loading) return null;
  return `${String(section.rows.length)}${history.nextCursor === null ? '' : '+'}`;
}

const GROUP_BYS = [
  { value: 'status', label: 'Status' },
  { value: 'area', label: 'Area' },
  { value: 'work_item', label: 'Work item' },
  { value: 'project', label: 'Project' },
] as const satisfies readonly SegmentedOption<DeliveryGroupBy>[];

// A section's heading: quiet small caps, its count, and a chevron that folds it.
function SectionHeading({
  label,
  count,
  folded,
  onToggle,
}: {
  readonly label: string;
  readonly count: ReactNode;
  readonly folded: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <h2 className="sticky top-0 z-[1] bg-card">
      <Button
        variant="ghost"
        aria-expanded={!folded}
        data-slot="delivery-section-heading"
        className="h-auto w-full justify-start gap-1.5 rounded-none px-3 py-1.5 text-[8.5px] leading-3 font-semibold tracking-[.08em] text-muted-foreground uppercase"
        onClick={onToggle}
      >
        {folded ? <ChevronRightIcon className="size-3" /> : <ChevronDownIcon className="size-3" />}
        {label}
        <span className="font-normal tabular-nums">{count}</span>
      </Button>
    </h2>
  );
}
