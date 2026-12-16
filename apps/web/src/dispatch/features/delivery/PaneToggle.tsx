// One way to put a side pane away and bring it back, the same on both sides: the pane's header
// carries a Hide chevron pointing to its edge, and a hidden pane leaves a thin rail in its place —
// the rail is the Show button. Like the bottom panel's bar, nothing hidden is ever out of reach.

import { Button } from '@/shared/components/ui/button';
import { ChevronRightIcon } from '@/shared/components/ui/icons';
import { cn } from '@/shared/lib/utils';
import styles from './DeliveryPage.module.css';

type Side = 'left' | 'right';

/** The chevron that hides a pane, pointing toward the edge it goes to. */
export function HidePane({
  label,
  side,
  onHide,
}: {
  readonly label: string;
  readonly side: Side;
  readonly onHide: () => void;
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-6"
      aria-label={`Hide ${label}`}
      title={`Hide ${label}`}
      onClick={onHide}
    >
      <ChevronRightIcon className={cn('size-4', side === 'left' && 'rotate-180')} />
    </Button>
  );
}

/** What a hidden pane leaves behind: a full-height strip naming it, clicked to show it again. */
export function PaneRail({
  label,
  side,
  onShow,
}: {
  readonly label: string;
  readonly side: Side;
  readonly onShow: () => void;
}) {
  return (
    <Button
      variant="ghost"
      className={cn(
        styles['rail'],
        'h-full w-8 shrink-0 flex-col justify-start gap-2 rounded-none px-0 py-3',
        // The detail pane's own left border closes the left rail.
        side === 'right' && 'border-l',
      )}
      aria-label={`Show ${label}`}
      title={`Show ${label}`}
      data-slot={`delivery-${side}-rail`}
      onClick={onShow}
    >
      <ChevronRightIcon className={cn('size-4', side === 'right' && 'rotate-180')} />
      <span className="text-xs font-semibold text-muted-foreground [writing-mode:vertical-rl]">
        {label}
      </span>
    </Button>
  );
}
