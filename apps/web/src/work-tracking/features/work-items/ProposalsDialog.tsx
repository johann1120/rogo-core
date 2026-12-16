'use client';

// The proposals dialog (CR-9): the work items Systems — and people, from their editors — asked a
// person to file, opened from the Work items header's count the way New opens, over the page.
// Nearly the whole screen, its body as tall as New's:
//
// - a `SplitView` of the list and the selected proposal's detail; its width is remembered under
//   its own key (`work-item-proposals`), so resizing it never resizes the Work items pane
// - the list: Show / Hide declined, then a listbox of short rows; ↑/↓, Home and End move the
//   selection (one Tab stop, the selected option), a click or Enter shows its detail
// - the detail: the selected proposal (`ProposalDetail`), or that it is loading, failed to load,
//   or is not this customer's
// - below 920px one pane at a time: the detail, with All proposals back to the list
//
// It reads nothing itself: everything is the page's workspace (`useProposals`).

import type { ChoiceProduct } from '@rogo/api-schemas';
import { type KeyboardEvent, useEffect, useRef } from 'react';

import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Dialog } from '@/shared/components/ui/dialog';
import { SplitView } from '@/shared/components/ui/split-view';

import { type OnFiled, ProposalDetail } from './ProposalDetail';
import { ProposalListRow } from './ProposalListRow';
import type { Proposals } from './useProposals';

const STEP_KEYS = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End']);

function ListPane({
  workspace,
  onSelect,
}: {
  readonly workspace: Proposals;
  readonly onSelect: (id: string, options?: { keepList?: boolean }) => void;
}) {
  const { rows, selectedId } = workspace;
  const listRef = useRef<HTMLDivElement>(null);
  // The selection the arrow keys moved: focused and brought into view once rendered.
  const stepped = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `selectedId` is the trigger — the option the keys moved to is focused once it renders selected
  useEffect(() => {
    if (!stepped.current) return;
    stepped.current = false;
    const option = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    option?.focus();
    option?.scrollIntoView({ block: 'nearest' });
  }, [selectedId]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!STEP_KEYS.has(event.key) || rows.length === 0) return;
    const at = rows.findIndex((row) => row.id === selectedId);
    const index = new Map([
      ['ArrowDown', at === -1 ? 0 : Math.min(rows.length - 1, at + 1)],
      ['ArrowUp', at === -1 ? 0 : Math.max(0, at - 1)],
      ['Home', 0],
      ['End', rows.length - 1],
    ]).get(event.key);
    const next = index === undefined ? undefined : rows.at(index);
    if (next === undefined) return;
    event.preventDefault();
    if (next.id === selectedId) return;
    stepped.current = true;
    onSelect(next.id, { keepList: true });
  };

  const noneOpen = !rows.some((row) => row.status !== 'declined');
  const focusableId = rows.some((row) => row.id === selectedId) ? selectedId : rows[0]?.id;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <span className="text-xs text-muted-foreground">Nothing is filed until you accept.</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="ml-auto h-6 px-2 text-xs"
          onClick={() => {
            workspace.showDeclined(!workspace.declinedShown);
          }}
        >
          {workspace.declinedShown ? 'Hide declined' : 'Show declined'}
        </Button>
      </div>
      {workspace.failed.open || workspace.failed.declined ? (
        <Banner tone="warning" role="status" className="m-2 flex items-center gap-2 py-1 text-xs">
          <span>
            {workspace.failed.open
              ? 'The proposals could not be read.'
              : 'The declined proposals could not be read.'}
          </span>
          <Button
            type="button"
            variant="link"
            className="h-auto p-0 text-xs"
            onClick={() => {
              workspace.retry(workspace.failed.open ? 'open' : 'declined');
            }}
          >
            Retry
          </Button>
        </Banner>
      ) : null}
      {workspace.loading ? (
        <p className="px-3 py-4 text-[13px] text-muted-foreground">Reading the proposals…</p>
      ) : null}
      {!workspace.loading && noneOpen ? (
        <p className="px-3 py-4 text-[13px] text-muted-foreground">No open proposals.</p>
      ) : null}
      {/* The options take focus themselves: one Tab stop, the selected option (roving tabindex). */}
      {rows.length === 0 ? null : (
        // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- as above
        <div
          ref={listRef}
          role="listbox"
          aria-label="Proposals"
          className="divide-y"
          onKeyDown={onKeyDown}
        >
          {rows.map((proposal) => (
            <ProposalListRow
              key={proposal.id}
              proposal={proposal}
              selected={proposal.id === selectedId}
              focusable={proposal.id === focusableId}
              onSelect={() => {
                onSelect(proposal.id);
              }}
            />
          ))}
        </div>
      )}
      {workspace.noneDeclined ? (
        <p className="px-3 py-4 text-[13px] text-muted-foreground">Nothing was declined.</p>
      ) : null}
    </div>
  );
}

function DetailPane({
  workspace,
  products,
  onFiled,
}: {
  readonly workspace: Proposals;
  readonly products: readonly ChoiceProduct[];
  readonly onFiled: OnFiled;
}) {
  const selected = workspace.selected;
  if (selected === null) return null;
  if (selected.proposal !== null) {
    return (
      <ProposalDetail
        key={selected.id}
        proposal={selected.proposal}
        products={products}
        workspace={workspace}
        onFiled={onFiled}
      />
    );
  }
  const back = (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="hidden self-start @max-[920px]/split:inline-flex"
      onClick={workspace.showList}
    >
      All proposals
    </Button>
  );
  if (selected.state === 'missing') {
    return (
      <div className="flex flex-col gap-2 p-4">
        {back}
        <Banner tone="warning" role="status" className="py-1.5 text-[13px]">
          {`No proposal ${selected.id} for this customer. It may be another customer’s.`}
        </Banner>
      </div>
    );
  }
  if (selected.state === 'failed') {
    return (
      <div className="flex flex-col items-start gap-2 p-4 text-[13px]">
        {back}
        <span role="status">The proposal could not be read.</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            workspace.retry('selected');
          }}
        >
          Retry
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 p-4 text-[13px] text-muted-foreground">
      {back}
      <span>Reading the proposal…</span>
    </div>
  );
}

export function ProposalsDialog({
  workspace,
  products,
  onClose,
  onSelect,
  onFiled,
}: {
  readonly workspace: Proposals;
  readonly products: readonly ChoiceProduct[];
  // The dialog closed itself (× or Esc).
  readonly onClose: () => void;
  readonly onSelect: (id: string, options?: { keepList?: boolean }) => void;
  readonly onFiled: OnFiled;
}) {
  const showDetail = workspace.selectedId !== null && !workspace.listShown;
  return (
    <Dialog open onClose={onClose} title="Proposed" size="full">
      <div data-proposals="" className="-m-4 flex h-[calc(90vh-2.75rem)] min-h-0 flex-col">
        <SplitView
          storageKey="work-item-proposals"
          separatorLabel="Resize the proposal detail"
          className="min-h-0 flex-1"
          primary={<ListPane workspace={workspace} onSelect={onSelect} />}
          secondary={
            showDetail ? (
              <DetailPane workspace={workspace} products={products} onFiled={onFiled} />
            ) : null
          }
        />
      </div>
    </Dialog>
  );
}
