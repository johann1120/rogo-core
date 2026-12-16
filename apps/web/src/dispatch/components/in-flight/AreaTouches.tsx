// The work on one functional area, and how it touches it
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6d "The Functional
// areas view"), as chips: a work item chip (its kind and number) targets it; a
// dashed change request chip declared it; a filled change request chip changed
// files in it, with their count — amber when the area was not declared. A
// change request chip carries its state's mark.
//
// Each chip names itself in words for a screen reader and on hover; the
// shape and fill say the same at a glance. Across repositories (stage 4, 10)
// a chip also names the repository it touches (`repository`).

import type {
  AreaChangeRequestRef,
  AreaTouch,
  AreaWorkItemRef,
  InFlightState,
  WorkItemKind,
} from '@rogo/api-schemas';
import { countOf } from '@rogo/api-schemas/primitives';
import { cn } from '@/shared/lib/utils';
import { KindIcon } from '@/work-tracking/components/work-items/KindIcon';

import { StateMark } from './StateMark';

const CHIP =
  'inline-flex h-6 items-center gap-1 rounded-sm border px-1.5 text-xs whitespace-nowrap';

function inRepository(repository: string | undefined): string {
  return repository === undefined ? '' : ` in ${repository}`;
}

function RepositoryName({ name }: { readonly name: string | undefined }) {
  if (name === undefined) return null;
  return (
    <span aria-hidden="true" className="font-sans text-muted-foreground">
      {name}
    </span>
  );
}

export function WorkItemChip({
  item,
  repository,
}: {
  readonly item: Pick<AreaWorkItemRef, 'displayNumber' | 'title'> & { readonly kind: WorkItemKind };
  /** The repository of the functional area it targets, when chips of several are side by side. */
  readonly repository?: string | undefined;
}) {
  const words = `${item.displayNumber} ${item.title}: targets it${inRepository(repository)}`;
  return (
    <span data-slot="area-touch" data-touch="targets" title={words} className={cn(CHIP, 'bg-card')}>
      <KindIcon kind={item.kind} size={12} />
      <span aria-hidden="true" className="font-mono text-[11px] text-muted-foreground">
        {item.displayNumber}
      </span>
      <RepositoryName name={repository} />
      <span className="sr-only">{words}</span>
    </span>
  );
}

export interface ChangeRequestChipProps {
  readonly item: Pick<AreaChangeRequestRef, 'displayNumber' | 'title'> & {
    readonly state: InFlightState;
  };
  // `designed`: its detailed design lands here, and it did not declare it
  // (_plans/mvp-rework/10-cr-orchestration.md, "Designed areas").
  readonly how: 'declared' | 'designed' | 'changed';
  readonly files?: number | undefined;
  readonly undeclared?: boolean | undefined;
  /** The repository of the functional area it touches, when chips of several are side by side. */
  readonly repository?: string | undefined;
}

export function ChangeRequestChip({
  item,
  how,
  files: count,
  undeclared,
  repository,
}: ChangeRequestChipProps) {
  const changed = how === 'changed';
  let words = `${item.displayNumber} ${item.title}: ${how === 'designed' ? 'its detailed design lands here' : 'declared it'}${inRepository(repository)}; nothing committed here yet`;
  if (changed) {
    words = `${item.displayNumber} ${item.title}: changed ${countOf(count ?? 0, 'file')} here${inRepository(repository)}${undeclared === true ? ', without declaring it' : ''}`;
  }
  return (
    <span
      data-slot="area-touch"
      data-touch={how}
      data-undeclared={undeclared === true ? true : undefined}
      title={words}
      className={cn(
        CHIP,
        'font-mono text-[11px]',
        !changed && 'border-dashed bg-card',
        changed && undeclared !== true && 'border-transparent bg-muted',
        changed && undeclared === true && 'border-transparent bg-warning/10 text-warning',
      )}
    >
      <StateMark state={item.state} size="sm" still />
      <span aria-hidden="true">{item.displayNumber}</span>
      {changed && count !== undefined ? (
        <span
          aria-hidden="true"
          className={cn('tabular-nums', undeclared !== true && 'text-muted-foreground')}
        >
          {count}
        </span>
      ) : null}
      <RepositoryName name={repository} />
      <span className="sr-only">{words}</span>
    </span>
  );
}

export interface AreaTouchesProps {
  readonly touches: readonly AreaTouch[];
  readonly workItems: Readonly<Record<string, AreaWorkItemRef>>;
  readonly changeRequests: Readonly<Record<string, AreaChangeRequestRef>>;
  readonly className?: string;
}

/** An area's touches as chips; a touch whose work is not in the refs is left out. */
export function AreaTouches({ touches, workItems, changeRequests, className }: AreaTouchesProps) {
  return (
    <span className={cn('flex min-w-0 flex-wrap gap-1', className)}>
      {touches.map((touch) => {
        const key = `${touch.kind}:${touch.id}:${touch.how}`;
        if (touch.kind === 'work_item') {
          const item = workItems[touch.id];
          return item === undefined ? null : <WorkItemChip key={key} item={item} />;
        }
        const item = changeRequests[touch.id];
        if (item === undefined || touch.how === 'targets') return null;
        return (
          <ChangeRequestChip
            key={key}
            item={item}
            how={touch.how}
            files={touch.files}
            undeclared={touch.undeclared}
          />
        );
      })}
    </span>
  );
}
