// The mark of a work item's status (_plans/initiatives-and-epics/detailed-design-stage1.md,
// decision 4): a dashed ring for To Do, a half-filled ring for In Progress, a
// filled disc with a check for Done, a filled disc with a × for Canceled. The
// shape says the status; the colour (`WORK_ITEM_STATUS[s].mark`, drawn through
// `currentColor`) only repeats it.
//
// Decorative (`aria-hidden`) unless `labelled`, as `KindIcon`.

import type { WorkItemStatus } from '@rogo/api-schemas';
import type { ComponentProps } from 'react';

import { WORK_ITEM_STATUS } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

function StatusShape({ status }: { readonly status: WorkItemStatus }) {
  switch (status) {
    case 'todo': {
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
    case 'in_progress': {
      return (
        <>
          <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth={1.5} />
          <path d="M8 4.6a3.4 3.4 0 0 1 0 6.8Z" fill="currentColor" />
        </>
      );
    }
    case 'done': {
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
    case 'canceled': {
      return (
        <>
          <circle cx="8" cy="8" r="6.3" fill="currentColor" fillOpacity={0.6} />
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
  }
}

function StatusIcon({
  status,
  size = 14,
  labelled = false,
  className,
}: {
  readonly status: WorkItemStatus;
  /** In px, width and height. */
  readonly size?: number | undefined;
  /** Name the image by the status's label; otherwise it is hidden from assistive tech. */
  readonly labelled?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  const { label, mark } = WORK_ITEM_STATUS[status];
  const svg = {
    viewBox: '0 0 16 16',
    width: size,
    height: size,
    'data-status': status,
    className: cn('block shrink-0', mark, className),
  } satisfies ComponentProps<'svg'> & { 'data-status': string };
  if (labelled) {
    return (
      <svg {...svg} role="img" aria-label={label}>
        <title>{label}</title>
        <StatusShape status={status} />
      </svg>
    );
  }
  return (
    <svg {...svg} aria-hidden="true">
      <StatusShape status={status} />
    </svg>
  );
}

export { StatusIcon };
