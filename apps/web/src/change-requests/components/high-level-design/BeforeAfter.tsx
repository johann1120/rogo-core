// `before_after`: one annotated old → new list, by element change. What a
// sketch cannot show, or a chore's renames.

import type { HighLevelDesignViewOf } from '@rogo/api-schemas';

import { changeState, changeStyle } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { ChangePill } from './parts';

export function BeforeAfter({ view }: { readonly view: HighLevelDesignViewOf<'before_after'> }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[13px] font-medium">{view.surface}</p>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[13px]">
          <thead>
            <tr className="border-b text-left text-[11px] tracking-wide text-muted-foreground uppercase">
              <th className="px-2 py-1.5 font-medium">Element</th>
              <th className="px-2 py-1.5 font-medium">Before</th>
              <th className="px-2 py-1.5 font-medium">After</th>
            </tr>
          </thead>
          <tbody>
            {view.elements.map((element, index) => {
              const state = changeState(element.change);
              return (
                <tr
                  // biome-ignore lint/suspicious/noArrayIndexKey: an element is its place in the list
                  key={index}
                  data-change={state}
                  className="border-b align-top"
                >
                  <td
                    className={cn(
                      'border-l-2 px-2 py-1.5',
                      changeStyle(state).border,
                      'border-y-0 border-r-0 border-solid',
                    )}
                  >
                    <span className="flex flex-wrap items-baseline gap-1.5">
                      <span className="font-medium">{element.element}</span>
                      <ChangePill change={element.change} />
                    </span>
                  </td>
                  <td
                    className={cn(
                      'px-2 py-1.5 text-muted-foreground',
                      state === 'removed' && 'line-through',
                    )}
                  >
                    {element.before === '' ? '—' : element.before}
                  </td>
                  <td className="px-2 py-1.5">{element.after === '' ? '—' : element.after}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
