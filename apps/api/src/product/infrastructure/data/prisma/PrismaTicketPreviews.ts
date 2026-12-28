import { ticketTriageVerdictSchema } from '@rogo/api-schemas';
import { z } from 'zod';
import {
  type StoredTicketPreview,
  TICKET_PREVIEW_TTL_MS,
  type TicketPreviews,
} from '../../../core/ports/TicketPreviews.port.js';
import type { ProductDatabase } from './product-write.js';
import { documentSchema, storedOf } from './triage-document.js';

const version = z.object({ version: z.literal(1) });
const previewPayload = z.object({
  document: documentSchema,
  sources: z
    .array(z.object({ repositoryId: z.string(), revision: z.string(), paths: z.array(z.string()) }))
    .optional(),
  verdict: ticketTriageVerdictSchema.nullable(),
});

export class PrismaTicketPreviews implements TicketPreviews {
  constructor(private readonly db: ProductDatabase) {}
  save(preview: StoredTicketPreview) {
    const { document, verdict, sources, ...fields } = preview;
    const cutoff = new Date(preview.createdAt.getTime() - TICKET_PREVIEW_TTL_MS);
    return this.db.$transaction(async (tx) => {
      await tx.productTicketPreview.create({
        data: {
          ...fields,
          payload: {
            version: 1,
            document: storedOf(document),
            verdict,
            ...(sources && { sources }),
          },
        },
      });
      await tx.productTicketPreview.deleteMany({ where: { createdAt: { lte: cutoff } } });
    });
  }
  get(connectionId: string, id: string): Promise<StoredTicketPreview | null> {
    return this.db.$transaction(async (tx) => {
      const row = await tx.productTicketPreview.findUnique({ where: { connectionId, id } });
      if (!row || !version.safeParse(row.payload).success) return null;
      const { payload, ...fields } = row;
      const { sources, ...preview } = previewPayload.parse(payload);
      return { ...fields, ...preview, ...(sources && { sources }) };
    });
  }
}
