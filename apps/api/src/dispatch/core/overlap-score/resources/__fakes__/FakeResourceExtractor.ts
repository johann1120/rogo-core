import { canonicalJson } from '../../../../../shared/core/domain/content-digest.js';
import type { ResourceExtractor, ResourceInput, ResourceRead } from '../types.js';

function keyOf(input: ResourceInput): string {
  return canonicalJson({
    ...input,
    sources: [...(input.sources ?? [])].toSorted(([a], [b]) => a.localeCompare(b)),
  });
}
// A fixture-owned reader: decisions are seeded, never reimplemented in the fake.
export class FakeResourceExtractor implements ResourceExtractor {
  private readonly fixtures = new Map<string, ResourceRead>();
  constructor(
    readonly id: string,
    readonly version: string,
    readonly description: string,
  ) {}
  seed(input: ResourceInput, output: ResourceRead): void {
    this.fixtures.set(keyOf(input), structuredClone(output));
  }
  extract(input: ResourceInput): ResourceRead {
    return structuredClone(
      this.fixtures.get(keyOf(input)) ?? {
        facts: [],
        unknown: [
          { extractorId: this.id, path: null, source: 'committed', reason: 'source_unavailable' },
        ],
        handledPaths: [],
        handledTargets: [],
      },
    );
  }
}
