'use client';

// A field the assistant may propose into (_plans/target-chat-and-attachments.md, 6.2): with a
// pending value, an amber rail and the proposed value shown in place of the field — the current
// one a click away — and a muted "Suggested" line with Accept (primary, so it stands out, and marked
// `data-assist-accept` with the field for a form that jumps to it) and Dismiss. When the field moved
// since the assistant read it, the line says so; Accept always applies in one click. With nothing
// pending, or no assistant, it is the field alone.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { type ReactNode, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Markdown } from '@/shared/components/ui/markdown';
import { AGENT_VOICE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { useFieldAssist } from './useFormAssist';

function shownValue(value: unknown): ReactNode {
  if (Array.isArray(value)) {
    return (
      <ul className="list-disc pl-5 text-sm">
        {value.map((item, n) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a proposed list, in its own order
          <li key={n}>{String(item)}</li>
        ))}
      </ul>
    );
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return text === '' || text === '""' ? (
    <p className="text-sm text-muted-foreground">(empty)</p>
  ) : (
    <Markdown source={text} />
  );
}

export function AssistedField({
  name,
  label,
  children,
  renderValue = shownValue,
}: {
  readonly name: string;
  // The field's name in words, for the buttons' accessible names.
  readonly label: string;
  readonly children: ReactNode;
  // How the proposed value is shown in the field's place; Markdown by default (a merge
  // conflict's code is shown as code).
  readonly renderValue?: (value: unknown) => ReactNode;
}) {
  const assist = useFieldAssist();
  const pending = assist?.pending(name) ?? null;
  const [showCurrent, setShowCurrent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  if (assist === null || pending === null) return <>{children}</>;

  const accept = (): void => {
    setBusy(true);
    setFailure(null);
    assist
      .accept(name)
      .catch((error: unknown) => {
        setFailure(errorMessage(error, 'The suggestion could not be applied.'));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <div
      data-slot="assisted-field"
      data-field={name}
      // A pending suggestion carries the agent's own rail: the field's rail steps aside for it.
      className={cn(
        'flex flex-col gap-1.5 transition-colors',
        showCurrent && 'border-l-2 border-accent pl-3',
      )}
    >
      {showCurrent ? (
        children
      ) : (
        <div className={AGENT_VOICE} data-slot="assisted-value">
          {renderValue(pending.value)}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
        <span className={cn(pending.changedSince && 'text-warning')}>
          {pending.changedSince ? "Suggested · you've edited this since" : 'Suggested'}
        </span>
        <Button
          type="button"
          size="sm"
          className="h-6 px-2"
          data-assist-accept={name}
          disabled={busy}
          aria-label={`Accept the suggested ${label}`}
          onClick={accept}
        >
          Accept
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 px-2"
          aria-label={`Dismiss the suggested ${label}`}
          disabled={busy}
          onClick={() => {
            void assist.dismiss(name);
          }}
        >
          Dismiss
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 px-2"
          aria-pressed={showCurrent}
          onClick={() => {
            setShowCurrent((was) => !was);
          }}
        >
          {showCurrent ? 'Show suggested' : 'Show current'}
        </Button>
        {pending.rationale === '' ? null : (
          <span className="min-w-0 truncate">— {pending.rationale}</span>
        )}
      </div>
      {failure === null ? null : (
        <p role="alert" className="text-xs text-destructive">
          {failure}
        </p>
      )}
    </div>
  );
}
