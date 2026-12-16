'use client';

// The Settings page (_plans/settings-registry/settings-registry.md, 4.2): every declared setting at
// one scope, generated from its descriptor (2.1) — one section per owning functional area, one card
// per setting, its control by kind (a whole number or a number typed as text, true/false and an
// enum picked, text with its length, a list one per line). Under each: the default, the value in
// force here and where it came from (the default, an env variable, global, this customer, …), when
// a change takes effect (1.7) and, after a refused save, why. A page-only setting (1.6) and one this
// scope may not hold (1.2) are shown read-only, with the value in force. Save and Reset (when an
// override is stored here) read the page again; History loads on open.
//
// The scope is in the URL, so the server reads the list at it: Global, the customer in the header
// or one of its repositories. Overrides nothing resolves (2.7) are listed above.

import type {
  SettingChangeWire,
  SettingDescriptor,
  SettingScopeWire,
  SettingUnresolvedWire,
  SettingViewWire,
} from '@rogo/api-schemas';
import { useRouter } from 'next/navigation';
import { type ReactNode, useId, useState, useTransition } from 'react';
import {
  resetSetting,
  saveSetting,
  settingHistory,
  settingProblemOf,
  settingScopeQuery,
} from '@/platform/lib/settingsClient';
import { AdminPage } from '@/shared/components/admin/AdminPage';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import { LocalTime } from '@/shared/components/ui/local-time';
import { Select } from '@/shared/components/ui/select';
import { Textarea } from '@/shared/components/ui/textarea';
import { useBrowserApi } from '@/shared/lib/browserApi';

import {
  changeText,
  defaultHint,
  effectHint,
  effectiveHint,
  fieldTextOf,
  inputModeOf,
  PURPOSE,
  parseFieldText,
  readOnlyReason,
  type ScopeChoice,
  scopeWords,
  settingFieldId,
  unresolvedReasonWords,
  valueText,
} from './settingsModel';

export interface SettingsViewProps {
  // The scope the page shows.
  readonly scope: SettingScopeWire;
  // What the picker offers: Global, the header customer, its repositories.
  readonly scopes: readonly ScopeChoice[];
  // The URL named a scope the header customer does not offer; global is shown instead.
  readonly notOffered: string | null;
  readonly settings: readonly SettingViewWire[];
  readonly unresolved: readonly SettingUnresolvedWire[];
}

const SUBHEAD = 'text-xs font-medium uppercase tracking-wide text-muted-foreground';

function scopeValue(scope: SettingScopeWire): string {
  return scope.id === null ? scope.level : `${scope.level}:${scope.id}`;
}

function ScopePicker({
  scope,
  scopes,
}: {
  readonly scope: SettingScopeWire;
  readonly scopes: readonly ScopeChoice[];
}) {
  const router = useRouter();
  const id = useId();
  const field = `${id}-scope`;
  const label = (choice: ScopeChoice) => {
    if (choice.scope.level === 'customer') return `Customer: ${choice.name}`;
    if (choice.scope.level === 'repository') return `Repository: ${choice.name}`;
    return choice.name;
  };
  return (
    <Field className="max-w-md">
      <Label htmlFor={field}>Scope</Label>
      <Select
        id={field}
        value={scopeValue(scope)}
        aria-describedby={`${field}-hint`}
        onChange={(event) => {
          const choice = scopes.find((s) => scopeValue(s.scope) === event.target.value);
          if (choice === undefined) return;
          // The customer is the header's: only a repository's id goes in the URL.
          const query = new URLSearchParams({ level: choice.scope.level });
          if (choice.scope.level === 'repository') query.set('id', choice.scope.id);
          router.push(
            choice.scope.level === 'global' ? '/settings' : `/settings?${query.toString()}`,
          );
        }}
      >
        {scopes.map((choice) => (
          <option key={scopeValue(choice.scope)} value={scopeValue(choice.scope)}>
            {label(choice)}
          </option>
        ))}
      </Select>
      <FieldHint id={`${field}-hint`}>
        An override saved for a repository wins over its customer's, which wins over global.
      </FieldHint>
    </Field>
  );
}

function Unresolved({
  unresolved,
  names,
}: {
  readonly unresolved: readonly SettingUnresolvedWire[];
  readonly names: ReadonlyMap<string, string>;
}) {
  if (unresolved.length === 0) return null;
  return (
    <Banner tone="warning" role="status" aria-label="Overrides nothing resolves">
      <p className="font-medium">
        {unresolved.length === 1
          ? 'One stored override resolves for no setting; nothing reads it.'
          : `${String(unresolved.length)} stored overrides resolve for no setting; nothing reads them.`}
      </p>
      <ul className="flex flex-col gap-0.5 pt-1">
        {unresolved.map((row) => (
          <li key={`${row.key}-${scopeValue(row.scope)}`}>
            <code className="font-mono text-xs">{row.key}</code> at {scopeWords(row.scope, names)} (
            {valueText(row.value)}): {unresolvedReasonWords(row.reason)}.
          </li>
        ))}
      </ul>
    </Banner>
  );
}

type HistoryState =
  | { readonly state: 'idle' | 'loading' }
  | { readonly state: 'loaded'; readonly rows: readonly SettingChangeWire[] }
  | { readonly state: 'failed'; readonly problem: string };

function History({
  setting,
  names,
}: {
  readonly setting: SettingDescriptor;
  readonly names: ReadonlyMap<string, string>;
}) {
  const api = useBrowserApi();
  const [history, setHistory] = useState<HistoryState>({ state: 'idle' });

  const load = () => {
    setHistory({ state: 'loading' });
    settingHistory(api, setting.key).then(
      (rows) => {
        setHistory({ state: 'loaded', rows });
      },
      (error: unknown) => {
        setHistory({ state: 'failed', problem: settingProblemOf(error) });
      },
    );
  };

  let body: ReactNode;
  if (history.state === 'failed') {
    body = <FieldHint tone="error">{`Could not load the history: ${history.problem}`}</FieldHint>;
  } else if (history.state === 'loaded') {
    body =
      history.rows.length === 0 ? (
        <FieldHint>Never changed.</FieldHint>
      ) : (
        <ul aria-label={`${setting.key} history`} className="flex flex-col gap-1 text-[13px]">
          {history.rows.map((row) => (
            <li
              key={`${row.changedAt}-${scopeValue(row.scope)}-${row.key}`}
              className="flex flex-wrap gap-x-2"
            >
              <span className="text-muted-foreground">
                <LocalTime iso={row.changedAt} style="datetime" />
              </span>
              <span>{row.changedBy}</span>
              <span className="text-muted-foreground">{scopeWords(row.scope, names)}</span>
              <span>
                {changeText(row.before)} → {changeText(row.after)}
              </span>
              {row.key === setting.key ? null : (
                <span className="text-muted-foreground">
                  as <code className="font-mono text-xs">{row.key}</code>
                </span>
              )}
            </li>
          ))}
        </ul>
      );
  } else {
    body = <FieldHint>Loading…</FieldHint>;
  }

  return (
    <Disclosure
      summary="History"
      summaryClassName="text-xs text-muted-foreground"
      onToggle={(open) => {
        if (open && history.state !== 'loaded' && history.state !== 'loading') load();
      }}
    >
      <div className="pt-2">{body}</div>
    </Disclosure>
  );
}

function Control({
  id,
  setting,
  effective,
  text,
  invalid,
  describedBy,
  onChange,
}: {
  readonly id: string;
  readonly setting: SettingDescriptor;
  readonly effective: string;
  readonly text: string;
  readonly invalid: boolean;
  readonly describedBy: string;
  readonly onChange: (text: string) => void;
}) {
  const shared = {
    id,
    'aria-invalid': invalid ? true : undefined,
    'aria-describedby': describedBy,
  } as const;
  const inherit = `Inherit (${effective})`;
  switch (setting.kind) {
    case 'boolean':
    case 'enum': {
      const options = setting.kind === 'boolean' ? ['true', 'false'] : (setting.options ?? []);
      return (
        <Select
          {...shared}
          value={text}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        >
          <option value="">{inherit}</option>
          {options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </Select>
      );
    }
    case 'string_list': {
      return (
        <Textarea
          {...shared}
          rows={3}
          value={text}
          placeholder={inherit}
          spellCheck={false}
          className="font-mono text-xs leading-5"
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      );
    }
    case 'string': {
      return (
        <Input
          {...shared}
          value={text}
          placeholder={inherit}
          autoComplete="off"
          {...(setting.maxLength !== null && { maxLength: setting.maxLength })}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      );
    }
    case 'integer':
    case 'number': {
      return (
        <Input
          {...shared}
          value={text}
          inputMode={inputModeOf(setting)}
          placeholder={inherit}
          autoComplete="off"
          spellCheck={false}
          className="font-mono text-[13px]"
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      );
    }
  }
}

// The override stored at this scope: who saved it when, or that resolution passes over it.
function LocalHint({
  id,
  local,
  ignored,
}: {
  readonly id: string;
  readonly local: NonNullable<SettingViewWire['local']>;
  readonly ignored: boolean;
}) {
  if (ignored)
    return (
      <FieldHint id={id} tone="error">
        {`The value saved here (${valueText(local.value)}) is not one this setting accepts now, so it is ignored.`}
      </FieldHint>
    );
  return (
    <FieldHint id={id}>
      Saved here by {local.changedBy}, <LocalTime iso={local.changedAt} style="datetime" />.
    </FieldHint>
  );
}

function SettingCard({
  view,
  scope,
  names,
}: {
  readonly view: SettingViewWire;
  readonly scope: SettingScopeWire;
  readonly names: ReadonlyMap<string, string>;
}) {
  const api = useBrowserApi();
  const router = useRouter();
  const { setting, local } = view;
  const id = settingFieldId(setting.key, scope);
  const savedText = local === null ? '' : fieldTextOf(local.value);
  const [text, setText] = useState(savedText);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const readOnly = readOnlyReason(setting, scope);
  const effective = valueText(view.effective);
  // An override stored here that resolution passes over: the declaration refuses it now.
  const ignored =
    local !== null &&
    !(
      view.source.from === 'override' &&
      view.source.scope.level === scope.level &&
      view.source.scope.id === scope.id
    );
  // A blank field is no value, except for a list (an empty list) and text (empty text).
  const blank = text.trim() === '' && setting.kind !== 'string_list' && setting.kind !== 'string';
  const dirty = text !== savedText && !blank;

  const hints = {
    default: `${id}-default`,
    effective: `${id}-effective`,
    effect: `${id}-effect`,
    local: `${id}-local`,
    problem: `${id}-problem`,
  };
  const describedBy = [
    hints.default,
    hints.effective,
    hints.effect,
    ...(local === null ? [] : [hints.local]),
    ...(problem === null ? [] : [hints.problem]),
  ].join(' ');

  const save = () => {
    const parsed = parseFieldText(setting, text);
    if (!parsed.ok) {
      setProblem(parsed.problem);
      return;
    }
    setProblem(null);
    startTransition(async () => {
      try {
        await saveSetting(api, setting.key, scope, parsed.value);
        router.refresh();
      } catch (error) {
        setProblem(settingProblemOf(error));
      }
    });
  };

  const reset = () => {
    setProblem(null);
    startTransition(async () => {
      try {
        await resetSetting(api, setting.key, scope);
        setText('');
        router.refresh();
      } catch (error) {
        setProblem(settingProblemOf(error));
      }
    });
  };

  return (
    <li className="flex flex-col gap-3 rounded-lg border bg-card p-4" data-setting={setting.key}>
      <Field>
        <Label htmlFor={id}>{setting.key}</Label>
        <p className="text-[13px] text-muted-foreground">{setting.description}</p>
        <div className="flex flex-wrap items-start gap-2">
          <div className="min-w-0 flex-1">
            {readOnly === null ? (
              <Control
                id={id}
                setting={setting}
                effective={effective}
                text={text}
                invalid={problem !== null}
                describedBy={describedBy}
                onChange={(next) => {
                  setText(next);
                  setProblem(null);
                }}
              />
            ) : (
              <Input
                id={id}
                readOnly
                value={effective}
                aria-describedby={describedBy}
                className="font-mono text-[13px]"
              />
            )}
          </div>
          {readOnly === null ? (
            <Button type="button" disabled={!dirty || pending} onClick={save}>
              {pending ? 'Saving…' : 'Save'}
            </Button>
          ) : null}
          {local === null ? null : (
            <Button type="button" variant="outline" disabled={pending} onClick={reset}>
              Reset
            </Button>
          )}
        </div>
        {problem === null ? null : (
          <FieldHint id={hints.problem} tone="error" role="alert">
            {problem}
          </FieldHint>
        )}
        <FieldHint id={hints.default}>{defaultHint(setting)}</FieldHint>
        <FieldHint id={hints.effective}>
          {effectiveHint(view.effective, view.source, scope, names)}
        </FieldHint>
        {local === null ? null : <LocalHint id={hints.local} local={local} ignored={ignored} />}
        <FieldHint id={hints.effect}>{readOnly ?? effectHint(setting.effect)}</FieldHint>
      </Field>
      <History setting={setting} names={names} />
    </li>
  );
}

export function SettingsView({
  scope,
  scopes,
  notOffered,
  settings,
  unresolved,
}: SettingsViewProps) {
  const names = new Map<string, string>();
  for (const choice of scopes)
    if (choice.scope.id !== null) names.set(choice.scope.id, choice.name);

  const owners = new Map<string, SettingViewWire[]>();
  for (const view of settings)
    owners.set(view.setting.owner, [...(owners.get(view.setting.owner) ?? []), view]);

  return (
    <AdminPage title="Settings" purpose={PURPOSE}>
      <div className="flex flex-col gap-6">
        <ScopePicker scope={scope} scopes={scopes} />
        {notOffered === null ? null : (
          <Banner tone="info" role="status">
            {notOffered} Showing global.
          </Banner>
        )}
        <Unresolved unresolved={unresolved} names={names} />
        {settings.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">No setting is declared yet.</p>
        ) : (
          [...owners].map(([owner, members]) => (
            <section key={owner} aria-label={owner} className="flex flex-col gap-3">
              <h2 className={SUBHEAD}>{owner}</h2>
              <ul className="flex flex-col gap-3">
                {members.map((view) => (
                  <SettingCard
                    key={`${view.setting.key}-${settingScopeQuery(scope)}`}
                    view={view}
                    scope={scope}
                    names={names}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </AdminPage>
  );
}
