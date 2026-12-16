// A proposal belongs to a System or a person. Stores keep the identity; the presentation adds
// the current System name. A person's Auth0 subject is displayed only on the person's pages and
// renamed by model redaction before reaching a model.
import { z } from 'zod';

export const proposalProposerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('system'), id: z.uuid(), name: z.string() }),
  z.object({ kind: z.literal('person'), sub: z.string().min(1).max(255) }),
]);

export type ProposalProposer = z.infer<typeof proposalProposerSchema>;

export type ProposalProposerIdentity =
  | Pick<Extract<ProposalProposer, { kind: 'system' }>, 'kind' | 'id'>
  | Extract<ProposalProposer, { kind: 'person' }>;
