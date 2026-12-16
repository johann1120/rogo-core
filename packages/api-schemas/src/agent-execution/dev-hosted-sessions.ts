// `POST /api/dev/hosted-sessions/park` (_plans/mvp-rework/02-base-conversation.md, B2): park a
// hosted session now, as an idle reclaim or a failed relay parks it. Dev only.

import { z } from 'zod';

export const devParkHostedSessionBodySchema = z.object({
  // Any hosted session's key: a ticket id, or `<feature>:<id>`.
  key: z.string().min(1).max(200),
  reason: z.enum(['idle', 'relay_failed']).default('idle'),
});
export type DevParkHostedSessionBody = z.infer<typeof devParkHostedSessionBodySchema>;
