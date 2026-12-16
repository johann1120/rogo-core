import { type MapProposal, mapProposalSchema } from '@rogo/api-schemas';
import type { FunctionalAreaPublicationInput } from '../ports/FunctionalAreaPublication.port.js';

// Product-originated writes use the same validated proposal and format-preserving writer as CRs.
export function publicationProposal(input: FunctionalAreaPublicationInput): MapProposal {
  const { definition } = input;
  return mapProposalSchema.parse(
    input.kind === 'create'
      ? {
          kind: 'add',
          functionalArea: definition.id,
          name: definition.name,
          purpose: definition.purpose,
          ...(definition.parent === null ? {} : { parent: definition.parent }),
          features: [],
          crossCutting: false,
          reason: 'Created with its product area by the person.',
        }
      : {
          kind: 'amend',
          functionalArea: definition.id,
          changes: {
            name: definition.name,
            purpose: definition.purpose,
            parent: definition.parent,
          },
          reason: 'Keep the mapped product area and repository definition aligned.',
        },
  );
}
