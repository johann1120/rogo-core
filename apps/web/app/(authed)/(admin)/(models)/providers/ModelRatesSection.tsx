'use client';

// The Providers page's Model rates (CR-14): what a subscription request on each model is priced
// at — an API-equivalent estimate at standard base rates, never what the plan billed. Every model
// the catalog runs on a plan, in the reviewed snapshot or overridden is listed, whether or not a
// provider row names it: its effective rates and where they come from, the snapshot's source and
// date, and the override with who saved it when. Rates are typed in USD per 1M tokens and saved
// per token by an exact shift (`ratePerMillion.ts`); a blank cache read is no rate, an entered 0
// is free. Save sends the complete override; Clear deletes it and says what applies instead. A
// save or clear that fails says so and reads the rates again, since the write may have landed.

import type { ModelRateRow, ModelRatesResponse, ModelTokenRates } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useId, useState } from 'react';

import { clearModelRate, readModelRates, saveModelRate } from '@/models/lib/modelRatesClient';
import { perMillionOf, perTokenOf } from '@/models/lib/ratePerMillion';
import { Banner, type BannerTone } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import { LocalTime } from '@/shared/components/ui/local-time';
import { Pill } from '@/shared/components/ui/pill';
import { useBrowserApi } from '@/shared/lib/browserApi';

export const ESTIMATE_LABEL = 'API-equivalent estimate at standard base rates';
const UNIT = 'USD per 1M tokens';

const SUBHEAD = 'text-xs font-medium uppercase tracking-wide text-muted-foreground';

const ORIGIN_PILL: Record<ModelRateRow['origin'], { label: string; className: string }> = {
  override: { label: 'Override', className: 'bg-info/10 text-info' },
  snapshot: { label: 'Snapshot', className: 'bg-muted text-muted-foreground' },
  none: { label: 'No rate', className: 'bg-warning/10 text-warning' },
};

interface Notice {
  readonly tone: BannerTone;
  readonly text: string;
}

type Field3 = 'prompt' | 'completion' | 'cacheRead';

const FIELDS: readonly { readonly key: Field3; readonly label: string }[] = [
  { key: 'prompt', label: 'Prompt' },
  { key: 'completion', label: 'Completion' },
  { key: 'cacheRead', label: 'Cache read' },
];

function perMillionLine(rates: ModelTokenRates): string {
  const cache = rates.cacheRead === null ? 'none' : `$${perMillionOf(rates.cacheRead)}`;
  return `Prompt $${perMillionOf(rates.prompt)} · Completion $${perMillionOf(rates.completion)} · Cache read ${cache}`;
}

function snapshotWords(row: ModelRateRow): string {
  if (row.snapshot === null) return 'Not in the snapshot.';
  return `Snapshot: ${row.snapshot.source} (${row.snapshot.sourceModel}), as of ${row.snapshot.asOf}.`;
}

/** What applies once the override is gone: the snapshot's rate, or none. */
export function fallbackWords(row: ModelRateRow): string {
  if (row.snapshot === null) {
    return `${row.model} then has no rate: its subscription requests stay unpriced.`;
  }
  return `${row.model} then takes the snapshot’s rate (${row.snapshot.source}, as of ${row.snapshot.asOf}).`;
}

function draftOf(row: ModelRateRow): Record<Field3, string> {
  const rates = row.effective;
  return {
    prompt: rates === null ? '' : perMillionOf(rates.prompt),
    completion: rates === null ? '' : perMillionOf(rates.completion),
    cacheRead: rates?.cacheRead == null ? '' : perMillionOf(rates.cacheRead),
  };
}

interface RateCardProps {
  readonly row: ModelRateRow;
  readonly busy: boolean;
  readonly onSave: (rates: ModelTokenRates) => void;
  readonly onClear: () => void;
}

function RateCard({ row, busy, onSave, onClear }: RateCardProps) {
  const ids = useId();
  const [draft, setDraft] = useState(() => draftOf(row));
  const converted = {
    prompt: perTokenOf(draft.prompt),
    completion: perTokenOf(draft.completion),
    cacheRead: perTokenOf(draft.cacheRead),
  };
  const problem = (key: Field3): string | undefined => {
    // eslint-disable-next-line security/detect-object-injection -- key is one of FIELDS' three literal keys.
    const value = converted[key];
    if (!value.ok) return value.reason;
    if (key !== 'cacheRead' && value.value === null) return 'a rate is needed';
    return undefined;
  };
  const invalid = FIELDS.some(({ key }) => problem(key) !== undefined);
  const pill = ORIGIN_PILL[row.origin];
  const headingId = `${ids}-heading`;

  return (
    <li className="flex flex-col gap-3 rounded-md border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={headingId} className="font-mono text-[13px] font-medium">
          {row.model}
        </h3>
        <Pill className={pill.className}>{pill.label}</Pill>
      </div>
      <dl className="grid gap-1 text-[13px]">
        <div className="flex flex-wrap gap-2">
          <dt className="text-muted-foreground">Effective, {UNIT}</dt>
          <dd>
            {row.effective === null
              ? 'No rate: its subscription requests stay unpriced.'
              : perMillionLine(row.effective)}
          </dd>
        </div>
        <div className="flex flex-wrap gap-2">
          <dt className="text-muted-foreground">Snapshot</dt>
          <dd>{snapshotWords(row)}</dd>
        </div>
        {row.override === null ? null : (
          <div className="flex flex-wrap gap-2">
            <dt className="text-muted-foreground">Override</dt>
            <dd>
              Saved by {row.override.updatedBy},{' '}
              <LocalTime iso={row.override.updatedAt} style="stamp" />
            </dd>
          </div>
        )}
      </dl>
      <form
        className="flex flex-col gap-3"
        aria-label={`Rates of ${row.model}`}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (invalid) return;
          onSave({
            prompt: converted.prompt.ok ? (converted.prompt.value ?? '0') : '0',
            completion: converted.completion.ok ? (converted.completion.value ?? '0') : '0',
            cacheRead: converted.cacheRead.ok ? converted.cacheRead.value : null,
          });
        }}
      >
        <div className="grid gap-3 sm:grid-cols-3">
          {FIELDS.map(({ key, label }) => {
            const id = `${ids}-${key}`;
            const why = problem(key);
            return (
              <Field key={key}>
                <Label htmlFor={id}>{label}</Label>
                <Input
                  id={id}
                  inputMode="decimal"
                  // eslint-disable-next-line security/detect-object-injection -- key is one of FIELDS' three literal keys.
                  value={draft[key]}
                  disabled={busy}
                  aria-invalid={why === undefined ? undefined : true}
                  aria-describedby={`${id}-hint`}
                  onChange={(event) => {
                    const value = event.target.value;
                    setDraft((was) => ({ ...was, [key]: value }));
                  }}
                />
                <FieldHint id={`${id}-hint`} tone={why === undefined ? 'muted' : 'error'}>
                  {why ?? (key === 'cacheRead' ? `${UNIT}; blank: none known` : UNIT)}
                </FieldHint>
              </Field>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            size="sm"
            disabled={invalid || busy}
            aria-label={`Save ${row.model} rates`}
          >
            Save
          </Button>
          {row.override === null ? null : (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                aria-label={`Clear ${row.model} override`}
                onClick={onClear}
              >
                Clear override
              </Button>
              <span className="text-xs text-muted-foreground">{fallbackWords(row)}</span>
            </>
          )}
        </div>
      </form>
    </li>
  );
}

export interface ModelRatesSectionProps {
  readonly modelRates: ModelRatesResponse;
}

export function ModelRatesSection({ modelRates }: ModelRatesSectionProps) {
  const api = useBrowserApi();
  const headingId = useId();
  const [rows, setRows] = useState<readonly ModelRateRow[]>(modelRates.data);
  const [snapshotValid, setSnapshotValid] = useState(modelRates.snapshotValid);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);

  const replace = (row: ModelRateRow): void => {
    setRows((was) => {
      const others = was.filter((r) => r.model !== row.model);
      return [...others, row].toSorted((a, b) => a.model.localeCompare(b.model));
    });
  };

  // After a failed write the row may still have changed: read what the api holds now.
  const reread = async (): Promise<string> => {
    try {
      const fresh = await readModelRates(api);
      setRows(fresh.data);
      setSnapshotValid(fresh.snapshotValid);
      return 'The rates shown were read again; try again.';
    } catch (error) {
      return `The rates could not be read again (${errorMessage(error, 'the request failed')}); reload the page before trying again.`;
    }
  };

  const write = async (
    row: ModelRateRow,
    run: () => Promise<ModelRateRow>,
    done: (saved: ModelRateRow) => string,
    verb: string,
  ): Promise<void> => {
    setBusy(true);
    setNotice(null);
    try {
      const saved = await run();
      replace(saved);
      setNotice({ tone: 'success', text: done(saved) });
    } catch (error) {
      const why = errorMessage(error, 'the request failed');
      const then = await reread();
      setNotice({ tone: 'destructive', text: `${row.model} was not ${verb}: ${why}. ${then}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-4 rounded-lg border bg-card p-4"
    >
      <div className="flex flex-col gap-1.5">
        <h2 id={headingId} className="text-[15px] font-semibold">
          Model rates
        </h2>
        <p className="max-w-[72ch] text-xs text-muted-foreground">
          {ESTIMATE_LABEL}, in {UNIT}: what a request that ran on a subscription is priced at, as an
          estimate — never what the plan billed. An override for the exact model id wins over the
          reviewed snapshot.
        </p>
      </div>
      {snapshotValid ? null : (
        <Banner tone="warning" className="text-xs">
          The rate snapshot did not load on this api: a model with no override has no rate.
        </Banner>
      )}
      {notice === null ? null : (
        <Banner
          tone={notice.tone}
          role={notice.tone === 'destructive' ? 'alert' : 'status'}
          className="text-[13px]"
        >
          {notice.text}
        </Banner>
      )}
      <h3 className={SUBHEAD}>Models</h3>
      {rows.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">No model needs a rate.</p>
      ) : (
        <ul className="flex flex-col gap-3" aria-label="Models and their rates">
          {rows.map((row) => (
            <RateCard
              key={`${row.model}|${row.origin}|${row.override?.updatedAt ?? ''}`}
              row={row}
              busy={busy}
              onSave={(rates) => {
                void write(
                  row,
                  () => saveModelRate(api, { model: row.model, ...rates }),
                  (saved) => `Saved. ${saved.model} is priced at the override.`,
                  'saved',
                );
              }}
              onClear={() => {
                void write(
                  row,
                  () => clearModelRate(api, row.model),
                  (saved) => `Cleared. ${fallbackWords(saved)}`,
                  'cleared',
                );
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
