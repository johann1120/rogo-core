// The mark of a Bug's severity (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2): four rising bars, as many filled as the level is high — one for
// Low, four for Critical (`SEVERITY[s].bars`). The count of filled bars says
// the level; the colour (`SEVERITY[s].mark`) only repeats it.
//
// Decorative (`aria-hidden`) unless `labelled`, as `KindIcon`.

import type { Severity } from '@rogo/api-schemas';
import type { ComponentProps } from 'react';

import { SEVERITY } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

const BARS = [0, 1, 2, 3] as const;

function SeverityMark({
  severity,
  size = 14,
  labelled = false,
  className,
}: {
  readonly severity: Severity;
  /** In px, width and height. */
  readonly size?: number | undefined;
  /** Name the image ("High severity"); otherwise it is hidden from assistive tech. */
  readonly labelled?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  const { label, bars, mark } = SEVERITY[severity];
  const name = `${label} severity`;
  const svg = {
    viewBox: '0 0 16 16',
    width: size,
    height: size,
    'data-severity': severity,
    className: cn('block shrink-0', mark, className),
  } satisfies ComponentProps<'svg'> & { 'data-severity': string };
  const shape = BARS.map((bar) => (
    <rect
      key={bar}
      x={1.5 + bar * 3.5}
      y={10 - bar * 3}
      width={2.5}
      height={3 + bar * 3}
      rx={0.6}
      data-filled={bar < bars}
      className={bar < bars ? 'fill-current' : 'fill-muted-foreground/25'}
    />
  ));
  if (labelled) {
    return (
      <svg {...svg} role="img" aria-label={name}>
        <title>{name}</title>
        {shape}
      </svg>
    );
  }
  return (
    <svg {...svg} aria-hidden="true">
      {shape}
    </svg>
  );
}

export { SeverityMark };
