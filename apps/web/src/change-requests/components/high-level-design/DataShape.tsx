// `data_shape`: the entities whose stored shape changes, each with the fields
// that matter, every one marked added, changed or removed.

import type { HighLevelDesignViewOf } from '@rogo/api-schemas';

import { changeState, changeStyle } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { ChangePill } from './parts';

export function DataShape({ view }: { readonly view: HighLevelDesignViewOf<'data_shape'> }) {
  return (
    <div className="grid gap-3 text-[13px] sm:grid-cols-2">
      {view.entities.map((entity, index) => {
        const mark = changeState(entity.change);
        return (
          <section
            key={`${entity.name}-${String(index)}`}
            aria-label={entity.name}
            data-change={mark}
            className={cn(
              'flex min-w-0 flex-col rounded-md border-[1.5px] bg-card',
              changeStyle(mark).border,
            )}
          >
            <h4 className="flex flex-wrap items-baseline gap-1.5 border-b px-2.5 py-1.5 font-medium">
              <span className={cn(mark === 'removed' && 'line-through')}>{entity.name}</span>
              <ChangePill change={entity.change} />
            </h4>
            {entity.fields.length === 0 ? null : (
              <ul className="flex flex-col divide-y">
                {entity.fields.map((field, at) => {
                  const fieldMark = changeState(field.change);
                  return (
                    <li
                      key={`${field.name}-${String(at)}`}
                      data-change={fieldMark}
                      className="flex min-w-0 items-baseline gap-2 px-2.5 py-1"
                    >
                      <span
                        className={cn(
                          'shrink-0 font-mono text-xs',
                          fieldMark === 'removed' && 'text-muted-foreground line-through',
                        )}
                      >
                        {field.name}
                      </span>
                      <ChangePill change={field.change} />
                      <span className="min-w-0 truncate text-muted-foreground" title={field.note}>
                        {field.note}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
