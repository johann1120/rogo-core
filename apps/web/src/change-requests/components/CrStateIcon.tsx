// The mark of a change request's state (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4d): a dashed ring for a draft, a half-filled ring while it runs, a
// filled disc with a check once completed, a disc with a cross when it ended
// without that (failed, cancelled), a disc with a bar when it waits on
// someone (blocked, paused). The shape says the state; the colour
// (`CR_STATE[s].mark`, drawn through `currentColor`) only repeats it.
//
// Decorative (`aria-hidden`) unless `labelled`, as `StatusIcon`.

import type { CrStatus } from '@rogo/api-schemas';
import type { ComponentProps } from 'react';

import { CR_STATE, type CrStateShape } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

function StateShape({ shape }: { readonly shape: CrStateShape }) {
  switch (shape) {
    case 'waiting': {
      return (
        <circle
          cx="8"
          cy="8"
          r="5.5"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeDasharray="2.3 1.7"
        />
      );
    }
    case 'running': {
      return (
        <>
          <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth={1.5} />
          <path d="M8 4.6a3.4 3.4 0 0 1 0 6.8Z" fill="currentColor" />
        </>
      );
    }
    case 'completed': {
      return (
        <>
          <circle cx="8" cy="8" r="6.3" fill="currentColor" />
          <path
            d="m5.4 8.2 1.8 1.8 3.4-3.7"
            fill="none"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            className="stroke-card"
          />
        </>
      );
    }
    case 'ended': {
      return (
        <>
          <circle cx="8" cy="8" r="6.3" fill="currentColor" />
          <path
            d="m5.9 5.9 4.2 4.2m0-4.2-4.2 4.2"
            fill="none"
            strokeWidth={1.6}
            strokeLinecap="round"
            className="stroke-card"
          />
        </>
      );
    }
    case 'stopped': {
      return (
        <>
          <circle cx="8" cy="8" r="6.3" fill="currentColor" />
          <path
            d="M8 4.8v3.6"
            fill="none"
            strokeWidth={1.7}
            strokeLinecap="round"
            className="stroke-card"
          />
          <circle cx="8" cy="10.9" r="0.95" className="fill-card" />
        </>
      );
    }
  }
}

function CrStateIcon({
  status,
  size = 14,
  labelled = false,
  className,
}: {
  readonly status: CrStatus;
  /** In px, width and height. */
  readonly size?: number | undefined;
  /** Name the image by the state's label; otherwise it is hidden from assistive tech. */
  readonly labelled?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  const { label, shape, mark } = CR_STATE[status];
  const svg = {
    viewBox: '0 0 16 16',
    width: size,
    height: size,
    'data-state': status,
    className: cn('block shrink-0', mark, className),
  } satisfies ComponentProps<'svg'> & { 'data-state': string };
  if (labelled) {
    return (
      <svg {...svg} role="img" aria-label={label}>
        <title>{label}</title>
        <StateShape shape={shape} />
      </svg>
    );
  }
  return (
    <svg {...svg} aria-hidden="true">
      <StateShape shape={shape} />
    </svg>
  );
}

export { CrStateIcon };
