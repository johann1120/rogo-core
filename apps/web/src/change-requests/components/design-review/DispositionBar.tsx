'use client';

// The four forced verbs for one section (req §20). `accept` is one click;
// `edit`, `question` and `flag` open a note field and cannot be recorded
// without it — that note IS the section-anchored comment a `revise` verdict
// carries back to the designer (req §23), so an empty one would send the
// design back with nothing to act on.
//
// Presentational: typed props in, `on*` callbacks out, no fetching.

import { slug } from '@rogo/api-schemas/primitives';
import { useState } from 'react';
import { Button } from '@/shared/components/ui/button';
import { Field } from '@/shared/components/ui/field';
import { Label } from '@/shared/components/ui/label';
import { Pill } from '@/shared/components/ui/pill';
import { Textarea } from '@/shared/components/ui/textarea';
import { dispositionChip } from '@/shared/lib/status';

import type { DispositionVerb, SectionDisposition } from './reviewReducer';
import { noteRequired } from './reviewReducer';

const VERBS: readonly { readonly verb: DispositionVerb; readonly label: string }[] = [
  { verb: 'accept', label: 'Accept' },
  { verb: 'edit', label: 'Edit' },
  { verb: 'question', label: 'Question' },
  { verb: 'flag', label: 'Flag' },
];

// Each verb asks the reviewer for something different, so the prompt does too.
const PROMPT: Record<DispositionVerb, string> = {
  accept: '',
  edit: 'What should change here? (required)',
  question: "What isn't clear? The designer answers before this ships. (required)",
  flag: 'What worries you about this section? (required)',
};

export interface DispositionBarProps {
  readonly sectionId: string;
  readonly disposition: SectionDisposition | null;
  readonly onSet: (verb: DispositionVerb, note: string) => void;
  readonly onClear: () => void;
}

export function DispositionBar({ sectionId, disposition, onSet, onClear }: DispositionBarProps) {
  // Which verb's note field is open. Local: a half-typed note is not review
  // state, it is a text box.
  const [drafting, setDrafting] = useState<DispositionVerb | null>(null);
  const [note, setNote] = useState('');
  const noteId = `disposition-note-${idSlug(sectionId)}`;

  const open = (verb: DispositionVerb): void => {
    if (!noteRequired(verb)) {
      setDrafting(null);
      onSet(verb, '');
      return;
    }
    setDrafting(verb);
    setNote(disposition?.verb === verb ? disposition.note : '');
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {VERBS.map((entry) => (
          <Button
            key={entry.verb}
            type="button"
            size="sm"
            variant={disposition?.verb === entry.verb ? 'secondary' : 'outline'}
            aria-pressed={disposition?.verb === entry.verb}
            data-testid={`disposition-${entry.verb}`}
            onClick={() => {
              open(entry.verb);
            }}
          >
            {entry.label}
          </Button>
        ))}
        {disposition !== null && (
          <>
            <Pill className={dispositionChip(disposition.verb)}>{disposition.verb}</Pill>
            <Button
              type="button"
              variant="ghost"
              className="h-auto p-0 text-xs text-muted-foreground"
              onClick={() => {
                setDrafting(null);
                onClear();
              }}
            >
              Clear
            </Button>
          </>
        )}
      </div>

      {disposition !== null && disposition.note !== '' && drafting === null && (
        <p className="whitespace-pre-wrap text-sm text-muted-foreground">{disposition.note}</p>
      )}

      {drafting !== null && (
        <Field>
          <Label htmlFor={noteId}>{drafting} note</Label>
          <Textarea
            id={noteId}
            rows={3}
            // eslint-disable-next-line security/detect-object-injection -- closed literal map keyed by a typed verb
            placeholder={PROMPT[drafting]}
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
            }}
          />
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={note.trim() === ''}
              data-testid="disposition-save"
              onClick={() => {
                onSet(drafting, note.trim());
                setDrafting(null);
              }}
            >
              Record {drafting}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setDrafting(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </Field>
      )}
    </div>
  );
}

// Section ids are `doc#heading`; a DOM id reads better as a slug. Every id built from a section —
// the note's `id`/`htmlFor` pair, the card's test id and the rail's scroll anchor (`anchorId`) —
// goes through this one, so each producer and its consumer agree; `section` stands in for an id
// with no ASCII letter or digit.
export function idSlug(sectionId: string): string {
  return slug(sectionId, { fallback: 'section' });
}
