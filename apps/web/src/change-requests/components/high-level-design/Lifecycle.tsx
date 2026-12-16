// `lifecycle`: one entity's states, in the order it usually passes through
// them, and the moves between them, each marked by its change.

import type { HighLevelDesignViewOf } from '@rogo/api-schemas';

import { changeState, changeStyle } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { ChangePill } from './parts';

export function Lifecycle({ view }: { readonly view: HighLevelDesignViewOf<'lifecycle'> }) {
  return (
    <div className="flex flex-col gap-3 text-[13px]">
      <p className="font-medium">{view.entity}</p>
      <ol aria-label="States" className="flex flex-wrap items-stretch gap-2">
        {view.states.map((state, index) => {
          const mark = changeState(state.change);
          return (
            <li
              key={`${state.name}-${String(index)}`}
              data-change={mark}
              className="flex items-center gap-2"
            >
              {index === 0 ? null : (
                <span aria-hidden="true" className="text-muted-foreground">
                  →
                </span>
              )}
              <span
                className={cn(
                  'flex max-w-60 flex-col gap-0.5 rounded-md border-[1.5px] px-2.5 py-1.5',
                  changeStyle(mark).border,
                  changeStyle(mark).tint,
                )}
              >
                <span className="flex flex-wrap items-baseline gap-1.5">
                  <span className={cn('font-medium', mark === 'removed' && 'line-through')}>
                    {state.name}
                  </span>
                  <ChangePill change={state.change} />
                </span>
                {state.note === '' ? null : (
                  <span className="truncate text-muted-foreground" title={state.note}>
                    {state.note}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      {view.moves.length === 0 ? null : (
        <ul aria-label="Moves" className="flex flex-col gap-1">
          {view.moves.map((move, index) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: a move is its place in the list
              key={index}
              data-change={changeState(move.change)}
              className="flex min-w-0 flex-wrap items-baseline gap-x-2"
            >
              <span className="shrink-0 font-medium">
                {move.from}
                <span className="px-1 text-muted-foreground">→</span>
                {move.to}
              </span>
              <span className="min-w-0 truncate text-muted-foreground" title={move.when}>
                {move.when}
              </span>
              <ChangePill change={move.change} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
