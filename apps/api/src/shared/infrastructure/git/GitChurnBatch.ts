import { countChurn, parseChurnHistory } from './GitChurnHistory.js';
import type { GitExecutionClient, GitExecutionOptions } from './GitExecution.js';
import { churnPathspec } from './GitPathspec.js';

const bareOptions = ['-c', 'safe.bareRepository=all', '-c', 'safe.directory=*'];
const CHUNK_SIZE = 200;
type Executor = Pick<GitExecutionClient, 'execute'>;

/**
 * One full-history read per <=200 ordinary pathspecs. Attribute pathspecs use
 * singleton chunks so Git owns their matching: check-attr's text protocol cannot
 * distinguish boolean set/unset from the literal string values "set"/"unset".
 * Every chunk retains the same default per-path history simplification.
 */
export async function batchedPathChurn(
  execution: Executor,
  bare: string,
  head: string,
  paths: readonly string[],
  since: Date,
  context: GitExecutionOptions = {},
): Promise<{ path: string; commits90d: number }[]> {
  const unique = [...new Set(paths)];
  const entries = unique.map((requested) => ({
    requested,
    spec: churnPathspec(requested, context.env ?? process.env),
  }));
  const ordinary = entries.filter(({ spec }) => !spec.needsAttributes);
  const chunks = entries.filter(({ spec }) => spec.needsAttributes).map((entry) => [entry]);
  for (let start = 0; start < ordinary.length; start += CHUNK_SIZE)
    chunks.push(ordinary.slice(start, start + CHUNK_SIZE));
  const counts = new Map<string, number>();
  for (const entriesInChunk of chunks) {
    const chunk = entriesInChunk.map(({ requested }) => requested);
    const specs = entriesInChunk.map(({ spec }) => spec);
    const nativeAttributes = specs[0]?.needsAttributes === true;
    const history = await execution.execute({
      ...context,
      cwd: bare,
      operation: context.operation ?? 'git.path-churn.history',
      args: [
        ...bareOptions,
        'log',
        '--full-history',
        '--sparse',
        '--pretty=raw',
        '--log-size',
        '--raw',
        '--no-abbrev',
        '--no-abbrev-commit',
        '--diff-merges=separate',
        '--root',
        '-r',
        '-z',
        '--no-renames',
        '--no-color',
        '--no-decorate',
        '--no-show-signature',
        '--no-notes',
        `--since=${since.toISOString()}`,
        head,
        '--',
        ...(!nativeAttributes && specs.some((spec) => spec.requiresWholeHistory) ? [] : chunk),
      ],
    });
    const commits = parseChurnHistory(history.stdout);
    for (const { requested, spec } of entriesInChunk)
      counts.set(
        requested,
        countChurn(commits, (filename) => nativeAttributes || spec.matches(filename)),
      );
  }
  return unique.map((requested) => ({ path: requested, commits90d: counts.get(requested) ?? 0 }));
}
