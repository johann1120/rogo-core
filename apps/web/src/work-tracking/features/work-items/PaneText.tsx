'use client';

// The pane's text, in the kind's own words
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 2, "Text"):
// the description labelled per kind, what the kind must say (a Bug's what
// should happen, Tech debt's cost), "Done when" on every kind but an
// Initiative, then the rest (a Bug's steps). Each long field is an inline
// `MarkdownEditor` with a one-line hint under its label and its message under
// it. The fields a kind may add later (an Epic's out of scope, a Bug's
// evidence…) are folded behind "+ label" buttons, and always shown once
// filled — or once Assist suggests a value for one (CR-13), so the suggestion
// can be accepted or dismissed, and then kept shown for the rest of the draft.

import type { AttachmentWire } from '@rogo/api-schemas';
import { type ReactNode, useState } from 'react';
import { flushSync } from 'react-dom';

import { AssistedField } from '@/shared/components/form-assist/AssistedField';
import { useFieldAssist } from '@/shared/components/form-assist/useFormAssist';
import { Button } from '@/shared/components/ui/button';
import { FieldHint } from '@/shared/components/ui/field';
import { PlusIcon } from '@/shared/components/ui/icons';
import { Label } from '@/shared/components/ui/label';
import { ListEditor } from '@/shared/components/ui/list-editor';
import { MarkdownEditor } from '@/shared/components/ui/markdown-editor';

import type { WorkItemDraft } from './draft';
import { DONE_WHEN_HINT, type TextFieldSpec } from './kindForm';
import {
  focusField,
  isTextKey,
  type PaneField,
  type TextKey,
  textLayout,
  textOf,
} from './paneModel';

const REQUIRED = <span className="text-[11px] text-muted-foreground">Required</span>;

// A label, its hint, the control and its message: one text field.
function TextSection({
  id,
  label,
  hint,
  required = false,
  error,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly required?: boolean | undefined;
  readonly error: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline gap-2">
        <Label id={`${id}-label`} htmlFor={id}>
          {label}
        </Label>
        {required ? REQUIRED : null}
      </div>
      <FieldHint id={`${id}-hint`} className="leading-[1.1rem]">
        {hint}
      </FieldHint>
      {children}
      {error === undefined ? null : (
        <FieldHint id={`${id}-error`} tone="error">
          {error}
        </FieldHint>
      )}
    </div>
  );
}

export function PaneText({
  draft,
  patch,
  ids,
  errors,
  onAttached,
}: {
  readonly draft: WorkItemDraft;
  readonly patch: (patch: Partial<WorkItemDraft>) => void;
  readonly ids: Readonly<Record<PaneField, string>>;
  readonly errors: ReadonlyMap<string, string>;
  // A file pasted or dropped into a text field (_plans/target-chat-and-attachments.md, 2.4).
  readonly onAttached?: ((file: AttachmentWire) => void) | undefined;
}) {
  // The folded fields opened by hand, which stay open while emptied again.
  const [opened, setOpened] = useState<readonly string[]>([]);
  const layout = textLayout(draft.kind);
  const assist = useFieldAssist();

  // A folded field with a suggestion waiting opens, and stays open once it is accepted or
  // dismissed, so it never vanishes under the person's focus. Set while rendering, only when one is
  // not yet open; a fresh draft remounts the editor and starts closed again.
  const suggested = layout.folded
    .filter((spec) => !opened.includes(spec.key) && (assist?.pending(spec.key) ?? null) !== null)
    .map((spec) => spec.key);
  if (suggested.length > 0) {
    setOpened((was) => {
      const more = suggested.filter((key) => !was.includes(key));
      return more.length === 0 ? was : [...was, ...more];
    });
  }

  const describedBy = (field: PaneField): string => {
    // eslint-disable-next-line security/detect-object-injection -- a PaneField, the record's own keys
    const id = ids[field];
    return errors.has(field) ? `${id}-hint ${id}-error` : `${id}-hint`;
  };

  const text = (spec: TextFieldSpec) => {
    if (!isTextKey(spec.key)) return null;
    const key: TextKey = spec.key;
    // eslint-disable-next-line security/detect-object-injection -- a TextKey, the record's own keys
    const id = ids[key];
    return (
      <TextSection
        key={key}
        id={id}
        label={spec.label}
        hint={spec.hint}
        required={spec.required}
        error={errors.get(key)}
      >
        <AssistedField name={key} label={spec.label}>
          <MarkdownEditor
            variant="inline"
            id={id}
            value={textOf(draft, key)}
            aria-invalid={errors.has(key) ? true : undefined}
            aria-describedby={describedBy(key)}
            {...(onAttached !== undefined && {
              attachments: { customerId: draft.customerId, onAdded: onAttached },
            })}
            onChange={(value) => {
              patch({ [key]: value });
            }}
          />
        </AssistedField>
      </TextSection>
    );
  };

  const shown = layout.folded.filter(
    (spec) =>
      isTextKey(spec.key) &&
      (textOf(draft, spec.key).trim() !== '' ||
        opened.includes(spec.key) ||
        suggested.includes(spec.key)),
  );
  const folded = layout.folded.filter((spec) => !shown.includes(spec));

  // Open a folded field and put the caret in it: render it now, then focus.
  const open = (spec: TextFieldSpec): void => {
    flushSync(() => {
      setOpened((was) => [...was, spec.key]);
    });
    if (isTextKey(spec.key)) focusField(ids[spec.key]);
  };

  const doneId = ids.acceptanceCriteria;
  return (
    <>
      {text(layout.description)}
      {layout.before.map((spec) => text(spec))}
      {layout.doneWhen === null ? null : (
        <TextSection
          id={doneId}
          label="Done when"
          hint={DONE_WHEN_HINT}
          error={errors.get('acceptanceCriteria')}
        >
          <AssistedField name="acceptanceCriteria" label="Done when">
            <ListEditor
              id={doneId}
              value={draft.acceptanceCriteria}
              placeholder={layout.doneWhen.placeholder}
              itemLabel="Criterion"
              aria-labelledby={`${doneId}-label`}
              aria-describedby={describedBy('acceptanceCriteria')}
              onChange={(acceptanceCriteria) => {
                patch({ acceptanceCriteria });
              }}
            />
          </AssistedField>
        </TextSection>
      )}
      {layout.after.map((spec) => text(spec))}
      {shown.map((spec) => text(spec))}
      {folded.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {folded.map((spec) => (
            <Button
              key={spec.key}
              type="button"
              variant="ghost"
              size="sm"
              className="h-6.5 gap-1 px-2 font-normal text-muted-foreground hover:text-foreground"
              // Keep the focused editor's toolbar in place until click; blur on mouse-down
              // collapses it and moves this button away before mouse-up.
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              onClick={() => {
                open(spec);
              }}
            >
              <PlusIcon className="size-3" />
              {spec.label}
            </Button>
          ))}
        </div>
      ) : null}
    </>
  );
}
