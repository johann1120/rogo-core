// `wireframe`: one screen sketched before and after, side by side. Regions are
// boxes top to bottom, items are chips by type and change. The before side
// strikes through what goes; the after side leaves it out.

import type { HighLevelDesignViewOf } from '@rogo/api-schemas';

import { Pill } from '@/shared/components/ui/pill';
import { changeState, changeStyle } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

type View = HighLevelDesignViewOf<'wireframe'>;
type Region = View['before'][number];
type Item = Region['items'][number];
type Side = 'before' | 'after';

// What an item looks like on the sketch, by what it is on the screen.
const ITEM_TYPE = new Map<string, string>([
  ['heading', 'border-transparent bg-transparent px-0 text-[13px] font-semibold'],
  ['text', 'border-transparent bg-transparent px-0'],
  ['button', 'border-foreground font-semibold'],
  ['link', 'border-transparent bg-transparent px-0 underline underline-offset-2'],
  ['chip', 'rounded-full'],
  ['input', 'min-w-24 bg-background text-muted-foreground'],
  ['list', 'w-full'],
  ['icon', 'px-1'],
  ['meta', 'border-dotted text-muted-foreground'],
  ['image', 'border-dashed px-3 py-2 text-muted-foreground'],
]);

function ItemChip({ item, side }: { readonly item: Item; readonly side: Side }) {
  const state = changeState(item.change);
  const gone = state === 'removed';
  return (
    <Pill
      data-type={item.type}
      data-change={state}
      title={item.note}
      className={cn(
        'inline-flex items-baseline gap-1 border bg-card font-normal',
        ITEM_TYPE.get(item.type),
        state !== 'unchanged' && [changeStyle(state).chip, changeStyle(state).border],
        gone && side === 'before' && 'line-through',
      )}
    >
      {item.label}
      {state === 'unchanged' ? null : (
        <span className="text-[10px] tracking-wide uppercase opacity-80">{item.change}</span>
      )}
    </Pill>
  );
}

function RegionBox({ region, side }: { readonly region: Region; readonly side: Side }) {
  const state = changeState(region.change);
  const items =
    side === 'after' ? region.items.filter((i) => i.change !== 'removed') : region.items;
  return (
    <div
      data-change={state}
      className={cn(
        'flex flex-col gap-1.5 rounded-md border-[1.5px] bg-card px-2.5 py-2',
        state === 'unchanged' ? 'border-border' : changeStyle(state).border,
      )}
    >
      <div className="flex flex-wrap items-baseline gap-1.5 text-[11px] text-muted-foreground">
        <span className={cn(state === 'removed' && side === 'before' && 'line-through')}>
          {region.label}
        </span>
        {state === 'unchanged' ? null : <span>{`· ${region.change}`}</span>}
        {region.note === undefined || region.note === '' ? null : (
          <span className="italic">{region.note}</span>
        )}
      </div>
      {items.length === 0 ? null : (
        <div
          className={cn(
            'flex gap-1.5',
            region.layout === 'column' ? 'flex-col items-start' : 'flex-wrap items-center',
          )}
        >
          {items.map((item, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: an item is its place in the region
            <ItemChip key={index} item={item} side={side} />
          ))}
        </div>
      )}
    </div>
  );
}

function SideColumn({
  side,
  regions,
}: {
  readonly side: Side;
  readonly regions: readonly Region[];
}) {
  const shown = side === 'after' ? regions.filter((r) => r.change !== 'removed') : regions;
  return (
    <section
      aria-label={side === 'before' ? 'Before' : 'After'}
      className="flex min-w-0 flex-col gap-2 rounded-lg bg-muted/60 p-3"
    >
      <h4 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        {side === 'before' ? 'Before' : 'After'}
      </h4>
      {shown.map((region, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a region is its place on the screen
        <RegionBox key={index} region={region} side={side} />
      ))}
    </section>
  );
}

export function Wireframe({ view }: { readonly view: View }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[13px] font-medium">{view.surface}</p>
      <div className="grid gap-3 md:grid-cols-2">
        <SideColumn side="before" regions={view.before} />
        <SideColumn side="after" regions={view.after} />
      </div>
    </div>
  );
}
