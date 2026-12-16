'use client';

// The Model uses page (_plans/jev/jev-pilots-implementation.md 2.12): the places in Rogo that call
// a model directly, not through an agent, one section per consumer (today: the decision model)
// and one card per use. Per use: its model — any enabled entry on a wire it takes, or none — and
// up to two fallbacks tried in order after it, each with whether it can answer from this box
// ("No URL on this box", "No key"); and, read-only, what the purpose may do with an answer — its
// mode, whether ROGO_DECIDE_ACT lists it, and the models it has a threshold for, so a change of
// model shows that the new one has none. Whether an answer acts is said for the model and for each
// fallback, each by its own threshold (_plans/jev/jev-openrouter-and-fallback.md 2.6): a threshold
// is keyed by the model that answered, so a fallback's answer never acts on the model's.
//
// What may be chosen is the api's (`candidates`); after a save the page is read again.

import type { ModelUse, ModelUseDecide, ModelUseEntry } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useRouter } from 'next/navigation';
import { useId, useState, useTransition } from 'react';
import { saveModelUse } from '@/models/lib/modelUsesClient';
import { AdminPage } from '@/shared/components/admin/AdminPage';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { ChevronDownIcon, XIcon } from '@/shared/components/ui/icons';
import { Label } from '@/shared/components/ui/label';
import { Pill } from '@/shared/components/ui/pill';
import { Select } from '@/shared/components/ui/select';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { modelUseRouteChip } from '@/shared/lib/status';

export interface ModelUsesViewProps {
  readonly uses: readonly ModelUse[];
}

const PURPOSE =
  'The model each place that calls one directly asks — not through an agent — and the models tried after it when it cannot answer.';

const SUBHEAD = 'text-xs font-medium uppercase tracking-wide text-muted-foreground';

// The most fallbacks a use takes (the api refuses a third).
const MAX_FALLBACKS = 2;

const ROUTE_WORDS = new Map<ModelUseEntry['state'], string>([
  ['ready', 'Ready'],
  ['no_url', 'No URL on this box'],
  ['no_key', 'No key'],
  ['disabled', 'Disabled'],
]);

const MODE_WORDS = new Map<string, string>([
  ['off', 'Off — never asked'],
  ['shadow', 'Shadow — asked and recorded, never shown or followed'],
  ['advise', 'Advise — shown to a person, never followed'],
]);

function RouteState({ entry }: { readonly entry: ModelUseEntry }) {
  return (
    <Pill className={modelUseRouteChip(entry.state)} data-state={entry.state}>
      {ROUTE_WORDS.get(entry.state) ?? entry.state}
    </Pill>
  );
}

function moved(ids: readonly string[], id: string, by: -1 | 1): string[] {
  const out = [...ids];
  const at = out.indexOf(id);
  const to = at + by;
  if (at < 0 || to < 0 || to >= out.length) return out;
  out.splice(at, 1);
  out.splice(to, 0, id);
  return out;
}

// Whether an answer from `model` (`<provider>/<served name>`, or none) acts: one of three lines, by
// ROGO_DECIDE_ACT and a threshold keyed by that model — the model's own, never another's.
function actingLine(decide: ModelUseDecide, model: string | null): string {
  if (!decide.actListed) return 'Not listed in ROGO_DECIDE_ACT: its answers never act.';
  if (model !== null && decide.thresholdModels.includes(model))
    return 'Listed in ROGO_DECIDE_ACT, with a threshold for this model: it acts.';
  return 'Listed in ROGO_DECIDE_ACT, but no threshold for this model: its answers never act.';
}

// What the purpose may do with an answer from `model`, read-only.
function DecideFacts({
  decide,
  model,
}: {
  readonly decide: ModelUseDecide;
  readonly model: string | null;
}) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-[13px]">
      <dt className="text-muted-foreground">Mode</dt>
      <dd>{MODE_WORDS.get(decide.mode) ?? decide.mode}</dd>
      <dt className="text-muted-foreground">Acting</dt>
      <dd>{actingLine(decide, model)}</dd>
      <dt className="text-muted-foreground">Thresholds</dt>
      <dd>
        {decide.thresholdModels.length === 0
          ? 'None set yet, for any model.'
          : decide.thresholdModels.join(', ')}
      </dd>
    </dl>
  );
}

// The fallbacks, in order: moved up and down, removed; for a decide purpose, each with whether its
// own answer acts.
function FallbackChain({
  label,
  fallbacks,
  known,
  decide,
  onChange,
}: {
  readonly label: string;
  readonly fallbacks: readonly string[];
  readonly known: ReadonlyMap<string, ModelUseEntry>;
  readonly decide: ModelUseDecide | null;
  readonly onChange: (fallbacks: string[]) => void;
}) {
  if (fallbacks.length === 0) return null;
  return (
    <ol aria-label={`${label} fallbacks, in order`} className="flex flex-col gap-1">
      {fallbacks.map((id, index) => {
        const entry = known.get(id);
        const words = entry?.model ?? id;
        return (
          <li key={id} className="flex flex-col rounded-md border px-2 py-0.5 text-[13px]">
            <div className="flex items-center gap-1">
              <span className="w-5 tabular-nums text-muted-foreground">{index + 1}.</span>
              <span className="min-w-0 flex-1 truncate">{words}</span>
              {entry === undefined ? null : <RouteState entry={entry} />}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7 text-muted-foreground"
                aria-label={`Move ${words} up`}
                disabled={index === 0}
                onClick={() => {
                  onChange(moved(fallbacks, id, -1));
                }}
              >
                <ChevronDownIcon className="size-3.5 rotate-180" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7 text-muted-foreground"
                aria-label={`Move ${words} down`}
                disabled={index === fallbacks.length - 1}
                onClick={() => {
                  onChange(moved(fallbacks, id, 1));
                }}
              >
                <ChevronDownIcon className="size-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7 text-muted-foreground"
                aria-label={`Remove ${words}`}
                onClick={() => {
                  onChange(fallbacks.filter((each) => each !== id));
                }}
              >
                <XIcon className="size-3.5" />
              </Button>
            </div>
            {decide === null ? null : (
              <p className="pb-1 pl-6 text-xs text-muted-foreground">
                {actingLine(decide, entry?.model ?? null)}
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function UseCard({ use }: { readonly use: ModelUse }) {
  if (use.askPolicy?.selection === 'assigned') {
    return (
      <li className="flex flex-col gap-3 rounded-lg border bg-card p-4">
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">{use.label}</h3>
          <p className="text-[13px] text-muted-foreground">{use.description}</p>
        </div>
        <p className="text-[13px] text-muted-foreground">
          {use.askPolicy.evidenceTools ? 'Needs evidence tools. ' : ''}
          Uses the Ask agent assigned on the Activities page.
        </p>
        {use.inactiveReason !== undefined && (
          <p className="text-[13px] text-muted-foreground">
            Saved provider choices are inactive because this question needs evidence tools. Kept for
            history:{' '}
            {[use.entry, ...use.fallbacks]
              .flatMap((entry) => (entry === null ? [] : [entry.model]))
              .join(', ') || 'no provider models'}
            .
          </p>
        )}
        {use.askPolicy.supportPolicy?.unit != null && (
          <p className="text-[13px] text-muted-foreground">
            Execution ceiling: {use.askPolicy.supportPolicy.maxTurns}{' '}
            {use.askPolicy.supportPolicy.unit === 'model_turns' ? 'model turns' : 'tool calls'},
            including repair. Context support:{' '}
            {use.askPolicy.supportPolicy.contextTokens.toLocaleString()} tokens
            {use.askPolicy.supportPolicy.knownCapacity
              ? '.'
              : ' under the conservative unknown-capacity policy.'}
          </p>
        )}
        {use.askPolicy.refusal !== undefined && (
          <p className="text-[13px] text-muted-foreground">{use.askPolicy.refusal}</p>
        )}
      </li>
    );
  }
  return <EditableUseCard use={use} />;
}

function EditableUseCard({ use }: { readonly use: ModelUse }) {
  const api = useBrowserApi();
  const router = useRouter();
  const ids = useId();
  const modelField = `${ids}-model`;
  const fallbackField = `${ids}-fallback`;
  const savedModel = use.entry?.id ?? '';
  const savedFallbacks = use.fallbacks.map((f) => f.id);
  const [model, setModel] = useState(savedModel);
  const [fallbacks, setFallbacks] = useState<string[]>(savedFallbacks);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // Every entry a choice may show: what it may be set to, and what it is set to now (a disabled
  // entry it still names among them).
  const known = new Map<string, ModelUseEntry>();
  for (const entry of [
    ...use.candidates,
    ...(use.entry === null ? [] : [use.entry]),
    ...use.fallbacks,
  ]) {
    if (!known.has(entry.id)) known.set(entry.id, entry);
  }
  const picked = model === '' ? null : (known.get(model) ?? null);
  const addable = use.candidates.filter((c) => c.id !== model && !fallbacks.includes(c.id));
  const dirty = model !== savedModel || fallbacks.join('\n') !== savedFallbacks.join('\n');

  let placeholder = 'Add a model to fall back to…';
  if (model === '') placeholder = 'Pick a model first';
  else if (fallbacks.length >= MAX_FALLBACKS)
    placeholder = `At most ${String(MAX_FALLBACKS)} fallbacks`;
  else if (addable.length === 0) placeholder = 'No other model to add';

  const save = () => {
    setProblem(null);
    startTransition(async () => {
      try {
        await saveModelUse(api, use.id, {
          entryId: model === '' ? null : model,
          fallbackEntryIds: model === '' ? [] : fallbacks,
        });
        router.refresh();
      } catch (error) {
        setProblem(errorMessage(error, 'The save did not go through.'));
      }
    });
  };

  return (
    <li className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">{use.label}</h3>
        <p className="text-[13px] text-muted-foreground">{use.description}</p>
      </div>
      <Field>
        <Label htmlFor={modelField}>Model</Label>
        <div className="flex items-center gap-2">
          <Select
            id={modelField}
            className="min-w-0 flex-1"
            value={model}
            aria-describedby={`${modelField}-hint`}
            onChange={(event) => {
              const next = event.target.value;
              setModel(next);
              if (next === '') setFallbacks([]);
              else setFallbacks((was) => was.filter((id) => id !== next));
            }}
          >
            <option value="">None — this use asks no model</option>
            {[...known.values()].map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.model}
                {entry.state === 'disabled' ? ' (disabled)' : ''}
              </option>
            ))}
          </Select>
          {picked === null ? null : <RouteState entry={picked} />}
        </div>
        <FieldHint id={`${modelField}-hint`}>
          Any enabled model on {use.accepts.join(' or ')}. With none, every question here abstains.
        </FieldHint>
      </Field>
      <Field>
        <Label htmlFor={fallbackField}>Fall back to</Label>
        <FallbackChain
          label={use.label}
          fallbacks={fallbacks}
          known={known}
          decide={use.decide}
          onChange={setFallbacks}
        />
        <Select
          id={fallbackField}
          value=""
          disabled={model === '' || fallbacks.length >= MAX_FALLBACKS || addable.length === 0}
          aria-describedby={`${fallbackField}-hint`}
          onChange={(event) => {
            const next = event.target.value;
            if (next !== '') setFallbacks((was) => [...was, next]);
          }}
        >
          <option value="">{placeholder}</option>
          {addable.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.model}
            </option>
          ))}
        </Select>
        <FieldHint id={`${fallbackField}-hint`}>
          Asked once each, in order, when the model times out, fails or cannot be reached from here.
        </FieldHint>
      </Field>
      {use.decide === null ? null : (
        <DecideFacts decide={use.decide} model={picked?.model ?? null} />
      )}
      {problem === null ? null : (
        <Banner tone="destructive" role="alert" className="rounded-md py-1.5 text-[13px]">
          {problem}
        </Banner>
      )}
      <div className="flex items-center justify-end gap-2">
        <Button type="button" disabled={!dirty || pending} onClick={save}>
          {pending ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </li>
  );
}

export function ModelUsesView({ uses }: ModelUsesViewProps) {
  const consumers = new Map<string, ModelUse[]>();
  for (const use of uses)
    consumers.set(use.consumerLabel, [...(consumers.get(use.consumerLabel) ?? []), use]);
  return (
    <AdminPage title="Model uses" purpose={PURPOSE} purposeAsHelp>
      <div className="flex flex-col gap-6">
        {[...consumers].map(([consumer, members]) => (
          <section key={consumer} aria-label={consumer} className="flex flex-col gap-3">
            <h2 className={SUBHEAD}>{consumer}</h2>
            <ul className="flex flex-col gap-3">
              {members.map((use) => (
                <UseCard key={use.id} use={use} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </AdminPage>
  );
}
