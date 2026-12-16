'use client';

// The pane's title (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2, "Title", and chunk 3b): `Input variant="title"`, where Enter moves
// on to the description, with its message under it and the model's "Already
// in the list?" below that. Similar work is asked for when the title loses
// focus with three words or more; the pane asks again when the description
// pauses.

import type { AidDraft, SimilarWorkSuggestion } from '@rogo/api-schemas';
import type { KeyboardEvent, Ref } from 'react';
import { SimilarWork } from '@/models/components/model-aid/SimilarWork';
import type { Aid } from '@/models/components/model-aid/useAid';
import { Input } from '@/shared/components/ui/input';
import { FieldError } from './PaneProperties';
import { focusField, wordCount } from './paneModel';

const SIMILAR_MIN_WORDS = 3;

// Enter alone moves on; with ⌘ it is the pane's Create, and while composing it is the IME's.
function isPlainEnter(event: KeyboardEvent<HTMLInputElement>): boolean {
  return (
    event.key === 'Enter' &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey &&
    !event.nativeEvent.isComposing
  );
}

export function PaneTitle({
  inputRef,
  id,
  descriptionId,
  value,
  placeholder,
  error,
  onChange,
  similar,
  aidDraft,
  onOpen,
}: {
  readonly inputRef: Ref<HTMLInputElement>;
  readonly id: string;
  // Where Enter moves to.
  readonly descriptionId: string;
  readonly value: string;
  readonly placeholder: string;
  readonly error: string | undefined;
  readonly onChange: (title: string) => void;
  readonly similar: Aid<AidDraft, SimilarWorkSuggestion>;
  readonly aidDraft: AidDraft;
  // Open a suggested work item, by id.
  readonly onOpen: (id: string) => void;
}) {
  const errorId = `${id}-error`;
  return (
    <div className="flex flex-col gap-1.5">
      <Input
        ref={inputRef}
        id={id}
        variant="title"
        aria-label="Title"
        placeholder={placeholder}
        value={value}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={error === undefined ? undefined : errorId}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (!isPlainEnter(event)) return;
          event.preventDefault();
          focusField(descriptionId);
        }}
        onBlur={() => {
          if (wordCount(value) >= SIMILAR_MIN_WORDS) similar.run(aidDraft);
        }}
      />
      <FieldError id={errorId} message={error} />
      <SimilarWork
        state={similar.state}
        suggestions={similar.suggestions}
        onDismiss={similar.dismiss}
        onOpen={onOpen}
        className="mt-1"
      />
    </div>
  );
}
