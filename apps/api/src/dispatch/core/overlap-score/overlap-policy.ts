import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import { OVERLAP_SCALE } from './overlap-scale.js';
import { defaultOverlapResources, type ResourceRegistry } from './resources/index.js';

export function scorePolicyVersion(registry: ResourceRegistry = defaultOverlapResources): string {
  return `overlap-v4:${sha256(canonicalJson({ scale: OVERLAP_SCALE, resources: registry.policyIdentity() }))}`;
}
