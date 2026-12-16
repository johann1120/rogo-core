// The Dashboard's fold for a finding's or an item's detail: a small "Details" toggle, closed, with
// what a person reads only when they ask — the full text of a why cut short, what it waits for, a
// judgement's reason. The column and the Dispatcher's section stay one glance tall per item.

import type { ReactNode } from 'react';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { ChevronRightIcon } from '@/shared/components/ui/icons';
import { cn } from '@/shared/lib/utils';

/** A why longer than this is cut on the item and said in full under Details. */
export const LONG_WHY = 140;

export function isLongWhy(why: string): boolean {
  return why.length > LONG_WHY;
}

export function Details({
  label = 'Details',
  className,
  slot = 'dispatch-details',
  children,
}: {
  readonly label?: ReactNode;
  readonly className?: string;
  readonly slot?: string;
  readonly children: ReactNode;
}) {
  return (
    <Disclosure
      data-slot={slot}
      className={cn('group/details relative z-[1] text-xs leading-[1.1rem]', className)}
      summaryClassName="flex w-fit list-none items-center gap-1 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden"
      summary={
        <>
          <ChevronRightIcon className="size-3 transition-transform group-open/details:rotate-90 motion-reduce:transition-none" />
          {label}
        </>
      }
    >
      <div className="mt-0.5 flex flex-col gap-0.5">{children}</div>
    </Disclosure>
  );
}
