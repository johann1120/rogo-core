import type { PlannedDatabaseTarget } from '@rogo/api-schemas';
import { splitLines } from '@rogo/api-schemas/primitives';
import type { PathBlobChange } from '../../../../shared/core/ports/GitService.port.js';
import { resourceFact, unknownResource } from './facts.js';
import type { ResourceExtractor, ResourceFact, ResourceInput, ResourceUnknown } from './types.js';

const ID = 'prisma-models';
interface ModelBlock {
  content: string;
  table: string;
}
const MODEL_START = /^\s*model\s+(\w+)\s*\{/;
function withoutLineComment(line: string): string {
  const at = line.indexOf('//');
  return at === -1 ? line : line.slice(0, at);
}
function modelBlockOf(name: string, body: string): ModelBlock {
  const table = /@@map\(\s*"([^"]+)"\s*\)/.exec(body)?.[1] ?? name;
  const schema = /@@schema\(\s*"([^"]+)"\s*\)/.exec(body)?.[1] ?? 'public';
  return {
    content: splitLines(body)
      .map((line) => withoutLineComment(line).trim())
      .filter(Boolean)
      .join('\n'),
    table: JSON.stringify([schema, table]),
  };
}
// One reader serves both committed changes and exact/legacy planned targets.
function models(text: string | null): { blocks: Map<string, ModelBlock>; incomplete: boolean } {
  const blocks = new Map<string, ModelBlock>();
  if (text?.includes('\0')) return { blocks, incomplete: true };
  let name: string | null = null;
  let body: string[] = [];
  for (const line of splitLines(text ?? '')) {
    if (name === null) {
      const start = MODEL_START.exec(line)?.[1];
      if (start !== undefined) {
        name = start;
        body = [];
      }
    } else if (line.trim() === '}') {
      blocks.set(name, modelBlockOf(name, body.join('\n')));
      name = null;
    } else body.push(line);
  }
  return { blocks, incomplete: name !== null };
}
const NAME = /^[A-Za-z_]\w*$/;
function modelOfSymbol(symbol: string): string | undefined {
  const parts = symbol.split('.');
  if (parts.length > 2 || !parts.every((part) => NAME.test(part))) return undefined;
  return parts[0];
}
function changedModels(
  change: PathBlobChange,
  index: number,
  before: Map<string, ModelBlock>,
  after: Map<string, ModelBlock>,
): ResourceFact[] {
  const facts: ResourceFact[] = [];
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(name);
    const next = after.get(name);
    if (old?.content === next?.content) continue;
    facts.push(
      resourceFact(ID, 'database', `model:${change.path}:${name}`, change.path, 'committed', index),
    );
    for (const block of [old, next])
      if (block !== undefined)
        facts.push(
          resourceFact(ID, 'database', `table:${block.table}`, change.path, 'committed', index),
        );
  }
  return facts;
}
function committed(
  input: ResourceInput,
  facts: ResourceFact[],
  unknown: ResourceUnknown[],
  handledPaths: string[],
): void {
  for (const [index, change] of input.changes.entries()) {
    if (!change.path.endsWith('schema.prisma')) continue;
    handledPaths.push(change.path);
    if (change.before === change.after) continue;
    const before = models(change.before);
    const after = models(change.after);
    if (before.incomplete || after.incomplete)
      unknown.push(unknownResource(ID, change.path, 'committed', 'malformed_source'));
    facts.push(...changedModels(change, index, before.blocks, after.blocks));
  }
}
type PrismaTarget = Extract<PlannedDatabaseTarget, { kind: 'prisma_model' | 'citation' }>;
function plannedModel(
  target: PrismaTarget,
  index: number,
  input: ResourceInput,
): { facts: ResourceFact[]; unknown: ResourceUnknown[] } {
  const facts: ResourceFact[] = [];
  const unknown: ResourceUnknown[] = [];
  const source = input.sources?.get(target.path) ?? null;
  const read = models(source);
  const name = target.kind === 'prisma_model' ? target.model : modelOfSymbol(target.symbol);
  const exact = target.kind === 'prisma_model';
  if (name !== undefined && (exact || read.blocks.has(name))) {
    facts.push(
      resourceFact(ID, 'database', `model:${target.path}:${name}`, target.path, 'planned', index),
    );
    const block = read.blocks.get(name);
    if (block !== undefined)
      facts.push(
        resourceFact(ID, 'database', `table:${block.table}`, target.path, 'planned', index),
      );
  }
  if (source === null)
    unknown.push(unknownResource(ID, target.path, 'planned', 'source_unavailable'));
  else if (read.incomplete)
    unknown.push(unknownResource(ID, target.path, 'planned', 'malformed_source'));
  else if (name === undefined || !read.blocks.has(name))
    unknown.push(unknownResource(ID, target.path, 'planned', 'unresolved_target'));
  return { facts, unknown };
}
function planned(
  input: ResourceInput,
  facts: ResourceFact[],
  unknown: ResourceUnknown[],
  handledTargets: number[],
): void {
  for (const [index, target] of (input.plannedTargets ?? []).entries()) {
    if (
      target.kind !== 'prisma_model' &&
      !(target.kind === 'citation' && target.path.endsWith('schema.prisma'))
    )
      continue;
    handledTargets.push(index);
    const read = plannedModel(target, index, input);
    facts.push(...read.facts);
    unknown.push(...read.unknown);
  }
}
export const prismaResourceExtractor: ResourceExtractor = Object.freeze({
  id: ID,
  version: '1',
  description:
    'Prisma model identities include their schema path and mapped database schema/table; independent model appends remain distinct.',
  extract(input: ResourceInput) {
    const facts: ResourceFact[] = [];
    const unknown: ResourceUnknown[] = [];
    const handledPaths: string[] = [];
    const handledTargets: number[] = [];
    committed(input, facts, unknown, handledPaths);
    planned(input, facts, unknown, handledTargets);
    return { facts, unknown, handledPaths, handledTargets };
  },
});
