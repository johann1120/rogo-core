'use client';

// The Work Items page (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 3, "The screen"): the heading with the proposals' count and New, the
// toolbar, and a `SplitView` of the list and the work item pane, right below
// it. The work items a System proposed
// (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.8) take no room
// above the list: their count ("Proposed · 3", while there are any) opens
// them in a dialog over the page, as New does (`ProposalsDialog`, CR-9).
//
// The URL is the state. The filters, the folds and the open work item live in
// it (`useUrlState`); the server page reads the same URL and renders this
// again with the list it fetched, so a change here writes the URL and nothing
// else. While that round trip is in flight the toolbar and the folds show
// what was asked for (`useOptimistic`), so a quick second change builds on
// the first rather than on the old list.
//
// Remembered per customer: every change also writes the view to
// `localStorage` (`rogo.work-items.<customerId>`), and a visit whose URL names
// no filter starts from it — the one effect here, replacing the URL once. A
// switch to another customer puts that customer's view in place. Reset
// returns to Open and forgets.
//
// The keyboard: ↑↓ (or j k) move the cursor — the open pane follows it —,
// Enter opens, Esc closes the pane, C opens New (`NewWorkItemMenu`), /
// searches (`FilterBar`). Every one also has a visible control. Leaving a
// pane with unsaved changes from here asks first (`confirmLeave`); the pane
// guards its own exits.
//
// Proposals: one workspace for the customer visit (`useProposals`). A
// proposal link (`?proposal=<id>`) opens the dialog on it; closing it, or
// selecting another, takes the link away (a replace), keeping the open item
// and the filters, and a switch of customer drops it. A work item accepted in
// the dialog refreshes the list, then — asking the pane first, and only while
// the dialog is still open on that proposal in the same visit — closes the
// dialog and opens the item in the pane. Asked and refused, the dialog stays
// on the proposal, whose link tries the opening again without filing again.

import type { WorkItem, WorkItemKind, WorkItemListRow } from '@rogo/api-schemas';
import { useRouter } from 'next/navigation';
import { useEffect, useOptimistic, useRef, useState, useTransition } from 'react';
import { useTenantGuard, useTenantSwitch } from '@/organization/components/tenant/TenantProvider';
import { projectsWithin, tenantProduct } from '@/organization/components/tenant/tenant';
import { stepRowKey, visibleRowKeys } from '@/shared/components/data/GroupedList';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Dialog } from '@/shared/components/ui/dialog';
import { EmptyState } from '@/shared/components/ui/empty-state';
import { FILL_REMAINING, FittedPage, REGION_MARK } from '@/shared/components/ui/fitted-page';
import { PageHeader } from '@/shared/components/ui/page-header';
import { SplitView } from '@/shared/components/ui/split-view';
import { isEditableTarget, useShortcuts } from '@/shared/hooks/useShortcuts';
import { useStoredString } from '@/shared/hooks/useStoredString';
import { confirmLeave } from '@/shared/hooks/useUnsavedGuard';
import { useUrlState } from '@/shared/hooks/useUrlState';
import { WORK_ITEM_KIND, WORK_ITEM_KIND_ORDER } from '@/shared/lib/status';
import { KindIcon } from '@/work-tracking/components/work-items/KindIcon';

import {
  everythingView,
  type ListView,
  listSections,
  memoryKey,
  numberQuery,
  rememberedOf,
  resetView,
  restoreUpdates,
  switchUpdates,
  viewParams,
} from './listModel';
import { NewWorkItemMenu } from './NewWorkItemMenu';
import { ProposalsDialog } from './ProposalsDialog';
import type { OpenPane, WorkItemsPageData } from './pageData';
import { useOpenIntakes } from './useOpenIntakes';
import { useProposals } from './useProposals';
import { WorkItemList } from './WorkItemList';
import { WorkItemPane } from './WorkItemPane';
import { WorkItemsToolbar } from './WorkItemsToolbar';

const CLOSE_PANE = { item: null, new: null, initiative: null } as const;

// Another customer's remembered view, read when switching to it.
function storedView(customerId: string): string | null {
  try {
    return globalThis.localStorage.getItem(memoryKey(customerId));
  } catch {
    return null;
  }
}

// Whether a key went to something inside the pane, whose keys are its own.
function inPane(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('[data-slot="split-view-secondary"], [data-new-work-item]') !== null
  );
}

// Whether a key went to an open popover, which Esc closes (the browser's).
function inPopover(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[popover]') !== null;
}

function EmptyKinds({
  customerName,
  onNew,
}: {
  readonly customerName: string;
  readonly onNew: (kind: WorkItemKind) => void;
}) {
  return (
    <EmptyState
      title={`Nothing is tracked for ${customerName} yet`}
      description="Add the work you already know about. Each kind asks only for what it needs, and every field has a default where one makes sense."
      actions={
        <ul className="flex w-full flex-col divide-y rounded-lg border bg-card">
          {WORK_ITEM_KIND_ORDER.map((kind) => {
            // eslint-disable-next-line security/detect-object-injection -- closed literal map
            const { label, blurb } = WORK_ITEM_KIND[kind];
            return (
              <li key={kind} className="flex items-center gap-3 px-3.5 py-2.5">
                <KindIcon kind={kind} size={16} />
                <span className="min-w-24 font-medium">{label}</span>
                <span className="flex-1 text-[13px] text-muted-foreground">{blurb}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-6.5 px-2 text-xs"
                  onClick={() => {
                    onNew(kind);
                  }}
                >
                  {`New ${label.toLowerCase()}`}
                </Button>
              </li>
            );
          })}
        </ul>
      }
    />
  );
}

// An Esc a popover keeps, or the pane's while its Assist panel is open — which closes first, on
// the pane's own Esc (_plans/target-chat-and-attachments.md, 6.3).
function escapeIsElsewhere(target: EventTarget | null): boolean {
  return inPopover(target) || document.querySelector('[data-assist-open]') !== null;
}

// Esc on the page: out of a field, else the open pane closes (asking first). Left alone for a
// popover, and for the pane while its Assist panel is open.
function onPageEscape(event: KeyboardEvent, paneOpen: boolean, closePane: () => void): boolean {
  if (escapeIsElsewhere(event.target)) return false;
  if (isEditableTarget(event.target)) {
    if (event.target instanceof HTMLElement) event.target.blur();
    return true;
  }
  if (!paneOpen) return false;
  closePane();
  return true;
}

// The header takes a new customer immediately; its server-rendered list follows later.
// Unmount the old customer's controls and drafts during that gap. A product-only
// switch keeps the same customer body, including its open pane and unsaved draft.
export function WorkItemsPage(props: Readonly<WorkItemsPageData>) {
  const { tenant } = useTenantSwitch();
  if (tenant?.customerId !== props.tenant.customerId) {
    return (
      <FittedPage className="min-h-[28rem] gap-3">
        <PageHeader sticky={false} title="Work items" />
        <p role="status">Loading work items for the selected customer…</p>
      </FittedPage>
    );
  }
  return <WorkItemsContent key={props.tenant.customerId} {...props} />;
}

function WorkItemsContent({
  tenant,
  me,
  filters,
  filtersInUrl,
  list,
  allItems,
  choices,
  functionalAreas,
  folded,
  proposal = null,
  open: openInUrl,
}: Readonly<WorkItemsPageData>) {
  const router = useRouter();
  const url = useUrlState();
  const { clients } = useTenantSwitch();
  const [, startTransition] = useTransition();
  const [stored, setStored] = useStoredString(memoryKey(tenant.customerId));
  const [view, setOptimisticView] = useOptimistic<ListView>({ ...filters, folded });
  const [cursor, setCursor] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  // The work item a row's status save returned. The pane may have been
  // opened on a version read while that save was still in flight; it is
  // handed the newer one, and takes its status and version in.
  const [saved, setSaved] = useState<WorkItem | null>(null);
  // The customer whose remembered view has been brought back.
  const restoredFor = useRef<string | null>(null);
  // Change request intake's open intakes: the list's Intake chips (stage 2, chunk 4f).
  const openIntakes = useOpenIntakes(tenant.customerId, list);
  // A new work item started here: an overlay over the list, held in the page, not the URL — New
  // navigates nowhere. A `&new=` link still opens one.
  const [newPane, setNewPane] = useState<Extract<OpenPane, { mode: 'new' }> | null>(null);
  const open: OpenPane | null = newPane ?? openInUrl;
  // The proposals: their count in the header, and the dialog.
  const proposals = useProposals(tenant.customerId, proposal);
  const headerActions = useRef<HTMLDivElement>(null);
  // The dialog went because a filed work item opened in the pane, which takes focus itself.
  const handedOff = useRef(false);

  const customerName =
    clients.flatMap((client) => client.customers).find((c) => c.id === tenant.customerId)?.name ??
    'this customer';
  // At product level the Project filter offers the product's projects alone
  // (_plans/customer-product-picker.md, 4.4); the pane's pickers keep every
  // project of the customer.
  const filterProducts =
    tenant.productId === null
      ? choices.products
      : choices.products.filter((product) => product.id === tenant.productId);
  const sections = listSections(list.data, view.folded);
  const rowKeys = visibleRowKeys(
    sections.map((section) => ({
      collapsed: view.folded.includes(section.id),
      rows: section.rows,
    })),
  );
  const rowsByKey = new Map(list.data.map((row) => [row.id, row]));
  const selectedKey = open?.mode === 'item' ? open.item.id : null;
  // A created row flashes once the refreshed list holds it.
  const flashKey = flash !== null && rowsByKey.has(flash) ? flash : null;
  const shownCount = list.data.filter((row) => !row.context).length;
  // The open pane, with the newest version this page has written.
  const newest = (pane: OpenPane): OpenPane =>
    pane.mode === 'item' &&
    saved !== null &&
    saved.id === pane.item.id &&
    saved.updatedAt > pane.item.updatedAt
      ? { ...pane, item: saved }
      : pane;

  // A dialog opened afresh has handed nothing off yet.
  useEffect(() => {
    if (proposals.dialogOpen) handedOff.current = false;
  }, [proposals.dialogOpen]);

  // A visit whose URL names no filter starts from the view last left with.
  useEffect(() => {
    if (restoredFor.current !== null) return;
    restoredFor.current = tenant.customerId;
    if (filtersInUrl) return;
    const updates = restoreUpdates(stored, folded.length > 0);
    if (updates !== null) url.set(updates);
  }, [tenant.customerId, filtersInUrl, stored, folded.length, url]);

  // A switch to another customer — asked first when the pane has changes —
  // closes the pane and puts that customer's remembered view in place of this
  // URL, in the same step as the switch. Done after the refresh instead, it
  // would undo whatever the person opened in between. A switch between the
  // customer's products keeps the view and the open pane.
  useTenantGuard((proceed, target) => {
    if (target.customerId === tenant.customerId) {
      proceed();
      // A project filter outside the product picked is dropped, never
      // intersected into an empty list.
      const kept = projectsWithin(view.projectIds, tenantProduct(clients, target));
      if (kept.length !== view.projectIds.length) url.set({ project: kept });
      return;
    }
    confirmLeave(() => {
      proceed();
      url.set({ ...switchUpdates(storedView(target.customerId)), ...CLOSE_PANE, proposal: null });
    });
  });

  const changeView = (next: ListView): void => {
    setStored(rememberedOf(next));
    startTransition(() => {
      setOptimisticView(next);
      url.set(viewParams(next));
    });
  };

  const reset = (): void => {
    const next = resetView(view);
    setStored(null);
    startTransition(() => {
      setOptimisticView(next);
      url.set(viewParams(next));
    });
  };

  const toggleFold = (id: string): void => {
    changeView({
      ...view,
      folded: view.folded.includes(id)
        ? view.folded.filter((key) => key !== id)
        : [...view.folded, id],
    });
  };

  // Open a work item in the pane, asking first if the pane has unsaved work.
  const openNumber = (displayNumber: string, history: 'push' | 'replace' = 'push'): void => {
    confirmLeave(() => {
      url.set({ ...CLOSE_PANE, item: displayNumber }, { history });
    });
  };

  const openRow = (row: WorkItemListRow): void => {
    setCursor(row.id);
    openNumber(row.displayNumber);
  };

  const startNew = (kind: WorkItemKind, initiative?: string): void => {
    confirmLeave(() => {
      setNewPane({ mode: 'new', kind, initiativeId: initiative ?? null });
    });
  };

  const closePane = (): void => {
    if (newPane !== null) {
      setNewPane(null);
      return;
    }
    url.set(CLOSE_PANE, { history: 'push' });
  };

  const moveCursor = (key: string): void => {
    setCursor(key);
    const row = rowsByKey.get(key);
    // The open pane follows the cursor.
    if (row !== undefined && open !== null && open.mode !== 'new' && key !== selectedKey) {
      openNumber(row.displayNumber, 'replace');
    }
  };

  const step = (by: 1 | -1) => (event: KeyboardEvent) => {
    if (inPane(event.target)) return false;
    const next = stepRowKey(rowKeys, cursor, by);
    if (next === undefined) return false;
    moveCursor(next);
    return true;
  };

  useShortcuts({
    j: step(1),
    arrowdown: step(1),
    k: step(-1),
    arrowup: step(-1),
    enter: (event) => {
      const row = cursor === null ? undefined : rowsByKey.get(cursor);
      if (inPane(event.target) || row === undefined || !rowKeys.includes(row.id)) return false;
      openRow(row);
      return true;
    },
    escape: (event) =>
      onPageEscape(event, open !== null, () => {
        confirmLeave(closePane);
      }),
  });

  const submitSearch = (query: string): void => {
    const displayNumber = numberQuery(query, allItems);
    if (displayNumber === null) return;
    const row = allItems.find((item) => item.displayNumber === displayNumber);
    if (row !== undefined) setCursor(row.id);
    openNumber(displayNumber);
  };

  // The proposal link, taken away by this page (closing the dialog, selecting another).
  const dropProposalLink = (): void => {
    if (url.get('proposal') === null) return;
    proposals.releaseArrival();
    url.set({ proposal: null }, { history: 'replace' });
  };

  const selectProposal = (id: string, options?: { keepList?: boolean }): void => {
    proposals.select(id, options);
    dropProposalLink();
  };

  // The dialog closed (× or Esc): focus back on the count, or on New once the count is gone.
  const closeProposals = (): void => {
    if (handedOff.current) return;
    const visit = proposals.visit;
    proposals.close();
    dropProposalLink();
    requestAnimationFrame(() => {
      if (!proposals.isCurrent(visit) || handedOff.current) return;
      const actions = headerActions.current;
      const target =
        actions?.querySelector<HTMLElement>('[data-proposals-count]') ??
        actions?.querySelector<HTMLElement>('button[aria-haspopup="menu"]');
      target?.focus();
    });
  };

  // A work item filed from a proposal: the list reads it, then the pane opens it — asked first,
  // and only while the dialog is still open on that proposal in the same visit, there and in the
  // answer.
  const openFiled = (proposalId: string, displayNumber: string, visit: number): void => {
    if (!proposals.isCurrent(visit)) return;
    router.refresh();
    if (!proposals.isShowing(proposalId)) return;
    confirmLeave(() => {
      if (!proposals.isCurrent(visit) || !proposals.isShowing(proposalId)) return;
      handedOff.current = true;
      proposals.close();
      proposals.releaseArrival();
      url.set({ ...CLOSE_PANE, item: displayNumber, proposal: null }, { history: 'push' });
    });
  };

  const noMatch = (
    <div className="flex flex-col items-start gap-2 px-5 py-8 text-[13px] text-muted-foreground">
      <span>No work items match these filters.</span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          changeView(everythingView(view));
        }}
      >
        Clear filters
      </Button>
    </div>
  );

  const primary =
    list.customerTotal === 0 ? (
      <EmptyKinds customerName={customerName} onNew={startNew} />
    ) : (
      <WorkItemList
        sections={sections}
        folded={view.folded}
        onToggleFold={toggleFold}
        customerId={tenant.customerId}
        products={choices.products}
        repositories={functionalAreas.repositories}
        allItems={allItems}
        changeRequests={list.changeRequests}
        openIntakes={openIntakes}
        selectedKey={selectedKey}
        cursorKey={cursor}
        flashKey={flashKey}
        onOpen={openRow}
        onCursorChange={moveCursor}
        onNew={startNew}
        onDeleted={(row) => {
          if (row.id === selectedKey) url.set(CLOSE_PANE);
        }}
        onStatusSaved={(item) => {
          setSaved(item);
        }}
        empty={noMatch}
      />
    );

  const isNew = open?.mode === 'new';
  let secondary = null;
  if (open?.mode === 'missing') {
    secondary = (
      <EmptyState
        title={`No work item ${open.ref} for this customer`}
        description="It may have been deleted, or it belongs to another customer."
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              closePane();
            }}
          >
            Close
          </Button>
        }
      />
    );
  } else if (open !== null) {
    secondary = (
      <WorkItemPane
        key={open.mode === 'item' ? open.item.id : `new:${open.kind}:${open.initiativeId ?? ''}`}
        open={newest(open)}
        tenant={tenant}
        me={me}
        choices={choices}
        functionalAreas={functionalAreas}
        allItems={allItems}
        onClose={closePane}
        onOpenItem={(displayNumber: string) => {
          setNewPane(null);
          url.set({ ...CLOSE_PANE, item: displayNumber }, { history: 'push' });
        }}
        onNew={(kind: WorkItemKind, initiative?: string) => {
          setNewPane({ mode: 'new', kind, initiativeId: initiative ?? null });
        }}
        onCreated={(item: WorkItem, createAnother: boolean) => {
          setFlash(item.id);
          if (createAnother) {
            // The pane starts a fresh one itself; the list takes the new row.
            router.refresh();
          } else {
            setCursor(item.id);
            setNewPane(null);
            url.set({ ...CLOSE_PANE, item: item.displayNumber });
          }
        }}
        onSaved={() => {
          router.refresh();
        }}
        onDeleted={() => {
          url.set(CLOSE_PANE);
        }}
      />
    );
  }

  return (
    <FittedPage className="min-h-[28rem] gap-3">
      <PageHeader
        sticky={false}
        title="Work items"
        actions={
          <div ref={headerActions} className="flex items-center gap-2">
            {proposals.count > 0 || proposals.dialogOpen ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-proposals-count=""
                onClick={proposals.open}
              >
                {`Proposed · ${String(proposals.count)}`}
              </Button>
            ) : null}
            <NewWorkItemMenu onNew={startNew} />
          </div>
        }
      />
      {list.customerTotal === 0 ? null : (
        <WorkItemsToolbar
          view={view}
          list={list}
          repositories={functionalAreas.repositories}
          products={filterProducts}
          allItems={allItems}
          onViewChange={changeView}
          onReset={reset}
          onSubmitSearch={submitSearch}
        />
      )}
      {shownCount < list.total ? (
        <Banner tone="warning" role="status" className="py-1.5 text-[13px]">
          {`Showing ${String(shownCount)} of ${String(list.total)}. Narrow the filters to see the rest.`}
        </Banner>
      ) : null}
      <div className={`${FILL_REMAINING} flex flex-col`} {...REGION_MARK}>
        <SplitView
          storageKey="work-items"
          separatorLabel="Resize the work item pane"
          className="min-h-0 flex-1 overflow-hidden rounded-lg border bg-card"
          primary={primary}
          secondary={isNew ? null : secondary}
        />
      </div>
      {/* A new work item opens in a dialog over the list, its Assist beside the form
          (`PaneAssistSplit`). */}
      {isNew ? (
        <Dialog
          open
          onClose={closePane}
          confirmClose={confirmLeave}
          title="New work item"
          size="full"
        >
          <div data-new-work-item="" className="-m-4 flex h-[calc(90vh-2.75rem)] min-h-0 flex-col">
            {secondary}
          </div>
        </Dialog>
      ) : null}
      {proposals.dialogOpen ? (
        <ProposalsDialog
          workspace={proposals}
          products={choices.products}
          onClose={closeProposals}
          onSelect={selectProposal}
          onFiled={openFiled}
        />
      ) : null}
    </FittedPage>
  );
}
