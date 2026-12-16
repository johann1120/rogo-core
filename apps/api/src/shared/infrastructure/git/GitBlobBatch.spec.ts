import { describe, expect, it, vi } from 'vitest';
import { decodeGitBlobBatch, GitBlobProtocolError, readGitBlobBatch } from './GitBlobBatch.js';
import {
  GitExecutionAbortedError,
  type GitExecutionRequest,
  GitOutputLimitError,
  GitQueueFullError,
} from './GitExecution.js';

const OID = 'a'.repeat(40);
function object(type: string, body: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(`${OID} ${type} ${String(body.length)}\n`),
    body,
    Buffer.from('\n'),
  ]);
}
function transport(stdout: Buffer) {
  const show = vi.fn((_expression: string) => Promise.resolve(Buffer.from('display\n')));
  const execute = vi.fn(async (request: GitExecutionRequest) => ({
    stdout: request.args.includes('cat-file') ? stdout : await show(request.args.at(-1) ?? ''),
    stderr: Buffer.alloc(0),
  }));
  return { execute, show };
}

describe('Git cat-file batch byte protocol', () => {
  it('decodes full binary/empty bodies and exact missing replies with embedded newline names', () => {
    const missing = 'HEAD:space 雪\n"quoted".txt';
    const bytes = Buffer.from([0, 255, 10, 13, 0]);
    const output = Buffer.concat([
      object('blob', bytes),
      object('blob', Buffer.alloc(0)),
      Buffer.from(`${missing} missing\n`),
    ]);
    expect(decodeGitBlobBatch(output, [OID, 'empty', missing])).toEqual([
      { type: 'blob', content: bytes },
      { type: 'blob', content: Buffer.alloc(0) },
      null,
    ]);
  });

  it('accepts SHA-256 identifiers and preserves non-blob types for compatibility rendering', () => {
    const output = Buffer.concat([
      Buffer.from(`${'b'.repeat(64)} tree 3\n`),
      Buffer.from([0, 1, 2, 10]),
    ]);
    expect(decodeGitBlobBatch(output, ['tree'])).toEqual([
      { type: 'tree', content: Buffer.from([0, 1, 2]) },
    ]);
  });

  it.each([
    [Buffer.from('header without newline'), ['ref']],
    [Buffer.from(`${OID} blob 3\na\n`), ['ref']],
    [Buffer.from(`${OID} blob 1\nab`), ['ref']],
    [Buffer.from(`${OID} blob 9007199254740992\n`), ['ref']],
    [Buffer.from(`${OID} unknown 0\n\n`), ['ref']],
    [Buffer.concat([object('blob', Buffer.from('a')), Buffer.from('extra')]), ['ref']],
  ])('rejects malformed or truncated replies instead of accepting partial content', (output, refs) => {
    expect(() => decodeGitBlobBatch(output, refs)).toThrow(GitBlobProtocolError);
  });
});

describe('one blob batch owner', () => {
  it('deduplicates requests while retaining ordered nulls and complete untrimmed decoded values', async () => {
    const io = transport(object('blob', Buffer.from('  whole\n\0')));
    const reference = { object: OID, show: 'HEAD:file' };
    expect(await readGitBlobBatch(io, '/repo', [reference, null, reference])).toEqual([
      '  whole\n\0',
      null,
      '  whole\n\0',
    ]);
    expect(io.execute).toHaveBeenCalledOnce();
    expect(io.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(['cat-file', '--batch', '-z']),
        input: Buffer.from(`${OID}\0`),
        cwd: '/repo',
      }),
    );
    expect(io.show).not.toHaveBeenCalled();
  });

  it('uses the original show expression for non-blob text and deduplicates matching displays', async () => {
    const io = transport(object('tree', Buffer.from([0, 1])));
    const first = { object: OID, show: 'HEAD:dir' };
    const second = { object: OID, show: 'HEAD:other-dir' };
    expect(await readGitBlobBatch(io, '/repo', [first, second, first])).toEqual([
      'display\n',
      'display\n',
      'display\n',
    ]);
    expect(io.show.mock.calls).toEqual([['HEAD:dir'], ['HEAD:other-dir']]);
  });

  it('keeps missing and invalid NUL argument outcomes null without hiding other values', async () => {
    const io = transport(Buffer.from('HEAD:missing missing\n'));
    expect(
      await readGitBlobBatch(io, '/repo', [
        { object: 'HEAD:missing', show: 'HEAD:missing' },
        { object: OID, show: 'HEAD:invalid\0path' },
      ]),
    ).toEqual([null, null]);
    expect(io.show).not.toHaveBeenCalled();
  });

  it('retains independent old show/null semantics when a corrupt batch cannot finish', async () => {
    const io = transport(Buffer.from('truncated'));
    io.show
      .mockRejectedValueOnce(new Error('missing path'))
      .mockResolvedValueOnce(Buffer.from('later complete\n'));
    expect(
      await readGitBlobBatch(io, '/repo', [
        { object: 'one', show: 'HEAD:one' },
        { object: 'two', show: 'HEAD:two' },
      ]),
    ).toEqual([null, 'later complete\n']);
    expect(io.show).toHaveBeenCalledTimes(2);
  });

  it.each([
    new GitQueueFullError(),
    new GitExecutionAbortedError('deadline'),
    new GitOutputLimitError(10, 'stdout'),
  ])('propagates execution admission, deadline and capacity failure without starting compatibility reads', async (error) => {
    const io = transport(Buffer.alloc(0));
    io.execute.mockRejectedValue(error);
    await expect(readGitBlobBatch(io, '/repo', [{ object: OID, show: 'HEAD:file' }])).rejects.toBe(
      error,
    );
    expect(io.show).not.toHaveBeenCalled();
  });

  it('keeps the shared output ceiling on non-blob compatibility display reads', async () => {
    const io = transport(object('commit', Buffer.from('metadata')));
    const capacity = new GitOutputLimitError(10, 'stdout');
    io.show.mockRejectedValue(capacity);
    await expect(
      readGitBlobBatch(io, '/repo', [{ object: OID, show: 'HEAD:module' }]),
    ).rejects.toBe(capacity);
    expect(io.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        args: ['-c', 'safe.bareRepository=all', '-c', 'safe.directory=*', 'show', 'HEAD:module'],
      }),
    );
  });

  it('propagates cancellation during compatibility reads rather than returning an invented missing value', async () => {
    const controller = new AbortController();
    const io = transport(object('tree', Buffer.alloc(0)));
    io.show.mockImplementation(() => {
      controller.abort();
      return Promise.reject(new Error('stopped'));
    });
    await expect(
      readGitBlobBatch(io, '/repo', [{ object: OID, show: 'HEAD:dir' }], {
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(Error);
  });

  it('does not start Git when every side is absent', async () => {
    const io = transport(Buffer.alloc(0));
    expect(await readGitBlobBatch(io, '/repo', [null, null])).toEqual([null, null]);
    expect(io.execute).not.toHaveBeenCalled();
  });
});
