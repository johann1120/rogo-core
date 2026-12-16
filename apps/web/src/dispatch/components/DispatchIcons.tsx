// The Dispatcher's line icons (_plans/initiatives-and-epics/detailed-design-stage4-ui.html): what
// landed (out of date), two circles meeting (overlaps), held (waits for started work it overlaps,
// _plans/functional-areas/functional-area-hierarchy.md, Phase 5), the Dispatcher itself, what runs
// next and intake. The same 16×16 grid and 1.4 stroke in `currentColor` as `components/ui/icons.tsx`, sized
// by the caller's class. Decorative: the words or the control around one carry the name.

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

/** Something landed on main under it: out of date. */
export function LandedIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 2.25v7" />
      <path d="m5 6.5 3 3 3-3" />
      <path d="M3 12.75h10" />
    </Icon>
  );
}

/** Two pieces of open work in one functional area. */
export function OverlapIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="6" cy="8" r="3.6" />
      <circle cx="10" cy="8" r="3.6" />
    </Icon>
  );
}

/** Held: it waits for started work it overlaps. */
export function HeldIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M6.5 5.75v4.5" />
      <path d="M9.5 5.75v4.5" />
    </Icon>
  );
}

/** The Dispatcher: work routed on. */
export function DispatchIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.75 12.5h3a2 2 0 0 0 2-2v-5a2 2 0 0 1 2-2h3.5" />
      <path d="m11.25 1.75 1.75 1.75-1.75 1.75" />
      <path d="M7.75 9.25h5.5" />
      <path d="m11.25 7.5 1.75 1.75L11.25 11" />
    </Icon>
  );
}

/** What runs next. */
export function NextIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="5.75" />
      <path d="m7 5.25 2.75 2.75L7 10.75" />
    </Icon>
  );
}

/** Intake: a work item shaped into change requests. */
export function IntakeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.5 3.25h11l-4.25 5.1v3.9l-2.5 1.5V8.35Z" />
    </Icon>
  );
}
