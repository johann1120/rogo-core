'use client';

import type { ScopeLevel } from '@rogo/api-schemas';
import { useRouter, useSearchParams } from 'next/navigation';

import { Button } from '@/shared/components/ui/button';
import { Select } from '@/shared/components/ui/select';

export interface ScopeEntityOption {
  readonly id: string;
  readonly label: string;
}

const LEVELS: { readonly level: ScopeLevel; readonly label: string }[] = [
  { level: 'global', label: 'Global' },
  { level: 'client', label: 'Client' },
  { level: 'customer', label: 'Customer' },
  { level: 'repository', label: 'Repository' },
  { level: 'change_request', label: 'Change request' },
];

// A segmented level row + an entity picker for whichever level is not
// global — reads and writes `?scope=&id=` so the scope is deep-linkable
// (the CR page, notifications and docs can all point at one scope). Scope
// once, at the top; the caller (the page) reads `?scope=&id=` itself to
// fetch `/effective` and pass entities back in — this component owns only
// the URL, never the fetched data.
//
// Uses `useSearchParams`, so whatever page renders this needs a `<Suspense>`
// boundary around it per Next.js App Router (it opts the tree out of static
// rendering).
export function ScopeSwitcher({
  entities,
  disabledLevels = [],
  disabledHint,
}: {
  readonly entities: Partial<Record<ScopeLevel, readonly ScopeEntityOption[]>>;
  readonly disabledLevels?: readonly ScopeLevel[];
  readonly disabledHint?: string;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const scope = (searchParams.get('scope') as ScopeLevel | null) ?? 'global';
  const id = searchParams.get('id') ?? '';
  // eslint-disable-next-line security/detect-object-injection -- scope is a closed ScopeLevel union
  const options = entities[scope] ?? [];

  function setScope(level: ScopeLevel): void {
    const params = new URLSearchParams();
    params.set('scope', level);
    // eslint-disable-next-line security/detect-object-injection -- level is a closed ScopeLevel union
    const firstId = (entities[level] ?? [])[0]?.id;
    if (level !== 'global' && firstId) params.set('id', firstId);
    router.push(`?${params.toString()}`);
  }

  function setEntity(entityId: string): void {
    const params = new URLSearchParams();
    params.set('scope', scope);
    params.set('id', entityId);
    router.push(`?${params.toString()}`);
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <fieldset className="m-0 flex gap-1 border-0 p-0">
        <legend className="sr-only">Scope</legend>
        {LEVELS.map((entry) => {
          const disabled = disabledLevels.includes(entry.level);
          return (
            <Button
              key={entry.level}
              type="button"
              variant={scope === entry.level ? 'default' : 'outline'}
              size="sm"
              aria-pressed={scope === entry.level}
              disabled={disabled}
              title={disabled ? disabledHint : undefined}
              onClick={() => {
                setScope(entry.level);
              }}
            >
              {entry.label}
            </Button>
          );
        })}
      </fieldset>
      {scope !== 'global' && (
        <Select
          aria-label={`${LEVELS.find((l) => l.level === scope)?.label ?? scope} entity`}
          value={id}
          onChange={(event) => {
            setEntity(event.target.value);
          }}
        >
          {options.length === 0 && <option value="">none</option>}
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </Select>
      )}
    </div>
  );
}
