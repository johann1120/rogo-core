'use client';
import Link from 'next/link';
import { useRef, useState } from 'react';
import {
  DispatcherSection,
  type DispatcherSectionProps,
  narrowReport,
} from '@/dispatch/components/DispatcherSection';
import { DispatchIcon } from '@/dispatch/components/DispatchIcons';
import type { FlightMode } from '@/dispatch/lib/flightFilters';
import { PageMenu } from '@/shared/components/layout/PageMenu';
import { Button } from '@/shared/components/ui/button';
import { Popover } from '@/shared/components/ui/popover';
import { SegmentedControl } from '@/shared/components/ui/segmented-control';
import { cn } from '@/shared/lib/utils';

export function DeliveryMenu({
  mode,
  onMode,
  ...dispatcher
}: DispatcherSectionProps & {
  readonly mode: FlightMode;
  readonly onMode: (mode: FlightMode) => void;
}) {
  const [open, setOpen] = useState(false),
    anchor = useRef<HTMLButtonElement>(null);
  const findings = dispatcher.report === null ? null : narrowReport(dispatcher.report, () => true);
  const count =
    findings === null
      ? 0
      : findings.next.length + findings.outOfDate.length + findings.overlaps.length;
  // Off is every customer's default, and then nothing is released or started on its own: the
  // button says so rather than leaving it to the popover's switch.
  const off = dispatcher.report !== null && !dispatcher.report.acts;
  return (
    <PageMenu>
      <Button asChild size="sm">
        <Link href="/change-requests/new">Create work</Link>
      </Button>
      <SegmentedControl
        aria-label="Delivery view"
        options={[
          { value: 'pipeline', label: 'Pipeline' },
          { value: 'areas', label: 'Functional areas' },
        ]}
        value={mode}
        onValueChange={onMode}
      />
      <Button
        ref={anchor}
        variant="ghost"
        size="sm"
        className={cn('relative h-8 p-0', off ? 'gap-1.5 px-2' : 'w-8')}
        aria-label={`Dispatcher findings, ${String(count)}${off ? ', switched off' : ''}`}
        title={
          off
            ? 'The Dispatcher is off: it starts and releases nothing on its own. Open to switch it on.'
            : 'Dispatcher findings'
        }
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        <DispatchIcon className={cn('size-4', off && 'text-warning')} />
        {off ? (
          <span data-testid="dispatcher-off" className="text-xs font-semibold text-warning">
            Dispatcher off
          </span>
        ) : null}
        {count === 0 ? null : (
          <span
            aria-hidden="true"
            data-testid="dispatcher-count"
            className="absolute -right-1 -top-1 inline-grid h-4 min-w-4 place-items-center rounded-full bg-destructive px-1 text-[10px] font-bold leading-none text-destructive-foreground tabular-nums"
          >
            {count}
          </span>
        )}
      </Button>
      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={anchor}
        align="end"
        width={720}
        className="max-h-[80dvh] overflow-auto"
      >
        <DispatcherSection
          {...dispatcher}
          onOpen={(id) => {
            setOpen(false);
            dispatcher.onOpen?.(id);
          }}
        />
      </Popover>
    </PageMenu>
  );
}
