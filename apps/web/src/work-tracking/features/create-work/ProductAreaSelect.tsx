'use client';
import { useId, useState } from 'react';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';

export interface ProductAreaChoice {
  readonly id: string;
  readonly path: readonly string[];
  readonly archivedAt?: string | null;
}
export function ProductAreaSelect({
  areas,
  selectedIds,
  onChange,
  disabled = false,
}: {
  readonly areas: readonly ProductAreaChoice[];
  readonly selectedIds: readonly string[];
  readonly onChange: (ids: string[]) => void;
  readonly disabled?: boolean;
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const selected = new Set(selectedIds);
  const labels = new Map(areas.map((area) => [area.id, area.path.join(' / ')]));
  const matches = areas.filter((area) =>
    area.path.join(' / ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  function toggle(areaId: string, checked: boolean) {
    const ids = new Set(selectedIds);
    if (checked) ids.add(areaId);
    else ids.delete(areaId);
    onChange([...ids]);
  }
  return (
    <fieldset className="flex min-w-0 flex-col gap-3" disabled={disabled}>
      <legend className="text-sm font-medium">Product areas</legend>
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${id}-search`}>Search areas</Label>
        <Input
          id={`${id}-search`}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          placeholder="Search any area or full path"
        />
      </div>
      <ul
        className="flex max-h-64 min-w-0 flex-col gap-2 overflow-y-auto"
        aria-label="Choose product areas"
        data-product-area-options=""
      >
        {matches.map((area) => (
          <li key={area.id} className="min-w-0">
            <Checkbox
              checked={selected.has(area.id)}
              onCheckedChange={(checked) => {
                toggle(area.id, checked);
              }}
              className="max-w-full items-start"
              label={
                <span className="min-w-0 break-words">
                  {area.path.join(' / ')}
                  {area.archivedAt == null ? '' : ' (archived)'}
                </span>
              }
            />
          </li>
        ))}
      </ul>
      {matches.length === 0 ? (
        <p className="text-sm text-muted-foreground">No matching areas.</p>
      ) : null}
      <div aria-live="polite" className="min-w-0 text-sm" data-selected-product-areas="">
        {selectedIds.length === 0 ? (
          <p>Uncategorized</p>
        ) : (
          <ul className="flex flex-col gap-1" aria-label="Selected area paths">
            {selectedIds.map((areaId) => (
              <li key={areaId} className="break-words">
                {labels.get(areaId) ?? areaId}
              </li>
            ))}
          </ul>
        )}
      </div>
    </fieldset>
  );
}
