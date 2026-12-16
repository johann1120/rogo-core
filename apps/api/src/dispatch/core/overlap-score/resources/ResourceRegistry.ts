import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';
import { unknownResource } from './facts.js';
import type {
  CollisionRule,
  ResourceExtraction,
  ResourceExtractor,
  ResourceFact,
  ResourceInput,
  ResourceSource,
} from './types.js';

const sources: Record<ResourceSource, number> = { committed: 0, planned: 1, legacy: 2 };
function orderedFacts(a: ResourceFact, b: ResourceFact): number {
  const source = sources[a.provenance.source] - sources[b.provenance.source];
  if (source !== 0) return source;
  return a.provenance.source === 'planned'
    ? a.key.localeCompare(b.key)
    : a.provenance.inputIndex - b.provenance.inputIndex;
}
function registered<
  T extends { readonly id: string; readonly version: string; readonly description: string },
>(definitions: readonly T[]): readonly T[] {
  const ids = new Set<string>();
  for (const definition of definitions) {
    if (
      definition.id.trim() === '' ||
      definition.version.trim() === '' ||
      definition.description.trim() === '' ||
      ids.has(definition.id)
    )
      throw new Error('Invalid or duplicate resource registration');
    ids.add(definition.id);
  }
  return Object.freeze([...definitions]);
}
function overlay<T extends { readonly id: string }>(
  current: readonly T[],
  additions: readonly T[],
): T[] {
  const replacements = new Map(additions.map((definition) => [definition.id, definition]));
  const ids = new Set(current.map((definition) => definition.id));
  return [
    ...current.map((definition) => replacements.get(definition.id) ?? definition),
    ...additions.filter((definition) => !ids.has(definition.id)),
  ];
}

// The registry selects no format itself. It composes registered readers and pure comparisons.
export class ResourceRegistry {
  private readonly extractors: readonly ResourceExtractor[];
  private readonly rules: readonly CollisionRule[];
  private readonly policy: string;
  constructor(extractors: readonly ResourceExtractor[], rules: readonly CollisionRule[]) {
    this.extractors = registered(extractors).map((extractor) => {
      const retained = { ...extractor };
      retained.extract = extractor.extract.bind(retained);
      return Object.freeze(retained);
    });
    this.rules = registered(rules).map((rule) => {
      const retained = { ...rule };
      retained.evaluate = rule.evaluate.bind(retained);
      return Object.freeze(retained);
    });
    this.policy = sha256(
      canonicalJson({
        extractors: this.extractors.map(({ id, version, description }) => ({
          id,
          version,
          description,
        })),
        rules: this.rules.map(({ id, version, condition, description }) => ({
          id,
          version,
          condition,
          description,
        })),
      }),
    );
  }
  policyIdentity(): string {
    return this.policy;
  }
  guidance(): readonly string[] {
    return [
      ...this.extractors.map((extractor) => extractor.description),
      ...this.rules.map((rule) => `${rule.description} Condition: ${rule.condition}`),
    ];
  }
  with(additions: {
    readonly extractors?: readonly ResourceExtractor[];
    readonly rules?: readonly CollisionRule[];
  }): ResourceRegistry {
    return new ResourceRegistry(
      overlay(this.extractors, additions.extractors ?? []),
      overlay(this.rules, additions.rules ?? []),
    );
  }
  extract(input: ResourceInput): ResourceExtraction {
    const reads = this.extractors.map((extractor) => extractor.extract(input));
    const handled = new Set(reads.flatMap((read) => read.handledPaths));
    const targets = new Set(reads.flatMap((read) => read.handledTargets));
    const unknown = reads.flatMap((read) => read.unknown);
    for (const change of input.changes)
      if (change.before !== change.after && !handled.has(change.path))
        unknown.push(
          unknownResource('unregistered', change.path, 'committed', 'unsupported_source'),
        );
    for (const [index, target] of (input.plannedTargets ?? []).entries())
      if (!targets.has(index))
        unknown.push(
          unknownResource(
            'unregistered',
            'path' in target ? target.path : null,
            'planned',
            'unresolved_target',
          ),
        );
    const seen = new Set<string>();
    const facts = reads
      .flatMap((read) => read.facts)
      .toSorted(orderedFacts)
      .filter((fact) => {
        const key = canonicalJson(fact);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    return structuredClone({ policyIdentity: this.policy, facts, unknown });
  }
  collision(input: {
    readonly left: ResourceExtraction;
    readonly right: ResourceExtraction;
  }): string | null {
    if (input.left.policyIdentity !== this.policy || input.right.policyIdentity !== this.policy)
      return null;
    for (const rule of this.rules) {
      const result = rule.evaluate(input);
      if (result !== null) return result;
    }
    return null;
  }
}
