// The small line icons the pickers, chips and panes share: one 16×16 grid,
// a 1.4 stroke in `currentColor`, sized by the caller's class (13px by
// default). Decorative, so hidden from assistive tech — the control around an
// icon carries the name. Before this file each picker drew its own chevron.

import type { ComponentProps, ReactNode } from 'react';

import { cn } from '@/shared/lib/utils';

type IconProps = Readonly<Omit<ComponentProps<'svg'>, 'children'>>;

function Icon({ className, children, ...props }: IconProps & { readonly children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-slot="icon"
      className={cn('size-3.25 shrink-0', className)}
      {...props}
    >
      {children}
    </svg>
  );
}

export function ChevronDownIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m4.5 6.25 3.5 3.5 3.5-3.5" />
    </Icon>
  );
}

export function ChevronRightIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m6.25 4.5 3.5 3.5-3.5 3.5" />
    </Icon>
  );
}

export function ArrowLeftIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12.5 8h-9m4-4-4 4 4 4" />
    </Icon>
  );
}

export function PlusIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 3.5v9M3.5 8h9" />
    </Icon>
  );
}

export function XIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m4.5 4.5 7 7m0-7-7 7" />
    </Icon>
  );
}

export function CheckIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m3.5 8.25 3 3 6-6.5" />
    </Icon>
  );
}

export function SearchIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="7" cy="7" r="4.25" />
      <path d="m10.25 10.25 3.25 3.25" />
    </Icon>
  );
}

export function StarIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m8 2.6 1.65 3.35 3.7.55-2.68 2.6.63 3.68L8 11.05l-3.3 1.73.63-3.68L2.65 6.5l3.7-.55Z" />
    </Icon>
  );
}

export function LinkIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6.9 9.1a2.5 2.5 0 0 0 3.55 0l2-2A2.5 2.5 0 0 0 8.9 3.55l-.6.6" />
      <path d="M9.1 6.9a2.5 2.5 0 0 0-3.55 0l-2 2A2.5 2.5 0 0 0 7.1 12.45l.6-.6" />
    </Icon>
  );
}

export function MoreIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="3.5" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="12.5" cy="8" r="1" fill="currentColor" stroke="none" />
    </Icon>
  );
}

// ── A component's runtime role (high-level design, 7.3) ─────────────────────
// One per `ComponentKind`; `components/high-level-design/view-model.ts` maps
// kind → icon. Named for what they draw, so any other surface may use them.

/** A screen: `ui`. */
export function ScreenIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2.5" y="3" width="11" height="9.5" rx="1.5" />
      <path d="M2.5 6h11" />
    </Icon>
  );
}

/** Angle brackets, an entry point: `api`. */
export function EndpointIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5.75 4.5 2.5 8l3.25 3.5M10.25 4.5 13.5 8l-3.25 3.5" />
    </Icon>
  );
}

/** A gear, logic that decides: `service`. */
export function GearIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="2.25" />
      <path d="M8 2.5v1.75M8 11.75v1.75M2.5 8h1.75M11.75 8h1.75M4.1 4.1l1.25 1.25M10.65 10.65l1.25 1.25M4.1 11.9l1.25-1.25M10.65 5.35l1.25-1.25" />
    </Icon>
  );
}

/** A cylinder, where data is kept: `store`. */
export function DatabaseIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <ellipse cx="8" cy="4.25" rx="4.5" ry="1.75" />
      <path d="M3.5 4.25v7.5c0 .97 2 1.75 4.5 1.75s4.5-.78 4.5-1.75v-7.5M3.5 8c0 .97 2 1.75 4.5 1.75s4.5-.78 4.5-1.75" />
    </Icon>
  );
}

/** A turning arrow, work that runs on its own: `worker`. */
export function CycleIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M13 8a5 5 0 1 1-1.46-3.54" />
      <path d="M12.5 2.75v2.5H10" />
    </Icon>
  );
}

/** A box with an arrow leaving it, the edge to outside: `integration`. */
export function ExternalIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9.5 2.75h3.75V6.5M13.25 2.75 7.75 8.25" />
      <path d="M11.5 9.5v2.75a1 1 0 0 1-1 1h-6.75a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1H6.5" />
    </Icon>
  );
}

/** Two sliders, settings that shape the rest: `config`. */
export function SlidersIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.5 4.5h3.5m3 0h4.5M2.5 11.5h6.5m3 0h1.5" />
      <circle cx="7.5" cy="4.5" r="1.5" />
      <circle cx="10.5" cy="11.5" r="1.5" />
    </Icon>
  );
}
