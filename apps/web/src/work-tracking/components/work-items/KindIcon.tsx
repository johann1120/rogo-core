// The mark of a work item's kind (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2): one shape per kind — a target for an Initiative, stacked layers for
// an Epic, a speech bubble for a Request, a bug, a wrench for Tech debt — drawn
// in `currentColor`, so the shape says the kind and colour never has to.
//
// Decorative (`aria-hidden`) unless `labelled`: beside words that already name
// the kind it would only be said twice; on its own it is an image named by the
// kind's label, with the same label as its hover title.

import type { WorkItemKind } from '@rogo/api-schemas';
import type { ComponentProps } from 'react';

import { WORK_ITEM_KIND } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

function KindShape({ kind }: { readonly kind: WorkItemKind }) {
  switch (kind) {
    case 'initiative': {
      return (
        <>
          <circle cx="8" cy="8" r="5.75" />
          <circle cx="8" cy="8" r="2.75" />
          <circle cx="8" cy="8" r="0.75" fill="currentColor" stroke="none" />
        </>
      );
    }
    case 'epic': {
      return (
        <>
          <path d="M8 2.25 13.75 5.1 8 7.95 2.25 5.1Z" />
          <path d="m2.25 8.1 5.75 2.85 5.75-2.85" />
          <path d="m2.25 10.9 5.75 2.85 5.75-2.85" />
        </>
      );
    }
    case 'request': {
      return (
        <path d="M3.25 2.75h9.5a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H7.6l-2.85 2.3v-2.3h-1.5a1 1 0 0 1-1-1v-6.5a1 1 0 0 1 1-1Z" />
      );
    }
    case 'bug': {
      return (
        <>
          <rect x="4.9" y="4.6" width="6.2" height="9" rx="3.1" />
          <path d="M8 7.6v6M4.9 8.6H2.6M11.1 8.6h2.3M5 11.4H3.1M11 11.4h1.9M6.2 4.9 5 2.9M9.8 4.9 11 2.9" />
        </>
      );
    }
    case 'tech_debt': {
      return (
        <path d="M10.3 2.3a3.2 3.2 0 0 0-2.95 4.45L2.7 11.4a1.35 1.35 0 0 0 1.9 1.9l4.65-4.65a3.2 3.2 0 0 0 4.45-2.95l-1.85 1.85-1.9-.5-.5-1.9Z" />
      );
    }
  }
}

function KindIcon({
  kind,
  size = 15,
  labelled = false,
  className,
}: {
  readonly kind: WorkItemKind;
  /** In px, width and height. */
  readonly size?: number | undefined;
  /** Name the image by the kind's label; otherwise it is hidden from assistive tech. */
  readonly labelled?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  const label = WORK_ITEM_KIND[kind].label;
  const svg = {
    viewBox: '0 0 16 16',
    width: size,
    height: size,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.4,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'data-kind': kind,
    className: cn('block shrink-0 text-muted-foreground', className),
  } satisfies ComponentProps<'svg'> & { 'data-kind': string };
  if (labelled) {
    return (
      <svg {...svg} role="img" aria-label={label}>
        <title>{label}</title>
        <KindShape kind={kind} />
      </svg>
    );
  }
  return (
    <svg {...svg} aria-hidden="true">
      <KindShape kind={kind} />
    </svg>
  );
}

export { KindIcon };
