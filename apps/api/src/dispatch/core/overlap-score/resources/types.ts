import type { PlannedDatabaseTarget } from '@rogo/api-schemas';
import type { PathBlobChange } from '../../../../shared/core/ports/GitService.port.js';

export type ResourceSource = 'committed' | 'planned' | 'legacy';
export interface ResourceProvenance {
  readonly extractorId: string;
  readonly path: string | null;
  readonly source: ResourceSource;
  readonly inputIndex: number;
}
// Kind namespaces the opaque, stable identity. New formats register their own kind/key reader.
export interface ResourceFact {
  readonly kind: string;
  readonly key: string;
  readonly provenance: ResourceProvenance;
  readonly completeness: 'complete';
}
export interface ResourceUnknown {
  readonly extractorId: string;
  readonly path: string | null;
  readonly source: ResourceSource;
  readonly reason:
    | 'malformed_source'
    | 'unsupported_source'
    | 'source_unavailable'
    | 'unresolved_target';
}
export interface ResourceInput {
  readonly changes: readonly PathBlobChange[];
  readonly plannedTargets?: readonly PlannedDatabaseTarget[];
  readonly sources?: ReadonlyMap<string, string | null>;
  readonly databaseKeys?: readonly string[];
}
export interface ResourceRead {
  readonly facts: readonly ResourceFact[];
  readonly unknown: readonly ResourceUnknown[];
  readonly handledPaths: readonly string[];
  readonly handledTargets: readonly number[];
}
export interface ResourceExtraction {
  readonly policyIdentity: string;
  readonly facts: readonly ResourceFact[];
  readonly unknown: readonly ResourceUnknown[];
}
export interface ResourceExtractor {
  readonly id: string;
  readonly version: string;
  readonly description: string;
  extract(input: ResourceInput): ResourceRead;
}
export interface CollisionRule {
  readonly id: string;
  readonly version: string;
  readonly condition: string;
  readonly description: string;
  evaluate(input: {
    readonly left: ResourceExtraction;
    readonly right: ResourceExtraction;
  }): string | null;
}
