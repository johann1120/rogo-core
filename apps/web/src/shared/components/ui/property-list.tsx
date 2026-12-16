// A record's properties, label beside value: the work item pane's Status,
// Project, Reporter… A description list, so the pairs are announced as pairs.
//
// A row whose value is a control names it with `htmlFor` and gets a real
// `Label` — clicking the words focuses the control, and a screen reader
// announces them when it takes focus. A read-only row, or one whose value is
// a group (a radio group names itself with `aria-labelledby={labelId}`), gets
// the same words as plain text. Sentence case here, not `Label`'s small caps:
// the label column already says which side is the label.
//
// The list is its own size container, so the label column narrows when the
// pane does, without the pane having to say so.

import type { ComponentProps, ReactNode } from 'react';

import { Label } from '@/shared/components/ui/label';
import { cn } from '@/shared/lib/utils';

const LABEL_CLASS =
  'flex min-h-[1.875rem] items-center font-normal text-[13px] text-muted-foreground normal-case tracking-normal';

function PropertyList({ className, ...props }: ComponentProps<'dl'>) {
  return (
    <dl
      data-slot="property-list"
      className={cn('@container/props flex flex-col gap-0.5', className)}
      {...props}
    />
  );
}

function PropertyRow({
  label,
  htmlFor,
  labelId,
  className,
  children,
  ...props
}: {
  readonly label: ReactNode;
  // The id of the control the value holds. Omit it for a read-only value.
  readonly htmlFor?: string;
  // An id for the label itself, for a value that names itself by it.
  readonly labelId?: string;
  readonly children: ReactNode;
} & Omit<ComponentProps<'div'>, 'children'>) {
  return (
    <div
      data-slot="property-row"
      className={cn(
        'grid grid-cols-[7rem_minmax(0,1fr)] items-start gap-x-3 @max-[32rem]/props:grid-cols-[5.5rem_minmax(0,1fr)]',
        className,
      )}
      {...props}
    >
      <dt className="min-w-0">
        {htmlFor === undefined ? (
          <span id={labelId} className={LABEL_CLASS}>
            {label}
          </span>
        ) : (
          <Label id={labelId} htmlFor={htmlFor} className={LABEL_CLASS}>
            {label}
          </Label>
        )}
      </dt>
      <dd className="flex min-h-[1.875rem] min-w-0 flex-col justify-center">{children}</dd>
    </div>
  );
}

export { PropertyList, PropertyRow };
