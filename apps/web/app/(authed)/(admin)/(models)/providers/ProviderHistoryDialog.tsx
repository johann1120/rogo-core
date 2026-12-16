'use client';

// A provider's history (_plans/llm-provider-design/design.md, D15): every recorded change to it
// and to its model entries, newest first — when, who, what, and each field before → after.
// It is the audit for the exposure the page names: anyone signed in can change a URL, and this
// is where it shows who did.

import type { Provider } from '@rogo/api-schemas';
import { errorMessage, isRecord } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import { providerHistory } from '@/models/lib/providersClient';
import { Banner } from '@/shared/components/ui/banner';
import { Dialog } from '@/shared/components/ui/dialog';
import { LocalTime } from '@/shared/components/ui/local-time';
import { useDebouncedLoad } from '@/shared/hooks/useDebouncedLoad';
import { useBrowserApi } from '@/shared/lib/browserApi';

export interface ChangeLine {
  /** The field that changed; empty when the value is not an object of fields. */
  readonly field: string;
  readonly before: string;
  readonly after: string;
}

function words(value: unknown): string {
  if (value === undefined || value === null) return '—';
  if (typeof value === 'string') return value === '' ? '“”' : value;
  return JSON.stringify(value);
}

/** What changed between two recorded states: one line per field that differs. */
export function changeLinesOf(before: unknown, after: unknown): ChangeLine[] {
  if (isRecord(before) || isRecord(after)) {
    const was = new Map(Object.entries(isRecord(before) ? before : {}));
    const is = new Map(Object.entries(isRecord(after) ? after : {}));
    const fields = [...new Set([...was.keys(), ...is.keys()])];
    return fields
      .filter((field) => JSON.stringify(was.get(field)) !== JSON.stringify(is.get(field)))
      .map((field) => ({ field, before: words(was.get(field)), after: words(is.get(field)) }));
  }
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  return [{ field: '', before: words(before), after: words(after) }];
}

const changeDataSchema = z.object({
  entryId: z.string().nullish(),
  before: z.unknown(),
  after: z.unknown(),
});

// `provider.url_changed` → "url changed": the subject is said beside it.
function eventWords(eventType: string): string {
  return eventType.replace(/^[a-z_]+\./, '').replaceAll('_', ' ');
}

export function ProviderHistoryDialog({
  open,
  provider,
  onClose,
}: {
  readonly open: boolean;
  readonly provider: Provider;
  readonly onClose: () => void;
}) {
  const api = useBrowserApi();
  const history = useDebouncedLoad(
    provider.id,
    (id, signal) => providerHistory(api, id, signal),
    0,
  );
  const entryLabels = new Map(provider.entries.map((entry) => [entry.id, entry.label]));

  return (
    <Dialog open={open} onClose={onClose} title={`History of ${provider.id}`} size="wide">
      {history?.state === 'loading' ? (
        <p className="text-[13px] text-muted-foreground" role="status">
          Reading its history…
        </p>
      ) : null}
      {history?.state === 'failed' ? (
        <Banner tone="destructive" role="alert" className="text-[13px]">
          The history could not be read: {errorMessage(history.error, 'the request failed')}.
        </Banner>
      ) : null}
      {history?.state === 'done' && history.value.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">No change is recorded yet.</p>
      ) : null}
      {history?.state === 'done' && history.value.length > 0 ? (
        <table className="w-full text-[13px]">
          <thead className="text-left text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="py-1.5 pr-4 font-medium">
                When
              </th>
              <th scope="col" className="py-1.5 pr-4 font-medium">
                Who
              </th>
              <th scope="col" className="py-1.5 pr-4 font-medium">
                What
              </th>
              <th scope="col" className="py-1.5 font-medium">
                Before → after
              </th>
            </tr>
          </thead>
          <tbody>
            {history.value.map((change) => {
              const data = changeDataSchema.safeParse(change.data);
              const entryId = data.success ? data.data.entryId : null;
              const subject =
                entryId === null || entryId === undefined
                  ? provider.id
                  : (entryLabels.get(entryId) ?? 'a model');
              const lines = data.success ? changeLinesOf(data.data.before, data.data.after) : [];
              return (
                <tr key={change.id} className="border-t align-top">
                  <td className="py-1.5 pr-4 whitespace-nowrap tabular-nums text-muted-foreground">
                    <LocalTime iso={change.at} style="datetime" />
                  </td>
                  <td className="py-1.5 pr-4 break-all">{change.userId ?? 'Rogo'}</td>
                  <td className="py-1.5 pr-4">
                    <span className="font-medium">{subject}</span>{' '}
                    <span className="text-muted-foreground">{eventWords(change.eventType)}</span>
                  </td>
                  <td className="py-1.5">
                    {lines.length === 0 ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <ul className="flex flex-col gap-0.5">
                        {lines.map((line) => (
                          <li key={line.field} className="font-mono text-xs break-all">
                            {line.field === '' ? null : (
                              <span className="text-muted-foreground">{line.field}: </span>
                            )}
                            {line.before} → {line.after}
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
    </Dialog>
  );
}
