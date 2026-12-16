'use client';

// Paste, drop or pick a file where text is written, and upload it
// (_plans/target-chat-and-attachments.md, 2.1). The one way the web takes a file: `MarkdownEditor`,
// the chat composer and New request all spread `bind` on the element files land on and call
// `take` from their own "Attach a file" button.
//
// - A pasted file is taken and the paste stopped; pasted text is the field's, untouched.
// - A drag shows `dragging` only while it carries files, and a drop of files is taken.
// - Each file is listed at once (`uploads`, "uploading"), uploaded, and handed to `onAdded`;
//   one the api refused stays listed with its reason until dismissed. A file over the limit,
//   or one `accept` turns down, is refused here without a round trip.
// - An upload still going when the component unmounts is aborted.

import { ATTACHMENT_MAX_BYTES, type AttachmentWire } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import {
  type ClipboardEvent,
  type DragEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { useOptionalBrowserApi } from '@/shared/lib/browserApi';

import { uploadAttachment } from './attachmentsClient';

export interface PendingUpload {
  // This hook's own key: two files may share a name.
  readonly key: string;
  readonly name: string;
  readonly state: 'uploading' | 'failed';
  readonly error?: string;
}

export interface PasteDropOptions {
  // The customer the files are stored under; null takes nothing.
  readonly customerId: string | null;
  // A file is taken only when this says so; the reason is shown when it does not.
  readonly accept?: (file: File) => true | string;
  // Called once per stored file, with the file it came from.
  readonly onAdded: (stored: AttachmentWire, file: File) => void;
  readonly disabled?: boolean;
}

export interface PasteDrop {
  readonly uploads: readonly PendingUpload[];
  readonly dragging: boolean;
  readonly take: (files: FileList | readonly File[] | null | undefined) => void;
  readonly dismiss: (key: string) => void;
  readonly bind: {
    readonly onPaste: (event: ClipboardEvent<HTMLElement>) => void;
    readonly onDragOver: (event: DragEvent<HTMLElement>) => void;
    readonly onDragLeave: (event: DragEvent<HTMLElement>) => void;
    readonly onDrop: (event: DragEvent<HTMLElement>) => void;
  };
}

function carriesFiles(event: DragEvent<HTMLElement>): boolean {
  return [...event.dataTransfer.types].includes('Files');
}

// Why a file is refused before it is sent: `accept`'s reason, or the size limit; null to send it.
function refusalOf(file: File, accept: PasteDropOptions['accept']): string | null {
  const verdict = accept?.(file) ?? true;
  if (verdict !== true) return verdict;
  if (file.size <= ATTACHMENT_MAX_BYTES) return null;
  return `${file.name} is over the ${String(ATTACHMENT_MAX_BYTES / (1024 * 1024))} MB limit.`;
}

export function usePasteDrop({
  customerId,
  accept,
  onAdded,
  disabled = false,
}: PasteDropOptions): PasteDrop {
  const api = useOptionalBrowserApi();
  const [uploads, setUploads] = useState<readonly PendingUpload[]>([]);
  const [dragging, setDragging] = useState(false);
  const nextKey = useRef(0);
  const inFlight = useRef(new Set<AbortController>());
  // The latest callback, so an upload that settles after a re-render calls today's.
  const added = useRef(onAdded);
  useLayoutEffect(() => {
    added.current = onAdded;
  });

  useEffect(() => {
    const controllers = inFlight.current;
    return () => {
      for (const controller of controllers) controller.abort();
      controllers.clear();
    };
  }, []);

  const off = disabled || api === null || customerId === null;

  const fail = useCallback((key: string, error: string): void => {
    setUploads((list) =>
      list.map((u) => (u.key === key ? { ...u, state: 'failed' as const, error } : u)),
    );
  }, []);

  const dismiss = useCallback((key: string): void => {
    setUploads((list) => list.filter((u) => u.key !== key));
  }, []);

  const upload = useCallback(
    (file: File): void => {
      if (api === null || customerId === null) return;
      nextKey.current += 1;
      const key = `upload-${String(nextKey.current)}`;
      const refused = refusalOf(file, accept);
      setUploads((list) => [
        ...list,
        refused === null
          ? { key, name: file.name, state: 'uploading' }
          : { key, name: file.name, state: 'failed', error: refused },
      ]);
      if (refused !== null) return;
      const controller = new AbortController();
      inFlight.current.add(controller);
      const stored = (wire: AttachmentWire): void => {
        inFlight.current.delete(controller);
        dismiss(key);
        added.current(wire, file);
      };
      const failed = (error: unknown): void => {
        inFlight.current.delete(controller);
        if (!controller.signal.aborted) {
          fail(key, errorMessage(error, '') || `Could not attach ${file.name}.`);
        }
      };
      uploadAttachment(api, customerId, file, controller.signal).then(stored, failed);
    },
    [api, customerId, accept, fail, dismiss],
  );

  const take = useCallback(
    (files: FileList | readonly File[] | null | undefined): void => {
      if (off || files === null || files === undefined) return;
      for (const file of files) upload(file);
    },
    [off, upload],
  );

  return {
    uploads,
    dragging: dragging && !off,
    take,
    dismiss,
    bind: {
      onPaste: (event) => {
        const { files } = event.clipboardData;
        if (off || files.length === 0) return;
        event.preventDefault();
        take(files);
      },
      onDragOver: (event) => {
        if (off || !carriesFiles(event)) return;
        event.preventDefault();
        setDragging(true);
      },
      onDragLeave: () => {
        setDragging(false);
      },
      onDrop: (event) => {
        setDragging(false);
        if (off || event.dataTransfer.files.length === 0) return;
        event.preventDefault();
        take(event.dataTransfer.files);
      },
    },
  };
}
