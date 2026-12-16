import type { ResourceFact, ResourceSource, ResourceUnknown } from './types.js';

export function resourceFact(
  extractorId: string,
  kind: string,
  key: string,
  path: string | null,
  source: ResourceSource,
  inputIndex: number,
): ResourceFact {
  return {
    kind,
    key,
    provenance: { extractorId, path, source, inputIndex },
    completeness: 'complete',
  };
}
export function unknownResource(
  extractorId: string,
  path: string | null,
  source: ResourceSource,
  reason: ResourceUnknown['reason'],
): ResourceUnknown {
  return { extractorId, path, source, reason };
}
