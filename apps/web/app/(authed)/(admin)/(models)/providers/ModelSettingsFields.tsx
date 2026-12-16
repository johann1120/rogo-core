'use client';

// A model entry's request settings (`_docs/model-settings.md`; llm-provider-design plan 5b.8):
// one typed field per setting its kind declares on the wire it speaks, narrowed by what the
// provider lists the model takes — a number with its range, true or false, a list one item per
// line, an object as JSON. A blank field sends nothing. A setting stored before the model stopped
// taking it is shown apart, as stored, and can only be removed. The headers follow, a list.

import type { SettingDeclaration, Wire } from '@rogo/api-schemas';
import {
  type SettingsDraft,
  type SettingsProblems,
  settingField,
  settingHint,
  settingTextOf,
} from '@/models/lib/modelSettings';
import { wireWords } from '@/models/lib/providerWords';
import { Button } from '@/shared/components/ui/button';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import { Select } from '@/shared/components/ui/select';
import { Textarea } from '@/shared/components/ui/textarea';
import { cn } from '@/shared/lib/utils';

import { HeadersField } from './HeadersField';

function problemOf(problems: SettingsProblems, key: string): string | undefined {
  return problems[settingField(key)];
}

// A minus sign is on no phone's number pad, so a field that takes one is typed as text.
function inputModeOf(declared: SettingDeclaration): 'numeric' | 'decimal' | 'text' {
  if (declared.min === null || declared.min < 0) return 'text';
  return declared.type === 'integer' ? 'numeric' : 'decimal';
}

function Control({
  id,
  declared,
  text,
  invalid,
  onChange,
}: {
  readonly id: string;
  readonly declared: SettingDeclaration;
  readonly text: string;
  readonly invalid: boolean;
  readonly onChange: (text: string) => void;
}) {
  const shared = {
    id,
    'aria-invalid': invalid ? true : undefined,
    'aria-describedby': `${id}-hint`,
  } as const;
  switch (declared.type) {
    case 'boolean': {
      return (
        <Select
          {...shared}
          value={text}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        >
          <option value="">not sent</option>
          <option value="true">true</option>
          <option value="false">false</option>
        </Select>
      );
    }
    case 'string_list':
    case 'object': {
      return (
        <Textarea
          {...shared}
          rows={declared.type === 'object' ? 3 : 2}
          value={text}
          placeholder={
            declared.type === 'object' ? 'a JSON object; not sent' : 'one per line; not sent'
          }
          spellCheck={false}
          className="font-mono text-xs leading-5"
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      );
    }
    case 'number':
    case 'integer': {
      return (
        <Input
          {...shared}
          value={text}
          inputMode={inputModeOf(declared)}
          placeholder="not sent"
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

function KeptSettings({
  draft,
  problems,
  onChange,
}: {
  readonly draft: SettingsDraft;
  readonly problems: SettingsProblems;
  readonly onChange: (draft: SettingsDraft) => void;
}) {
  if (draft.kept.size === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <ul aria-label="No longer taken" className="flex flex-col gap-1.5">
        {[...draft.kept].map(([key, value]) => {
          const problem = problemOf(problems, key);
          return (
            <li key={key} className="flex flex-col gap-1">
              <div className="flex items-center gap-2 rounded-md border border-warning/30 bg-warning/10 py-0.5 pr-0.5 pl-2 text-[13px]">
                <code className="font-mono text-xs">{key}</code>
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
                  {settingTextOf(value)}
                </span>
                <span className="shrink-0 text-xs text-warning">no longer taken</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove ${key}`}
                  onClick={() => {
                    const kept = new Map(draft.kept);
                    kept.delete(key);
                    onChange({ ...draft, kept });
                  }}
                >
                  Remove
                </Button>
              </div>
              {problem === undefined ? null : <FieldHint tone="error">{problem}</FieldHint>}
            </li>
          );
        })}
      </ul>
      <FieldHint>
        Stored before this model stopped taking them; the readiness check reports them. Remove them
        to save new settings.
      </FieldHint>
    </div>
  );
}

// What the settings are, above them: none declared on this wire, or which are offered.
function introOf(
  providerId: string,
  kindName: string,
  wire: Wire,
  declares: boolean,
  narrowed: boolean,
): string {
  if (!declares) return `${kindName} takes no request settings on ${wireWords(wire)} yet.`;
  const sent = 'Sent with every request for this model. A blank field is not sent.';
  return narrowed ? `${sent} Only what ${providerId} lists for this model is offered.` : sent;
}

export function ModelSettingsFields({
  idPrefix,
  providerId,
  kindName,
  wire,
  declared,
  taken,
  narrowed,
  draft,
  problems,
  onChange,
}: {
  /** Unique within the page: the fields' ids start with it. */
  readonly idPrefix: string;
  readonly providerId: string;
  readonly kindName: string;
  /** The wire the entry speaks: its kind declares settings per wire. */
  readonly wire: Wire;
  /** Every setting the kind declares on the wire. */
  readonly declared: readonly SettingDeclaration[];
  /** The ones this model takes: a field each. */
  readonly taken: readonly SettingDeclaration[];
  /** Whether the provider listed what the model takes. */
  readonly narrowed: boolean;
  readonly draft: SettingsDraft;
  readonly problems: SettingsProblems;
  readonly onChange: (draft: SettingsDraft) => void;
}) {
  const introId = `${idPrefix}-settings-hint`;
  const intro = introOf(providerId, kindName, wire, declared.length > 0, narrowed);

  return (
    <>
      <fieldset className="flex flex-col gap-3" aria-describedby={introId}>
        <legend className="mb-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
          Settings
        </legend>
        {problems.body === undefined ? (
          <FieldHint id={introId}>{intro}</FieldHint>
        ) : (
          <FieldHint id={introId} tone="error">
            {problems.body}
          </FieldHint>
        )}
        {taken.length === 0 ? null : (
          <div className="grid gap-3 sm:grid-cols-2">
            {taken.map((setting) => {
              const id = `${idPrefix}-setting-${setting.key}`;
              const problem = problemOf(problems, setting.key);
              const wide = setting.type === 'string_list' || setting.type === 'object';
              return (
                <Field key={setting.key} className={cn(wide && 'sm:col-span-2')}>
                  <Label htmlFor={id}>{setting.key}</Label>
                  <Control
                    id={id}
                    declared={setting}
                    text={draft.body.get(setting.key) ?? ''}
                    invalid={problem !== undefined}
                    onChange={(text) => {
                      onChange({ ...draft, body: new Map(draft.body).set(setting.key, text) });
                    }}
                  />
                  <FieldHint id={`${id}-hint`} {...(problem !== undefined && { tone: 'error' })}>
                    {problem ?? settingHint(setting)}
                  </FieldHint>
                </Field>
              );
            })}
          </div>
        )}
        <KeptSettings draft={draft} problems={problems} onChange={onChange} />
      </fieldset>
      <HeadersField
        idPrefix={idPrefix}
        of="entry"
        rows={draft.headers}
        problem={problems.headers}
        onChange={(headers) => {
          onChange({ ...draft, headers });
        }}
      />
    </>
  );
}
