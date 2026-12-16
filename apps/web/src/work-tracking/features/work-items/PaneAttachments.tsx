'use client';

// A work item's attached files (_plans/target-chat-and-attachments.md, 2.4): the tray under its
// text, the files the draft holds. A file pasted or dropped into a text field, dropped on the
// tray or picked with "Attach a file" is uploaded and added to the draft, which makes the pane
// dirty; Remove takes it out. The save links what the draft holds (and the images its text
// names), so Discard, Reload and Create another need nothing of their own. A stored work item's
// files are read back from the attachments route, for their names.

import type { AttachmentWire } from '@rogo/api-schemas';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/shared/components/ui/button';
import { FieldHint } from '@/shared/components/ui/field';
import { Label } from '@/shared/components/ui/label';
import type { BrowserApi } from '@/shared/lib/browserApi';
import { cn } from '@/shared/lib/utils';
import { AttachmentTray } from '@/work-tracking/components/attachments/AttachmentTray';
import { fetchAttachments } from '@/work-tracking/components/attachments/attachmentsClient';
import { usePasteDrop } from '@/work-tracking/components/attachments/usePasteDrop';

import type { WorkItemDraft } from './draft';

export interface PaneFiles {
  // The draft's files, in order, as far as their names are known.
  readonly files: readonly AttachmentWire[];
  // Whether a file can be added or removed: the draft knows the work item's files. A draft read
  // without them waits for the list; until it answers — or for good, when it fails — nothing is
  // added, as a save that sent only the new file would unlink every one the work item has.
  readonly ready: boolean;
  // The list could not be read, for a draft that needs it.
  readonly unreadable: boolean;
  // A file stored: into the draft.
  readonly add: (file: AttachmentWire) => void;
  // `add` while the files can be added, for the text fields; undefined until then.
  readonly attach: ((file: AttachmentWire) => void) | undefined;
  readonly remove: (id: string) => void;
}

function withFiles(
  map: ReadonlyMap<string, AttachmentWire>,
  files: readonly AttachmentWire[],
): ReadonlyMap<string, AttachmentWire> {
  const next = new Map(map);
  for (const file of files) next.set(file.id, file);
  return next;
}

// The names of the files the draft holds: the stored work item's, read once, and every one
// uploaded here since.
export function usePaneFiles(
  api: BrowserApi,
  customerId: string,
  workItemId: string | null,
  draft: WorkItemDraft,
  update: (patchOf: (draft: WorkItemDraft) => Partial<WorkItemDraft>) => void,
): PaneFiles {
  const [known, setKnown] = useState<ReadonlyMap<string, AttachmentWire>>(new Map());
  // The stored work item's files, for a draft read without them; null until the list answers.
  const [stored, setStored] = useState<readonly string[] | null>(null);
  const [unreadable, setUnreadable] = useState(false);

  useEffect(() => {
    if (workItemId === null) return;
    const controller = new AbortController();
    const listed = (files: AttachmentWire[]): void => {
      setKnown((map) => withFiles(map, files));
      setStored(files.map((f) => f.id));
    };
    const failed = (): void => {
      if (!controller.signal.aborted) setUnreadable(true);
    };
    fetchAttachments(
      api,
      customerId,
      { kind: 'work_item', id: workItemId },
      controller.signal,
    ).then(listed, failed);
    return () => {
      controller.abort();
    };
  }, [api, customerId, workItemId]);

  const base = useMemo(() => (workItemId === null ? [] : stored), [workItemId, stored]);
  const ready = draft.attachmentIds !== null || base !== null;
  const held = draft.attachmentIds ?? base ?? [];
  const add = useCallback(
    (file: AttachmentWire): void => {
      setKnown((map) => new Map(map).set(file.id, file));
      update((d) => {
        const ids = d.attachmentIds ?? base;
        if (ids === null || ids.includes(file.id)) return {};
        return { attachmentIds: [...ids, file.id] };
      });
    },
    [base, update],
  );
  const remove = useCallback(
    (id: string): void => {
      update((d) => {
        const ids = d.attachmentIds ?? base;
        return ids === null ? {} : { attachmentIds: ids.filter((x) => x !== id) };
      });
    },
    [base, update],
  );
  return {
    files: held.flatMap((id) => {
      const file = known.get(id);
      return file === undefined ? [] : [file];
    }),
    ready,
    unreadable: unreadable && draft.attachmentIds === null,
    add,
    attach: ready ? add : undefined,
    remove,
  };
}

export function PaneAttachments({
  id,
  customerId,
  files,
  error,
}: {
  readonly id: string;
  readonly customerId: string;
  readonly files: PaneFiles;
  readonly error: string | undefined;
}) {
  const input = useRef<HTMLInputElement>(null);
  const drop = usePasteDrop({ customerId, onAdded: files.add, disabled: !files.ready });
  return (
    <div
      className={cn(
        'flex flex-col gap-1.5 rounded-md',
        drop.dragging && 'outline-2 outline-dashed outline-accent outline-offset-4',
      )}
      {...drop.bind}
    >
      <Label id={`${id}-label`} htmlFor={id}>
        Attachments
      </Label>
      <FieldHint className="leading-[1.1rem]">
        Paste or drop a screenshot or a log into any text above, or here.
      </FieldHint>
      <AttachmentTray
        files={files.files}
        uploads={drop.uploads}
        onDismiss={drop.dismiss}
        disabled={!files.ready}
        {...(files.ready && { onRemove: files.remove })}
      />
      {files.unreadable ? (
        <FieldHint tone="error">
          Its files could not be read; reload the work item to attach more.
        </FieldHint>
      ) : null}
      {error === undefined ? null : (
        <FieldHint id={`${id}-error`} tone="error">
          {error}
        </FieldHint>
      )}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!files.ready}
          onClick={() => input.current?.click()}
        >
          Attach a file
        </Button>
        <input
          ref={input}
          id={id}
          type="file"
          multiple
          className="sr-only"
          tabIndex={-1}
          aria-labelledby={`${id}-label`}
          onChange={(event) => {
            drop.take(event.target.files);
            event.target.value = '';
          }}
        />
      </div>
    </div>
  );
}
