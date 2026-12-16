// `contract`: what crosses a boundary, between the two sides that hold it.
// A side is one of the parent's components, or an outside party by name.

import type { HighLevelDesignViewOf } from '@rogo/api-schemas';

import { changeState } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { ChangePill, PartyLabel } from './parts';
import { type HldComponent, partyName } from './view-model';

function SideBox({
  party,
  components,
}: {
  readonly party: string;
  readonly components: ReadonlyMap<string, HldComponent>;
}) {
  const { name, component } = partyName(party, components);
  return (
    <div
      data-testid="contract-side"
      className="flex flex-col justify-center gap-0.5 rounded-md border bg-card px-3 py-2"
    >
      <PartyLabel name={name} component={component} className="font-medium" />
      {component?.role == null ? null : (
        <span className="truncate text-xs text-muted-foreground" title={component.role}>
          {component.role}
        </span>
      )}
    </div>
  );
}

export function Contract({
  view,
  components,
}: {
  readonly view: HighLevelDesignViewOf<'contract'>;
  readonly components: ReadonlyMap<string, HldComponent>;
}) {
  const [left, right] = view.between;
  return (
    <div className="grid items-stretch gap-2 text-[13px] md:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_minmax(0,12rem)]">
      <SideBox party={left ?? ''} components={components} />
      <ul
        aria-label="What crosses"
        className="flex flex-col divide-y rounded-md border border-dashed bg-muted/40"
      >
        {view.carries.map((item, index) => {
          const mark = changeState(item.change);
          return (
            <li
              key={`${item.item}-${String(index)}`}
              data-change={mark}
              className="flex min-w-0 items-baseline gap-2 px-2.5 py-1"
            >
              <span aria-hidden="true" className="text-muted-foreground">
                ⇄
              </span>
              <span className={cn('shrink-0 font-medium', mark === 'removed' && 'line-through')}>
                {item.item}
              </span>
              <ChangePill change={item.change} />
              <span className="min-w-0 truncate text-muted-foreground" title={item.note}>
                {item.note}
              </span>
            </li>
          );
        })}
      </ul>
      <SideBox party={right ?? ''} components={components} />
    </div>
  );
}
