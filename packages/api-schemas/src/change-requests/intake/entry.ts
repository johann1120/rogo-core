// Draft from a file (New request, stage 2's 4f; _plans/target-chat-and-attachments.md, 2.4): a
// file attached to the request — a log, a pasted thread — is read and a request drafted from it
// for the owner to correct. The file is an attachment (`POST /api/attachments`) like any other;
// this only drafts. The old entry modes and their assessment seed went with the in-CR intake (4h).

import { z } from 'zod';

// `POST /api/intake/draft-from-attachment`.
export const draftFromAttachmentBodySchema = z.object({
  customerId: z.uuid(),
  attachmentId: z.uuid(),
  // Whether to spend a model round-trip drafting a request from this file. Explicit, and
  // required: the caller knows whether the request box is already written, and drafting a
  // request nobody will read costs seconds the owner watches tick by.
  draft: z.boolean(),
});
export type DraftFromAttachmentBody = z.infer<typeof draftFromAttachmentBodySchema>;

export const draftFromAttachmentResponseSchema = z.object({
  attachmentId: z.string(),
  filename: z.string(),
  // The drafted request text the owner corrects. Absent when the file is binary and could not be
  // read — `note` then says why, rather than the surface pretending it understood a screenshot.
  request: z.string().optional(),
  note: z.string().optional(),
});
export type DraftFromAttachmentResponse = z.infer<typeof draftFromAttachmentResponseSchema>;
