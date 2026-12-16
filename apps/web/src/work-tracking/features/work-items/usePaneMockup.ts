'use client';

// Accept applies through the page: no proposal or dismissed preview ever creates a file.
// Keep a successful upload across a refused decision so retrying Accept cannot upload it twice.
import { type AttachmentWire, mockupProposalSchema } from '@rogo/api-schemas';
import { useLayoutEffect, useRef } from 'react';
import { useBrowserApi } from '@/shared/lib/browserApi';
import {
  attachmentMarkdown,
  uploadAttachment,
} from '@/work-tracking/components/attachments/attachmentsClient';
import type { WorkItemDraft } from './draft';
import { paneApply } from './paneAssist';

export function usePaneMockup({
  draft,
  patch,
}: {
  readonly draft: WorkItemDraft;
  readonly patch: (changes: Partial<WorkItemDraft>) => void;
}): (changes: Record<string, unknown>) => Promise<void> {
  const api = useBrowserApi();
  const latest = useRef(draft);
  const uploaded = useRef(new Map<string, Promise<AttachmentWire>>());
  useLayoutEffect(() => {
    latest.current = draft;
  });
  return async (changes) => {
    const { mockup, ...rest } = changes;
    const fields = paneApply(rest);
    if (mockup === undefined || mockup === null) {
      patch(fields);
      return;
    }
    const proposal = mockupProposalSchema.parse(mockup);
    const key = JSON.stringify(proposal);
    let upload = uploaded.current.get(key);
    if (upload === undefined) {
      upload = uploadAttachment(
        api,
        latest.current.customerId,
        new File([proposal.html], 'mockup.html', { type: 'text/html' }),
      );
      uploaded.current.set(key, upload);
    }
    const file = await upload.catch((error: unknown) => {
      uploaded.current.delete(key);
      throw error;
    });
    const reference = attachmentMarkdown({ id: file.id, filename: `Mockup: ${proposal.title}` });
    const description = fields.description ?? latest.current.description;
    const separator = description.trim() === '' ? '' : '\n\n';
    const next = description.includes(reference)
      ? description
      : `${description}${separator}${reference}`;
    patch({ ...fields, description: next });
  };
}
