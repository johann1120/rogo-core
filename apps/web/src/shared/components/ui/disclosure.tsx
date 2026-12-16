import type { ComponentProps, ReactNode, SyntheticEvent } from 'react';

import { cn } from '@/shared/lib/utils';

// The one `<details>`/`<summary>` pair under apps/web (lint-enforced,
// `no-restricted-syntax` in eslint.config.js). Native disclosure: keyboard,
// screen readers and reduced motion for free. Uncontrolled by default — pass
// `open` + `onToggle` only for the one place that must remember state across
// a re-render (the plan-progress phase card).
function Disclosure({
  summary,
  summaryClassName,
  className,
  open,
  onToggle,
  children,
  ...props
}: {
  readonly summary: ReactNode;
  readonly summaryClassName?: string;
  readonly open?: boolean;
  readonly onToggle?: (open: boolean) => void;
  readonly children: ReactNode;
} & Omit<ComponentProps<'details'>, 'open' | 'onToggle' | 'children'>) {
  // Chromium fires a native `toggle` event the moment a `<details>` is
  // created (or hydrated) already carrying the `open` attribute — with no
  // click involved. A CONTROLLED disclosure sets that attribute itself from
  // `open`, so on mount (or after any re-render restates the same value) the
  // event reports exactly the value already in force: `currentTarget.open`
  // equals the `open` prop we just rendered. A real click always reports the
  // OPPOSITE of the currently-controlled value (the browser flips the DOM
  // before React re-renders) — that's the only case forwarded upward. Without
  // this guard a disclosure whose fold state was restored `open` from
  // persisted state fires its `onToggle` the instant it mounts, before anyone
  // has touched anything.
  const handleToggle =
    onToggle === undefined
      ? undefined
      : (event: SyntheticEvent<HTMLDetailsElement>) => {
          const next = event.currentTarget.open;
          if (open !== undefined && next === open) return;
          onToggle(next);
        };
  return (
    <details
      data-slot="disclosure"
      className={className}
      onToggle={handleToggle}
      {...(open !== undefined && { open })}
      {...props}
    >
      <summary data-slot="disclosure-summary" className={cn('cursor-pointer', summaryClassName)}>
        {summary}
      </summary>
      {children}
    </details>
  );
}

export { Disclosure };
