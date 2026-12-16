// The small pieces every view kind shares: the change chip, and a
// component's icon and name. One visual language across the renderers.

import { Pill } from '@/shared/components/ui/pill';
import { changeState, changeStyle } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { type HldComponent, kindIcon } from './view-model';

/** A change word as a soft chip; `unchanged` shows none unless asked. */
export function ChangePill({
  change,
  showUnchanged = false,
  className,
}: {
  readonly change: string;
  readonly showUnchanged?: boolean;
  readonly className?: string;
}) {
  const state = changeState(change);
  if (state === 'unchanged' && !showUnchanged) return null;
  return (
    <Pill className={cn(changeStyle(state).chip, 'px-1.5 py-0 text-[11px] font-normal', className)}>
      {change === '' ? 'unchanged' : change}
    </Pill>
  );
}

/** A component's kind icon; nothing when it has no kind. */
export function KindIcon({
  component,
  className,
}: {
  readonly component: HldComponent | null;
  readonly className?: string;
}) {
  if (component?.kind == null) return null;
  return (
    <span title={component.kind} data-kind={component.kind} className="inline-flex">
      {kindIcon(component.kind, cn('text-muted-foreground', className))}
    </span>
  );
}

/** A party: a component (its icon and name) or an outside party by name. */
export function PartyLabel({
  name,
  component,
  className,
}: {
  readonly name: string;
  readonly component: HldComponent | null;
  readonly className?: string;
}) {
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1', className)}>
      <KindIcon component={component} />
      <span className={cn('truncate', component === null && 'italic')} title={name}>
        {name}
      </span>
    </span>
  );
}
