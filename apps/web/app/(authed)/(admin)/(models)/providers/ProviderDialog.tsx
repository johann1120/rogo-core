'use client';

// Add provider / Edit provider (_plans/llm-provider-design/design.md, D2, D6, D15). A provider
// is an id, a kind, a URL on this box, the wire its models speak, whether it takes a key, the
// account settings its kind takes (a workspace, today), and the headers it sends: transport only
// — the request settings are a model's, on its entry (plan 5b.4, `_docs/model-settings.md`). The
// id, the kind, the wire and whether it takes a key never change once it exists, so an edit shows
// them as text and changes the URL, the account and the headers only; a URL is set, never
// cleared.
//
// What a kind is — its name, its default wire, the account fields it takes — is the api's
// (`GET /api/providers/kinds`, R13); the dialog reads it and restates none of it.
//
// The key is never typed here. It is `ROGO_PROVIDER_<ID>_KEY` in this box's env, named from
// the id, and the line under "Takes a key" spells it as the id is typed.

import {
  type CreateProviderBody,
  createProviderBodySchema,
  type Provider,
  type ProviderKind,
  type ProviderKindInfo,
  providerAccountSchema,
  providerIdSchema,
  providerKindSchema,
  type UpdateProviderBody,
  type Wire,
  wireSchema,
} from '@rogo/api-schemas';
import { useEffect, useId, useRef, useState } from 'react';
import { type HeaderRow, headerRowsOf, readHeaders, sameJson } from '@/models/lib/modelSettings';
import {
  addProvider,
  changeProvider,
  failureWords,
  keyEnvOf,
  validationIssuesOf,
} from '@/models/lib/providersClient';
import { kindName, takesAccountField, WIRE_LABEL, wireWords } from '@/models/lib/providerWords';
import { Button } from '@/shared/components/ui/button';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { Dialog } from '@/shared/components/ui/dialog';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import { Select } from '@/shared/components/ui/select';
import { BrowserApiError, useBrowserApi } from '@/shared/lib/browserApi';

import { HeadersField } from './HeadersField';

export interface ProviderDraft {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly baseUrl: string;
  readonly wire: Wire;
  readonly keyed: boolean;
  /** Sent only for a kind the api says takes it. */
  readonly workspace: string;
  readonly headers: readonly HeaderRow[];
}

type ProviderField = 'id' | 'kind' | 'baseUrl' | 'wire' | 'workspace' | 'headers';
export type ProviderProblems = Partial<Record<ProviderField, string>>;

/** What a new provider's id-derived key line says. */
export function keyLineOf(id: string, keyed: boolean): string {
  const variable = keyEnvOf(id.trim() === '' ? '<id>' : id.trim());
  return keyed
    ? `Rogo sends ${variable} from this box’s env. Set it in the env file and restart the api and the worker; it is never typed here.`
    : `No key is sent. A key would be ${variable} in this box’s env.`;
}

/**
 * The form's own checks, in the page's words; the api holds the same rules. `provider` is the
 * one being edited, absent for a new one; `others` every other provider.
 */
export function providerDraftProblems(
  draft: ProviderDraft,
  provider: Provider | undefined,
  others: readonly Provider[],
  kinds: readonly ProviderKindInfo[],
): ProviderProblems {
  const headers = readHeaders(draft.headers);
  const found: [ProviderField, string | undefined][] = [
    ['id', provider === undefined ? idProblem(draft.id, others) : undefined],
    ['baseUrl', urlProblem(draft.baseUrl, provider)],
    [
      'workspace',
      takesAccountField(kinds, draft.kind, 'workspace')
        ? workspaceProblem(draft.workspace)
        : undefined,
    ],
    ['headers', headers.ok ? undefined : headers.problem],
  ];
  return Object.fromEntries(found.filter(([, problem]) => problem !== undefined));
}

function firstMessage(error: { issues: readonly { message: string }[] }, fallback: string): string {
  return error.issues[0]?.message ?? fallback;
}

function idProblem(typed: string, others: readonly Provider[]): string | undefined {
  const id = typed.trim();
  if (id === '') return 'Name the provider: it is also its key’s variable.';
  const shape = providerIdSchema.safeParse(id);
  if (!shape.success) return firstMessage(shape.error, 'Check the id.');
  return others.some((other) => other.id === id) ? 'A provider has this id.' : undefined;
}

// A new provider needs a URL; one that has a URL keeps one (it is changed, never cleared).
function urlProblem(typed: string, provider: Provider | undefined): string | undefined {
  const url = typed.trim();
  if (url === '') {
    if (provider === undefined) return 'Give the URL its API is served at.';
    return provider.baseUrl === null ? undefined : 'A URL is changed, never cleared.';
  }
  const shape = createProviderBodySchema.shape.baseUrl.safeParse(url);
  return shape.success ? undefined : firstMessage(shape.error, 'Check the URL.');
}

// The workspace is optional: blank is no workspace.
function workspaceProblem(typed: string): string | undefined {
  const workspace = typed.trim();
  if (workspace === '') return undefined;
  const shape = providerAccountSchema.safeParse({ workspace });
  return shape.success ? undefined : firstMessage(shape.error, 'Check the workspace.');
}

// The account an edit sends: only for a kind that takes one, only when the workspace changed;
// a cleared workspace sends an empty account.
function accountChange(
  provider: Provider,
  draft: ProviderDraft,
  kinds: readonly ProviderKindInfo[],
): Pick<UpdateProviderBody, 'account'> {
  const workspace = draft.workspace.trim();
  if (!takesAccountField(kinds, provider.kind, 'workspace')) return {};
  if (workspace === (provider.account.workspace ?? '')) return {};
  return { account: workspace === '' ? {} : { workspace } };
}

// The headers an edit sends: all of them, only when they changed; none left is no headers.
function headersChange(
  provider: Provider,
  rows: readonly HeaderRow[],
): Pick<UpdateProviderBody, 'settings'> {
  const read = readHeaders(rows);
  if (!read.ok || sameJson(read.headers, provider.settings.headers ?? {})) return {};
  return { settings: Object.keys(read.headers).length === 0 ? {} : { headers: read.headers } };
}

// An edit's body: what differs from the provider as it is. Null when nothing does.
function changesOf(
  provider: Provider,
  draft: ProviderDraft,
  kinds: readonly ProviderKindInfo[],
): UpdateProviderBody | null {
  const url = draft.baseUrl.trim();
  const body: UpdateProviderBody = {
    ...(url !== '' && url !== provider.baseUrl && { baseUrl: url }),
    ...accountChange(provider, draft, kinds),
    ...headersChange(provider, draft.headers),
  };
  return Object.keys(body).length === 0 ? null : body;
}

// The api's refusals, under the field they are about: 409 is the id; a body issue names its
// field (`settings.headers.Authorization` is the headers).
const FIELD_OF_PATH = new Map<string, ProviderField>([
  ['id', 'id'],
  ['kind', 'kind'],
  ['baseUrl', 'baseUrl'],
  ['wire', 'wire'],
  ['account', 'workspace'],
]);

function refusalProblems(error: unknown, adding: boolean): ProviderProblems | null {
  if (adding && error instanceof BrowserApiError && error.status === 409) {
    return { id: 'A provider has this id.' };
  }
  const problems: ProviderProblems = {};
  for (const [path, message] of validationIssuesOf(error)) {
    const [first] = path;
    const field = first === 'settings' ? 'headers' : FIELD_OF_PATH.get(String(first));
    // eslint-disable-next-line security/detect-object-injection -- a field of the closed union
    if (field !== undefined) problems[field] ??= message;
  }
  return Object.keys(problems).length === 0 ? null : problems;
}

// The kind decides how its account field is sent; the form only says what it is.
const WORKSPACE_HINT =
  'The account’s workspace id, sent with every request; the region is in the URL.';
const URL_HINT = 'This box’s. The next run sends its requests, and its key, to this host.';

// The form as it opens: for a new provider the first kind the api lists, on that kind's default
// wire, with no key; else the provider.
function draftOf(
  provider: Provider | undefined,
  kinds: readonly ProviderKindInfo[],
): ProviderDraft {
  if (provider === undefined) {
    const [first] = kinds;
    return {
      id: '',
      // With no kind listed, the schema's own first kind and default wire stand in.
      kind: first?.kind ?? providerKindSchema.parse(providerKindSchema.options[0]),
      baseUrl: '',
      wire: first?.defaultWire ?? wireSchema.parse(wireSchema.options[0]),
      keyed: false,
      workspace: '',
      headers: [],
    };
  }
  return {
    id: provider.id,
    kind: provider.kind,
    baseUrl: provider.baseUrl ?? '',
    wire: provider.wire,
    keyed: provider.keyed,
    workspace: provider.account.workspace ?? '',
    headers: headerRowsOf(provider.settings.headers),
  };
}

// A new provider's body: the account only for a kind that takes one and a workspace typed,
// the headers only when there are any.
function newProviderBody(
  draft: ProviderDraft,
  kinds: readonly ProviderKindInfo[],
): CreateProviderBody {
  const workspace = draft.workspace.trim();
  const headers = readHeaders(draft.headers);
  return {
    id: draft.id.trim(),
    kind: draft.kind,
    baseUrl: draft.baseUrl.trim(),
    wire: draft.wire,
    keyed: draft.keyed,
    ...(takesAccountField(kinds, draft.kind, 'workspace') &&
      workspace !== '' && { account: { workspace } }),
    ...(headers.ok &&
      Object.keys(headers.headers).length > 0 && { settings: { headers: headers.headers } }),
  };
}

// What an edit shows as text: what never changes once a provider exists.
function FixedFacts({
  provider,
  kinds,
}: {
  readonly provider: Provider;
  readonly kinds: readonly ProviderKindInfo[];
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
        <dt className="text-muted-foreground">Id</dt>
        <dd className="font-mono">{provider.id}</dd>
        <dt className="text-muted-foreground">Kind</dt>
        <dd>{kindName(kinds, provider.kind)}</dd>
        <dt className="text-muted-foreground">Wire</dt>
        <dd>{wireWords(provider.wire)}</dd>
        <dt className="text-muted-foreground">Key</dt>
        <dd>
          {provider.keyed ? (
            <>
              <code className="font-mono text-xs">{provider.keyEnv}</code>
              {provider.keySet ? ' set on this box' : ' missing on this box'}
            </>
          ) : (
            'not needed'
          )}
        </dd>
      </dl>
      <p className="text-xs text-muted-foreground">
        The id, the kind, the wire and whether it takes a key never change.
      </p>
    </div>
  );
}

export function ProviderDialog({
  open,
  provider,
  providers,
  kinds,
  onClose,
  onSaved,
}: {
  /** Kept mounted once closed, so the dialog closes itself and gives focus back. */
  readonly open: boolean;
  /** The provider to edit; absent to add one. */
  readonly provider?: Provider | undefined;
  /** Every provider: an id another one has is refused before it is sent. */
  readonly providers: readonly Provider[];
  /** Every kind the api knows (`GET /api/providers/kinds`): names, default wires, account fields. */
  readonly kinds: readonly ProviderKindInfo[];
  readonly onClose: () => void;
  readonly onSaved: (saved: Provider, added: boolean) => void;
}) {
  const api = useBrowserApi();
  const ids = useId();
  const firstRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<ProviderDraft>(() => draftOf(provider, kinds));
  const [problems, setProblems] = useState<ProviderProblems>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // The dialog has opened by now (its effect runs first): the first field takes focus.
  useEffect(() => {
    if (open) firstRef.current?.focus();
  }, [open]);

  const set = (change: Partial<ProviderDraft>): void => {
    setDraft((was) => ({ ...was, ...change }));
  };

  const others = providers.filter((other) => other.id !== provider?.id);

  // Null when an edit changed nothing: there is nothing to send.
  const persist = async (): Promise<Provider | null> => {
    if (provider === undefined) return addProvider(api, newProviderBody(draft, kinds));
    const body = changesOf(provider, draft, kinds);
    return body === null ? null : changeProvider(api, provider.id, body);
  };

  const save = async (): Promise<void> => {
    const found = providerDraftProblems(draft, provider, others, kinds);
    setProblems(found);
    setFailure(null);
    if (Object.keys(found).length > 0) return;
    setSaving(true);
    try {
      const saved = await persist();
      setSaving(false);
      if (saved === null) onClose();
      else onSaved(saved, provider === undefined);
    } catch (error) {
      setSaving(false);
      const refused = refusalProblems(error, provider === undefined);
      if (refused === null) setFailure(failureWords(error));
      else setProblems(refused);
    }
  };

  const hintOf = (field: 'id' | 'baseUrl' | 'workspace', hint: string) => {
    // eslint-disable-next-line security/detect-object-injection -- a field of the closed union
    const problem = problems[field];
    return problem === undefined ? (
      <FieldHint id={`${ids}-${field}-hint`}>{hint}</FieldHint>
    ) : (
      <FieldHint id={`${ids}-${field}-hint`} tone="error">
        {problem}
      </FieldHint>
    );
  };

  const idField = `${ids}-id`;
  const kindField = `${ids}-kind`;
  const wireField = `${ids}-wire`;
  // The wires the picked kind has built (its formats) and its default wire — a decision model's
  // kind builds no format and speaks only its default (jev 2.1); every wire while the kinds are
  // unknown.
  const pickedKind = kinds.find((each) => each.kind === draft.kind);
  const builtWires =
    pickedKind === undefined
      ? null
      : [...pickedKind.formats.map((format) => format.wire), pickedKind.defaultWire];
  const urlField = `${ids}-url`;
  const workspaceField = `${ids}-workspace`;
  const takesWorkspace = takesAccountField(kinds, draft.kind, 'workspace');

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={
        <span id={`${ids}-title`}>
          {provider === undefined ? 'Add provider' : `Edit ${provider.id}`}
        </span>
      }
      aria-labelledby={`${ids}-title`}
      className="w-[min(34rem,90vw)]"
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        className="flex flex-col gap-4"
      >
        <div className="flex flex-col gap-3">
          {provider === undefined ? (
            <>
              <Field>
                <Label htmlFor={idField}>Id</Label>
                <Input
                  ref={firstRef}
                  id={idField}
                  value={draft.id}
                  maxLength={64}
                  placeholder="e.g. splash"
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono text-[13px]"
                  aria-invalid={problems.id === undefined ? undefined : true}
                  aria-describedby={`${ids}-id-hint`}
                  onChange={(event) => {
                    set({ id: event.target.value });
                  }}
                />
                {hintOf(
                  'id',
                  'Lowercase letters, digits and underscores. It names agents and the key, and never changes.',
                )}
              </Field>
              <Field>
                <Label htmlFor={kindField}>Kind</Label>
                <Select
                  id={kindField}
                  value={draft.kind}
                  onChange={(event) => {
                    const info = kinds.find((each) => each.kind === event.target.value);
                    // A kind brings its default wire; the wire can still be picked after.
                    if (info !== undefined) set({ kind: info.kind, wire: info.defaultWire });
                  }}
                >
                  {kinds.map((info) => (
                    <option key={info.kind} value={info.kind}>
                      {info.displayName}
                    </option>
                  ))}
                </Select>
                <FieldHint>How Rogo talks to it. Never changes.</FieldHint>
              </Field>
              <Field>
                <Label htmlFor={wireField}>Wire</Label>
                <Select
                  id={wireField}
                  value={draft.wire}
                  aria-describedby={`${ids}-wire-hint`}
                  onChange={(event) => {
                    const wire = wireSchema.safeParse(event.target.value);
                    if (wire.success) set({ wire: wire.data });
                  }}
                >
                  {wireSchema.options
                    .filter((wire) => builtWires === null || builtWires.includes(wire))
                    .map((wire) => (
                      <option key={wire} value={wire}>
                        {WIRE_LABEL.get(wire) ?? wire}
                      </option>
                    ))}
                </Select>
                <FieldHint id={`${ids}-wire-hint`}>
                  The API its models speak, unless a model says otherwise — one its kind has built.
                  Never changes. On Anthropic Messages the URL is the host root, without /v1.
                </FieldHint>
              </Field>
            </>
          ) : (
            <FixedFacts provider={provider} kinds={kinds} />
          )}
          <Field>
            <Label htmlFor={urlField}>URL</Label>
            <Input
              {...(provider !== undefined && { ref: firstRef })}
              id={urlField}
              value={draft.baseUrl}
              maxLength={500}
              placeholder="https://host:port/v1"
              autoComplete="off"
              spellCheck={false}
              className="font-mono text-[13px]"
              aria-invalid={problems.baseUrl === undefined ? undefined : true}
              aria-describedby={`${ids}-baseUrl-hint`}
              onChange={(event) => {
                set({ baseUrl: event.target.value });
              }}
            />
            {hintOf('baseUrl', URL_HINT)}
          </Field>
          {takesWorkspace ? (
            <Field>
              <Label htmlFor={workspaceField}>Workspace</Label>
              <Input
                id={workspaceField}
                value={draft.workspace}
                maxLength={200}
                placeholder="optional"
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-[13px]"
                aria-invalid={problems.workspace === undefined ? undefined : true}
                aria-describedby={`${ids}-workspace-hint`}
                onChange={(event) => {
                  set({ workspace: event.target.value });
                }}
              />
              {hintOf('workspace', WORKSPACE_HINT)}
            </Field>
          ) : null}
          {provider === undefined ? (
            <Field>
              <Checkbox
                label="Takes a key"
                checked={draft.keyed}
                aria-describedby={`${ids}-key-hint`}
                onCheckedChange={(keyed) => {
                  set({ keyed });
                }}
              />
              <FieldHint id={`${ids}-key-hint`}>{keyLineOf(draft.id, draft.keyed)}</FieldHint>
            </Field>
          ) : null}
          <HeadersField
            idPrefix={ids}
            of="provider"
            rows={draft.headers}
            problem={problems.headers}
            onChange={(headers) => {
              set({ headers });
            }}
          />
        </div>
        {failure === null ? null : (
          <FieldHint tone="error" role="alert">
            {failure}
          </FieldHint>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={saving}>
            {provider === undefined ? 'Add provider' : 'Save'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
