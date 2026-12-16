'use client';

// "Fetch models" (_plans/llm-provider-design/design.md, D3): what a provider says it serves,
// searched as it is typed (a moment after the last key) and listed at most 50 at a time. A plain
// entry picks its served name from it; a preset picks the models of its chain (D8). A provider
// that cannot be asked — no URL on this box, unreachable — says why, and `whenUnavailable` is
// where the dialog lets an id be typed instead.

import type { DiscoveredModel, Provider } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { type ReactNode, type Ref, useId, useState } from 'react';
import { discoverModels } from '@/models/lib/providersClient';
import { windowWords } from '@/models/lib/providerWords';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import { useDebouncedLoad } from '@/shared/hooks/useDebouncedLoad';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { cn } from '@/shared/lib/utils';

const SEARCH_DELAY_MS = 300;

export function Discovery({
  provider,
  chosen,
  verb,
  pickHint,
  typeInstead,
  whenUnavailable,
  onPick,
  searchRef,
}: {
  readonly provider: Provider;
  /** The served names already picked: marked as pressed in the list. */
  readonly chosen: readonly string[];
  /** What a pick does, for each result's name: `Use x`, `Add x to the chain`. */
  readonly verb: (servedName: string) => string;
  readonly pickHint: string;
  /** What to do when the provider cannot be asked, e.g. "Type the served name below." */
  readonly typeInstead: string;
  /** Shown when the provider cannot be asked or its list failed. */
  readonly whenUnavailable?: ReactNode;
  readonly onPick: (model: DiscoveredModel) => void;
  readonly searchRef?: Ref<HTMLInputElement> | undefined;
}) {
  const api = useBrowserApi();
  const ids = useId();
  const [text, setText] = useState('');
  // Null until asked: typing asks, and so does the button (with an empty search, the first 50).
  const [asked, setAsked] = useState<{ readonly q: string; readonly n: number } | null>(null);
  const searchable = provider.baseUrl !== null;

  // The key carries the search, so a read always asks what its key says.
  const found = useDebouncedLoad(
    asked === null ? null : `${String(asked.n)}:${asked.q}`,
    (key, signal) => discoverModels(api, provider.id, key.slice(key.indexOf(':') + 1), signal),
    SEARCH_DELAY_MS,
  );
  const unavailable = !searchable || found?.state === 'failed';

  const searchId = `${ids}-search`;
  return (
    <div className="flex flex-col gap-2 rounded-md border bg-muted/30 p-3">
      <Field>
        <Label htmlFor={searchId}>Fetch models</Label>
        <div className="flex gap-2">
          <Input
            ref={searchRef}
            id={searchId}
            type="search"
            value={text}
            disabled={!searchable}
            placeholder={searchable ? `Search what ${provider.id} serves` : 'No URL on this box'}
            autoComplete="off"
            spellCheck={false}
            aria-describedby={`${searchId}-hint`}
            onChange={(event) => {
              setText(event.target.value);
              setAsked((was) => ({ q: event.target.value.trim(), n: was?.n ?? 0 }));
            }}
          />
          <Button
            type="button"
            variant="outline"
            disabled={!searchable}
            onClick={() => {
              setAsked((was) => ({ q: text.trim(), n: (was?.n ?? 0) + 1 }));
            }}
          >
            Fetch models
          </Button>
        </div>
        <FieldHint id={`${searchId}-hint`}>
          {searchable
            ? pickHint
            : `${provider.id} has no URL on this box, so it cannot be asked. ${typeInstead}`}
        </FieldHint>
      </Field>
      {found?.state === 'loading' ? (
        <p className="text-xs text-muted-foreground" role="status">
          Asking {provider.id}…
        </p>
      ) : null}
      {found?.state === 'failed' ? (
        <Banner tone="warning" role="alert" className="text-[13px]">
          {provider.id} could not list its models: {errorMessage(found.error, 'the request failed')}
          . {typeInstead}
        </Banner>
      ) : null}
      {found?.state === 'done' && found.value.length === 0 ? (
        <p className="text-xs text-muted-foreground" role="status">
          No model {asked?.q ? `matches “${asked.q}”` : 'listed'}.
        </p>
      ) : null}
      {found?.state === 'done' && found.value.length > 0 ? (
        <ul
          aria-label={`Models ${provider.id} serves`}
          className="flex max-h-56 flex-col overflow-auto rounded-md border bg-card"
        >
          {found.value.map((model) => {
            const picked = chosen.includes(model.servedName);
            return (
              <li key={model.servedName} className="border-b last:border-b-0">
                <Button
                  type="button"
                  variant="ghost"
                  aria-pressed={picked}
                  aria-label={verb(model.servedName)}
                  className={cn(
                    'h-auto w-full justify-between gap-3 rounded-none px-3 py-1.5 text-left font-normal',
                    picked && 'bg-muted',
                  )}
                  onClick={() => {
                    onPick(model);
                  }}
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-mono text-xs">{model.servedName}</span>
                    {model.name === null || model.name === model.servedName ? null : (
                      <span className="truncate text-xs text-muted-foreground">{model.name}</span>
                    )}
                  </span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {model.contextWindow === null ? '' : windowWords(model.contextWindow)}
                  </span>
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {unavailable ? whenUnavailable : null}
    </div>
  );
}
