import {
  GitExecutionAbortedError,
  type GitExecutionClient,
  type GitExecutionOptions,
  GitOutputLimitError,
  GitQueueFullError,
} from './GitExecution.js';
import { gitFallback } from './git-failure.js';
import { SAFE_BARE } from './safe-bare.js';

export interface GitBlobReference {
  // Usually a raw-diff object ID. Use revision:path where a zero diff side
  // may name a directory after a file/directory transition.
  readonly object: string;
  // Keep the original expression for git show's non-blob display semantics.
  readonly show: string;
}
export interface GitBatchObject {
  readonly type: 'blob' | 'tree' | 'commit' | 'tag';
  readonly content: Buffer;
}
export class GitBlobProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitBlobProtocolError';
  }
}

const OBJECT_HEADER = /^([a-f0-9]{40}|[a-f0-9]{64}) (blob|tree|commit|tag) (0|[1-9]\d*)$/;
const NEGATIVE_STATUSES = ['missing', 'ambiguous'] as const;

function negativeReplyLength(output: Buffer, at: number, reference: string): number | undefined {
  for (const status of NEGATIVE_STATUSES) {
    const reply = Buffer.from(`${reference} ${status}\n`);
    if (output.subarray(at, at + reply.length).equals(reply)) return reply.length;
  }
}

// Git 2.39 (the Linux image) supports -z, not -Z. Input is NUL-delimited;
// successful replies are byte-sized. Negative replies are matched against the
// exact known request, so embedded newlines cannot split an error pathname.
export function decodeGitBlobBatch(
  output: Buffer,
  references: readonly string[],
): (GitBatchObject | null)[] {
  let at = 0;
  const objects: (GitBatchObject | null)[] = [];
  for (const reference of references) {
    const negative = negativeReplyLength(output, at, reference);
    if (negative !== undefined) {
      at += negative;
      objects.push(null);
      continue;
    }
    const end = output.indexOf(10, at);
    if (end === -1) throw new GitBlobProtocolError('Incomplete Git batch header');
    const header = OBJECT_HEADER.exec(output.toString('utf8', at, end));
    if (header === null) throw new GitBlobProtocolError('Invalid Git batch header');
    const size = Number(header[3]);
    if (!Number.isSafeInteger(size)) throw new GitBlobProtocolError('Unsafe Git batch object size');
    const start = end + 1;
    const after = start + size;
    if (!Number.isSafeInteger(after) || after >= output.length || output.at(after) !== 10)
      throw new GitBlobProtocolError('Incomplete Git batch object');
    objects.push({
      type: header[2] as GitBatchObject['type'],
      content: output.subarray(start, after),
    });
    at = after + 1;
  }
  if (at !== output.length) throw new GitBlobProtocolError('Unexpected trailing Git batch output');
  return objects;
}

function mustPropagate(error: unknown, context: GitExecutionOptions): void {
  context.signal?.throwIfAborted();
  if (
    error instanceof GitExecutionAbortedError ||
    error instanceof GitQueueFullError ||
    error instanceof GitOutputLimitError
  )
    throw error;
}
function valid(reference: GitBlobReference | null): reference is GitBlobReference {
  return (
    reference !== null &&
    reference.object !== '' &&
    reference.show !== '' &&
    !reference.object.includes('\0') &&
    !reference.show.includes('\0')
  );
}

type Execution = Pick<GitExecutionClient, 'execute'>;

async function showCompatibility(
  execution: Execution,
  cwd: string,
  expression: string,
  context: GitExecutionOptions,
): Promise<string | null> {
  try {
    context.signal?.throwIfAborted();
    const result = await execution.execute({
      ...context,
      cwd,
      args: [...SAFE_BARE.config.flatMap((value) => ['-c', value]), 'show', expression],
    });
    return result.stdout.toString('utf8');
  } catch (error) {
    mustPropagate(error, context);
    return gitFallback(null, { op: 'readFilesAtSha.show', extra: { expression } })(error);
  }
}

async function compatibilityRead(
  execution: Execution,
  cwd: string,
  requests: readonly (GitBlobReference | null)[],
  context: GitExecutionOptions,
): Promise<(string | null)[]> {
  const values: (string | null)[] = [];
  const resolved = new Map<string, string | null>();
  for (const request of requests) {
    if (!valid(request)) {
      values.push(null);
      continue;
    }
    if (!resolved.has(request.show))
      resolved.set(request.show, await showCompatibility(execution, cwd, request.show, context));
    values.push(resolved.get(request.show) ?? null);
  }
  return values;
}

export async function readGitBlobBatch(
  execution: Execution,
  cwd: string,
  requests: readonly (GitBlobReference | null)[],
  context: GitExecutionOptions = {},
): Promise<(string | null)[]> {
  const references = [...new Set(requests.filter(valid).map((request) => request.object))];
  if (references.length === 0) return requests.map(() => null);
  let objects: (GitBatchObject | null)[];
  try {
    const result = await execution.execute({
      ...context,
      cwd,
      args: [...SAFE_BARE.config.flatMap((value) => ['-c', value]), 'cat-file', '--batch', '-z'],
      input: Buffer.from(`${references.join('\0')}\0`),
    });
    objects = decodeGitBlobBatch(result.stdout, references);
  } catch (error) {
    mustPropagate(error, context);
    // A corrupt object can stop cat-file before later requests. Legacy show
    // still answers each path independently; preserve that error/null boundary.
    return compatibilityRead(execution, cwd, requests, context);
  }
  const byReference = new Map(
    references.map((reference, index) => [reference, objects.at(index) ?? null]),
  );
  const displays = new Map<string, string | null>();
  const values: (string | null)[] = [];
  for (const request of requests) {
    if (!valid(request)) {
      values.push(null);
      continue;
    }
    const object = byReference.get(request.object);
    if (object == null) values.push(null);
    else if (object.type === 'blob') values.push(object.content.toString('utf8'));
    else {
      if (!displays.has(request.show))
        displays.set(request.show, await showCompatibility(execution, cwd, request.show, context));
      values.push(displays.get(request.show) ?? null);
    }
  }
  return values;
}
