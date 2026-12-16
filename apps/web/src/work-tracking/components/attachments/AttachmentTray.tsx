'use client';

// The files a field or a composer holds (_plans/target-chat-and-attachments.md, 2.1): an image as
// a thumbnail, anything else by its name, each with Remove; an upload still going says so, and
// one refused keeps its reason until dismissed. Nothing when there is nothing.

import { type AttachmentWire, isAttachmentImage } from '@rogo/api-schemas';

import { Button } from '@/shared/components/ui/button';
import { XIcon } from '@/shared/components/ui/icons';
import { Pill } from '@/shared/components/ui/pill';

import { AttachmentImage } from './AttachmentImage';
import type { PendingUpload } from './usePasteDrop';

function sizeOf(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${String(Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function AttachmentTray({
  files,
  uploads = [],
  notes,
  onRemove,
  onDismiss,
  disabled = false,
}: {
  readonly files: readonly AttachmentWire[];
  readonly uploads?: readonly PendingUpload[];
  // A line under a file's name, by its id (New request's "used as a starting point").
  readonly notes?: ReadonlyMap<string, string>;
  readonly onRemove?: (id: string) => void;
  readonly onDismiss?: (key: string) => void;
  readonly disabled?: boolean;
}) {
  if (files.length === 0 && uploads.length === 0) return null;
  return (
    <ul
      className="flex flex-wrap items-start gap-2"
      aria-label="Attachments"
      data-slot="attachment-tray"
    >
      {files.map((file) => (
        <li
          key={file.id}
          className="flex min-w-0 max-w-56 items-center gap-2 rounded-md border bg-card p-1.5 text-xs"
        >
          {isAttachmentImage(file.contentType) ? (
            <AttachmentImage
              customerId={file.customerId}
              id={file.id}
              alt={file.filename}
              className="h-10 w-auto max-w-20"
            />
          ) : null}
          <span className="flex min-w-0 flex-col">
            <span className="truncate font-medium">{file.filename}</span>
            <span className="text-muted-foreground">
              {notes?.get(file.id) ?? sizeOf(file.bytes)}
            </span>
          </span>
          {onRemove === undefined ? null : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 w-6 shrink-0 p-0 text-muted-foreground"
              disabled={disabled}
              aria-label={`Remove ${file.filename}`}
              onClick={() => {
                onRemove(file.id);
              }}
            >
              <XIcon aria-hidden="true" />
            </Button>
          )}
        </li>
      ))}
      {uploads.map((upload) => (
        <li
          key={upload.key}
          className="flex min-w-0 max-w-72 items-center gap-2 rounded-md border border-dashed p-1.5 text-xs"
          {...(upload.state === 'failed' && { role: 'alert' })}
        >
          <span className="min-w-0 truncate font-medium">{upload.name}</span>
          {upload.state === 'uploading' ? (
            <Pill className="bg-muted text-muted-foreground">uploading…</Pill>
          ) : (
            <>
              <span className="min-w-0 text-destructive">{upload.error}</span>
              {onDismiss === undefined ? null : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 w-6 shrink-0 p-0 text-muted-foreground"
                  aria-label={`Dismiss ${upload.name}`}
                  onClick={() => {
                    onDismiss(upload.key);
                  }}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              )}
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
