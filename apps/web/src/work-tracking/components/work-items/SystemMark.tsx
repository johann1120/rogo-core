// A system's mark (_plans/initiatives-and-epics/detailed-design-stage4.md, 11): a machine that
// files work items with its own Auth0 client — a postmortem tool, an alert. `SystemIcon` is its
// glyph, a small unit with an antenna, drawn in `currentColor` on the same 16×16 grid as
// `KindIcon`; `SystemMark` is the chip beside a work item's title in the list, the system's name
// with the glyph, ink and muted: who filed it is a fact, not something waiting for anyone.

import type { ComponentProps } from 'react';

import { cn } from '@/shared/lib/utils';

export function SystemIcon({
  className,
  ...props
}: Readonly<Omit<ComponentProps<'svg'>, 'children'>>) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-slot="system-icon"
      className={cn('size-3.5 shrink-0', className)}
      {...props}
    >
      <rect x="2.75" y="4.25" width="10.5" height="8" rx="1.75" />
      <path d="M6.25 7.5v1.5M9.75 7.5v1.5M8 1.75v2.5" />
    </svg>
  );
}

/** "Postmortems" with the system glyph; read as "Created by Postmortems, a system". */
export function SystemMark({
  name,
  className,
}: {
  readonly name: string;
  readonly className?: string;
}) {
  return (
    <span
      data-slot="system-mark"
      title={`Created by ${name}, a system`}
      className={cn(
        'inline-flex h-5 min-w-0 shrink-0 items-center gap-1 whitespace-nowrap rounded-sm border px-1.5 text-[11px] text-muted-foreground',
        className,
      )}
    >
      <SystemIcon className="size-2.75" />
      <span className="sr-only">Created by </span>
      <span className="max-w-40 truncate">{name}</span>
      <span className="sr-only">, a system</span>
    </span>
  );
}
