'use client';

// The headers a provider or a model entry sends as-is on every request (`_docs/model-settings.md`):
// transport, so free-form — a name and a value per row, added and removed one at a time. The
// credential's header is Rogo's and is refused; what is wrong is said under the list
// (`readHeaders`).

import { type HeaderRow, withHeaderRow } from '@/models/lib/modelSettings';
import { Button } from '@/shared/components/ui/button';
import { FieldHint } from '@/shared/components/ui/field';
import { PlusIcon, XIcon } from '@/shared/components/ui/icons';
import { Input } from '@/shared/components/ui/input';

const HINT: Record<'provider' | 'entry', string> = {
  provider: 'Sent with every request. Authorization carries the key from the env and is Rogo’s.',
  entry: 'Over the provider’s on the same header. Authorization is Rogo’s.',
};

export function HeadersField({
  idPrefix,
  of,
  rows,
  problem,
  onChange,
}: {
  /** Unique within the page: the hint's id starts with it. */
  readonly idPrefix: string;
  readonly of: 'provider' | 'entry';
  readonly rows: readonly HeaderRow[];
  readonly problem: string | undefined;
  readonly onChange: (rows: HeaderRow[]) => void;
}) {
  const hintId = `${idPrefix}-headers-hint`;
  const edit = (id: number, change: Partial<Pick<HeaderRow, 'name' | 'value'>>): void => {
    onChange(rows.map((row) => (row.id === id ? { ...row, ...change } : row)));
  };
  return (
    <fieldset className="flex flex-col gap-2" aria-describedby={hintId}>
      <legend className="mb-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
        Headers
      </legend>
      {rows.length === 0 ? null : (
        <ul className="flex flex-col gap-1.5">
          {rows.map((row, index) => {
            const which = `Header ${String(index + 1)}`;
            return (
              <li key={row.id} className="flex items-center gap-2">
                <Input
                  aria-label={`${which} name`}
                  value={row.name}
                  placeholder="Name"
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono text-[13px]"
                  aria-invalid={problem === undefined ? undefined : true}
                  onChange={(event) => {
                    edit(row.id, { name: event.target.value });
                  }}
                />
                <Input
                  aria-label={`${which} value`}
                  value={row.value}
                  placeholder="Value"
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono text-[13px]"
                  aria-invalid={problem === undefined ? undefined : true}
                  onChange={(event) => {
                    edit(row.id, { value: event.target.value });
                  }}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8 shrink-0 text-muted-foreground"
                  aria-label={`Remove ${which.toLowerCase()}`}
                  onClick={() => {
                    onChange(rows.filter((each) => each.id !== row.id));
                  }}
                >
                  <XIcon className="size-3.5" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="self-start"
        onClick={() => {
          onChange(withHeaderRow(rows));
        }}
      >
        <PlusIcon className="size-3.25" />
        Add header
      </Button>
      {problem === undefined ? (
        <FieldHint id={hintId}>
          {/* eslint-disable-next-line security/detect-object-injection -- a closed union */}
          {HINT[of]}
        </FieldHint>
      ) : (
        <FieldHint id={hintId} tone="error">
          {problem}
        </FieldHint>
      )}
    </fieldset>
  );
}
