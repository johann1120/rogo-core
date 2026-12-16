'use client';

// The status control (_plans/initiatives-and-epics/detailed-design-stage1.md,
// decision 4 and chunk 2, "Canceled asks why"): a row's (`compact`) or the
// pane's. One `Popover`, three steps inside it:
//
//   1. the four statuses, a `Menu`; Canceled says it asks why
//   2. "Why is it canceled?": Won't do, Duplicate…, and — for a Bug alone —
//      Can't reproduce; Back returns to the statuses
//   3. after Duplicate…, "Which work item covers it?": a `Combobox` over the
//      other work items that are not canceled themselves
//
// Nothing is reported until the last choice of a path is made, so picking
// Canceled and then closing the panel changes nothing. Canceling does not
// cancel a work item's change requests: the reason step names those still
// running (`stillRunning`, stage 2 chunk 4d). Every opening starts at
// the statuses. The full trigger says why a canceled work item ended —
// "(won't do)", or "duplicate of" and the one that survives.

import type {
  CancelReason,
  WorkItemKind,
  WorkItemRef as WorkItemRefData,
  WorkItemStatus,
} from '@rogo/api-schemas';
import { useRef, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Combobox } from '@/shared/components/ui/combobox';
import { ChevronDownIcon } from '@/shared/components/ui/icons';
import { Menu, type MenuEntry } from '@/shared/components/ui/menu';
import { Popover } from '@/shared/components/ui/popover';
import { CANCEL_REASON, WORK_ITEM_STATUS, WORK_ITEM_STATUS_ORDER } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { StatusIcon } from './StatusIcon';
import { workItemOption } from './WorkItemPicker';
import { WorkItemRef } from './WorkItemRef';

/** A status and why it ended: the reason and the duplicate's target only when canceled. */
export interface StatusValue {
  readonly status: WorkItemStatus;
  readonly cancelReason: CancelReason | null;
  readonly duplicateOfId: string | null;
}

type Step = 'status' | 'reason' | 'duplicate';

const BACK = 'back';

// A row's trigger reads as text; the pane's is a property value, as the other pickers.
const COMPACT_TRIGGER =
  '-ml-1.5 h-6.5 gap-1.5 px-1.5 text-[13px] font-normal hover:text-foreground';
const FULL_TRIGGER = '-ml-2';
const DUPLICATE_HEADING = 'Which work item covers it?';

// The reasons a kind can be canceled for: Can't reproduce is a Bug's alone.
function reasonsFor(kind: WorkItemKind): CancelReason[] {
  return kind === 'bug' ? ['wont_do', 'duplicate', 'cannot_reproduce'] : ['wont_do', 'duplicate'];
}

function isCancelReason(id: string): id is CancelReason {
  return id === 'wont_do' || id === 'duplicate' || id === 'cannot_reproduce';
}

function isStatus(id: string): id is WorkItemStatus {
  return (WORK_ITEM_STATUS_ORDER as readonly string[]).includes(id);
}

function statusItems(value: StatusValue): MenuEntry[] {
  return WORK_ITEM_STATUS_ORDER.map((status) => ({
    id: status,
    // eslint-disable-next-line security/detect-object-injection -- closed literal map
    label: WORK_ITEM_STATUS[status].label,
    icon: <StatusIcon status={status} />,
    checked: value.status === status,
    ...(status === 'canceled' ? { description: 'Closed without doing it; asks why' } : {}),
  }));
}

function reasonItems(kind: WorkItemKind, value: StatusValue): MenuEntry[] {
  return [
    { kind: 'heading', id: 'why', label: 'Why is it canceled?' },
    ...reasonsFor(kind).map((reason) => {
      // eslint-disable-next-line security/detect-object-injection -- closed literal map
      const { label, description } = CANCEL_REASON[reason];
      return {
        id: reason,
        label: reason === 'duplicate' ? `${label}…` : label,
        description,
        checked: value.status === 'canceled' && value.cancelReason === reason,
      };
    }),
    { kind: 'separator', id: 'sep' },
    { id: BACK, label: 'Back' },
  ];
}

// "won't do", "can't reproduce"; a duplicate is said with its target instead.
function reasonWords(value: StatusValue): string | null {
  if (value.status !== 'canceled' || value.cancelReason === null) return null;
  return CANCEL_REASON[value.cancelReason].label.toLowerCase();
}

// The row trigger's hover title: the status, and why it ended.
function hoverTitleOf(value: StatusValue, target: WorkItemRefData | undefined): string {
  const label = WORK_ITEM_STATUS[value.status].label;
  if (value.status === 'canceled' && value.cancelReason === 'duplicate') {
    return `${label}: duplicate of ${target?.displayNumber ?? 'a deleted work item'}`;
  }
  const why = reasonWords(value);
  return why === null ? 'Change status' : `${label}: ${why}`;
}

// What the panel shows at each step. Each step's content is keyed by the step,
// so it mounts afresh and takes focus (a `Menu` focuses its item on mount).
function StatusSteps({
  step,
  kind,
  value,
  candidates,
  stillRunning,
  onStep,
  onCommit,
}: {
  readonly step: Step;
  readonly stillRunning: readonly string[];
  readonly kind: WorkItemKind;
  readonly value: StatusValue;
  readonly candidates: readonly WorkItemRefData[];
  readonly onStep: (step: Step) => void;
  readonly onCommit: (value: StatusValue) => void;
}) {
  if (step === 'status') {
    return (
      <Menu
        key="status"
        aria-label="Status"
        items={statusItems(value)}
        onSelect={(picked) => {
          if (picked === 'canceled') onStep('reason');
          else if (isStatus(picked)) {
            onCommit({ status: picked, cancelReason: null, duplicateOfId: null });
          }
        }}
      />
    );
  }
  if (step === 'reason') {
    return (
      <div key="reason" className="flex flex-col">
        <StillRunning numbers={stillRunning} />
        <Menu
          aria-label="Why is it canceled?"
          items={reasonItems(kind, value)}
          onSelect={(picked) => {
            if (picked === BACK) onStep('status');
            else if (picked === 'duplicate') onStep('duplicate');
            else if (isCancelReason(picked)) {
              onCommit({ status: 'canceled', cancelReason: picked, duplicateOfId: null });
            }
          }}
        />
      </div>
    );
  }
  return (
    <div key="duplicate" className="flex flex-col">
      <div className="flex items-center gap-1 px-2.5 pt-2 pb-1.5 text-xs font-semibold text-muted-foreground">
        <span className="flex-1">{DUPLICATE_HEADING}</span>
        <Button
          type="button"
          variant="ghost"
          className="h-auto px-1.5 py-0.5 text-xs font-normal"
          onClick={() => {
            onStep('reason');
          }}
        >
          Back
        </Button>
      </div>
      <Combobox
        options={candidates.map((item) => workItemOption(item))}
        value={value.cancelReason === 'duplicate' ? value.duplicateOfId : null}
        label={DUPLICATE_HEADING}
        placeholder="Search by number or title"
        emptyText="No other open work item."
        footer="It stays in the list, closed, pointing at the one that survives."
        onValueChange={(picked) => {
          onCommit({ status: 'canceled', cancelReason: 'duplicate', duplicateOfId: picked });
        }}
      />
    </div>
  );
}

// The reason step's note: canceling leaves the work item's change requests running.
function StillRunning({ numbers }: { readonly numbers: readonly string[] }) {
  if (numbers.length === 0) return null;
  return (
    <p className="border-b px-2.5 py-2 text-xs text-muted-foreground">
      {`Canceling does not stop its change requests: ${numbers.join(', ')} ${numbers.length === 1 ? 'goes' : 'go'} on.`}
    </p>
  );
}

function StatusPicker({
  kind,
  value,
  onChange,
  items = [],
  selfId,
  compact = false,
  id,
  invalid = false,
  onOpenItem,
  stillRunning = [],
  'aria-label': ariaLabel,
}: {
  /** Decides whether Can't reproduce is offered (a Bug's alone). */
  readonly kind: WorkItemKind;
  readonly value: StatusValue;
  readonly onChange: (value: StatusValue) => void;
  /** The customer's work items: the duplicate's choices, and its name in the trigger. */
  readonly items?: readonly WorkItemRefData[] | undefined;
  /** This work item's id, never offered as its own duplicate. */
  readonly selfId?: string | undefined;
  /** A row's control: the mark and the label, no reason beside it. */
  readonly compact?: boolean | undefined;
  /** The trigger's id, for the `Label` that names it. */
  readonly id?: string | undefined;
  readonly invalid?: boolean | undefined;
  /** Open the duplicate's target (the pane), from the full trigger's reference. */
  readonly onOpenItem?: ((id: string) => void) | undefined;
  /** Its change requests not closed, by number: canceling leaves them running. */
  readonly stillRunning?: readonly string[] | undefined;
  readonly 'aria-label'?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>('status');
  const triggerRef = useRef<HTMLButtonElement>(null);

  const statusLabel = WORK_ITEM_STATUS[value.status].label;
  const why = reasonWords(value);
  const isDuplicate = value.status === 'canceled' && value.cancelReason === 'duplicate';
  const target = isDuplicate ? items.find((item) => item.id === value.duplicateOfId) : undefined;
  const compactClass = cn(
    COMPACT_TRIGGER,
    value.status === 'in_progress' ? 'text-foreground' : 'text-muted-foreground',
  );

  return (
    <span
      data-slot="status-picker"
      className={cn(
        'inline-flex min-w-0 flex-wrap items-center gap-2',
        compact ? undefined : 'min-h-7.5',
      )}
    >
      <Button
        ref={triggerRef}
        id={id}
        type="button"
        variant={compact ? 'ghost' : 'pick'}
        size={compact ? 'default' : 'pick'}
        title={compact ? hoverTitleOf(value, target) : undefined}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-invalid={invalid ? true : undefined}
        className={compact ? compactClass : FULL_TRIGGER}
        onClick={() => {
          // Every opening starts at the statuses.
          setStep('status');
          setOpen((was) => !was);
        }}
      >
        <StatusIcon status={value.status} />
        <span>{statusLabel}</span>
        {!compact && why !== null && !isDuplicate ? (
          <span className="text-muted-foreground">({why})</span>
        ) : null}
        {compact ? null : <ChevronDownIcon className="text-muted-foreground" />}
      </Button>
      {!compact && isDuplicate ? (
        <span className="inline-flex min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground">
          duplicate of <WorkItemRef item={target} onOpen={onOpenItem} className="text-foreground" />
        </span>
      ) : null}
      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        width={step === 'duplicate' ? 380 : 252}
      >
        <StatusSteps
          stillRunning={stillRunning}
          step={step}
          kind={kind}
          value={value}
          candidates={items.filter((item) => item.id !== selfId && item.status !== 'canceled')}
          onStep={setStep}
          onCommit={(next) => {
            onChange(next);
            setOpen(false);
          }}
        />
      </Popover>
    </span>
  );
}

export { StatusPicker };
