import type { Feature } from '../domain/types.js';

// A conversion commits before the attachments outbox runs. Read the source too;
// once relinking finishes its owner has no files and this naturally reads empty.
export function convertedAttachmentSource(
  feature: Pick<Feature, 'convertedFromIdeaId'>,
): { kind: 'idea'; id: string } | null {
  return feature.convertedFromIdeaId === null
    ? null
    : { kind: 'idea', id: feature.convertedFromIdeaId };
}
