import { z } from 'zod';

/** One ancestor delivery by its accepted record id; independent of record-part schemas. */
export const upstreamRefSchema = z.strictObject({
  level: z.string().min(1),
  recordId: z.string().min(1),
});
export type UpstreamRef = z.infer<typeof upstreamRefSchema>;
