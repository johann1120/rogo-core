'use client';

// An attachment's image (_plans/target-chat-and-attachments.md, 2.2). An `<img src>` cannot carry
// the bearer token, so the bytes are fetched with the browser api's and shown from an object
// URL, revoked when the image goes or its id changes. Outside the authed layout (no browser api)
// and while it loads or after it failed, the name stands in its place.

import { ATTACHMENT_MOCKUP_MAX_BYTES, isAttachmentMockup } from '@rogo/api-schemas';
import { useEffect, useState } from 'react';

import { useOptionalBrowserApi } from '@/shared/lib/browserApi';
import { cn } from '@/shared/lib/utils';

import { useAttachmentCustomer } from './AttachmentCustomer';
import { fetchAttachmentBlob } from './attachmentsClient';
import { MockupFrame } from './MockupFrame';

export function AttachmentImage({
  id,
  alt,
  className,
  customerId: givenCustomerId,
}: {
  readonly id: string;
  readonly customerId?: string;
  readonly alt: string;
  readonly className?: string;
}) {
  const client = useOptionalBrowserApi();
  const scope = useAttachmentCustomer();
  const customerId = givenCustomerId ?? scope;
  const [shown, setShown] = useState<
    | { id: string; customerId: string; url: string }
    | { id: string; customerId: string; html: string }
    | { id: string; customerId: string; download: string }
    | { id: string; customerId: string; failed: true }
    | null
  >(null);

  useEffect(() => {
    if (client === null || customerId === null) return;
    const controller = new AbortController();
    let url: string | null = null;
    const load = async (): Promise<void> => {
      const blob = await fetchAttachmentBlob(client, customerId, id, controller.signal);
      if (isAttachmentMockup(blob.type) && blob.size > ATTACHMENT_MOCKUP_MAX_BYTES) {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob.slice(0, blob.size, 'application/octet-stream'));
        setShown({ id, customerId, download: url });
      } else if (isAttachmentMockup(blob.type)) {
        const html = await blob.text();
        if (!controller.signal.aborted) setShown({ id, customerId, html });
      } else {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setShown({ id, customerId, url });
      }
    };
    load().then(undefined, () => {
      if (!controller.signal.aborted) setShown({ id, customerId, failed: true });
    });
    return () => {
      controller.abort();
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [client, customerId, id]);

  const current = shown?.id === id && shown.customerId === customerId ? shown : null;
  if (current !== null && 'html' in current) {
    return (
      <MockupFrame
        html={current.html}
        title={alt}
        {...(className === undefined ? {} : { className })}
      />
    );
  }
  if (current !== null && 'download' in current) {
    return (
      <a
        href={current.download}
        download={alt}
        data-slot="attachment-download"
        className={cn(
          'inline-flex items-center rounded-md border px-2 py-1 text-xs underline underline-offset-2',
          className,
        )}
      >
        {`Download ${alt}`}
      </a>
    );
  }
  if (current !== null && 'url' in current) {
    return (
      // biome-ignore lint/performance/noImgElement: an object URL of an authed fetch, which next/image cannot load
      <img
        src={current.url}
        alt={alt}
        data-slot="attachment-image"
        className={cn('max-h-96 max-w-full rounded-md border', className)}
      />
    );
  }
  return (
    <span
      data-slot="attachment-image"
      data-state={current === null ? 'loading' : 'failed'}
      className={cn(
        'inline-flex items-center rounded-md border border-dashed px-2 py-1 text-xs text-muted-foreground',
        className,
      )}
    >
      {current === null ? alt : `${alt} (could not be shown)`}
    </span>
  );
}
