/* eslint-disable security/detect-non-literal-fs-filename -- temp folders this spec creates */
// `prepareGate` — the one async step before a pure gate (design-review-convergence
// 5.3): the bounded, contained worktree reader it uses and the submit gate
// awaiting the hook. The symbol lookup the design gate judges with is the
// citation reader's `findSymbol` (test/unit/shared/citation/symbols.spec.ts). The
// engine's half (file mode, finalize, a recorded draft) is in `engine.spec.ts`.

import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { SubmitRejection } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { SessionToolDefinition } from '../../../src/agent-execution/core/ports/session-tools.js';
import type { SubmitGateContract } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  gateSubmit,
  judgedGateContext,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  createSubmitReader,
  readCited,
  readWorktreeFiles,
} from '../../../src/change-requests/core/structured-contract/worktree-read.js';
import { getLogger } from '../../../src/logger.js';

let root: string;
let outside: string;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'rogo-worktree-read-'));
  outside = await mkdtemp(path.join(tmpdir(), 'rogo-worktree-outside-'));
  await mkdir(path.join(root, 'src'));
  await writeFile(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  await writeFile(path.join(root, 'src', 'b.ts'), 'export const b = 2;\n');
  await writeFile(path.join(root, '..dotted'), 'not a parent\n');
  await writeFile(path.join(outside, 'secret.txt'), 'secret\n');
  await symlink(path.join(outside, 'secret.txt'), path.join(root, 'src', 'escape.txt'));
  await symlink(path.join(root, 'src', 'a.ts'), path.join(root, 'src', 'alias.ts'));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe('readWorktreeFiles — bounded and contained', () => {
  it('reads a file by its normalised path, each path once', async () => {
    const reads = await readWorktreeFiles(root, ['./src/a.ts', 'src/a.ts', 'src/b.ts']);
    expect(reads).toEqual([
      { path: 'src/a.ts', content: 'export const a = 1;\n' },
      { path: 'src/b.ts', content: 'export const b = 2;\n' },
    ]);
  });

  it('never leaves the worktree: `..`, an absolute path, a symlink out', async () => {
    const reads = await readWorktreeFiles(root, [
      '../etc/passwd',
      'src/../../etc/passwd',
      '/etc/passwd',
      path.join(outside, 'secret.txt'),
      'C:/Windows/win.ini',
      'src/escape.txt',
    ]);
    expect(reads.map((read) => [read.path, read.content, read.notChecked])).toEqual([
      ['../etc/passwd', null, 'outside_worktree'],
      ['src/../../etc/passwd', null, 'outside_worktree'],
      ['/etc/passwd', null, 'outside_worktree'],
      [path.join(outside, 'secret.txt'), null, 'outside_worktree'],
      ['C:/Windows/win.ini', null, 'outside_worktree'],
      ['src/escape.txt', null, 'outside_worktree'],
    ]);
  });

  it('follows a symlink that stays inside, and reads a name that only starts with `..`', async () => {
    const reads = await readWorktreeFiles(root, ['src/alias.ts', '..dotted']);
    expect(reads.map((read) => read.content)).toEqual(['export const a = 1;\n', 'not a parent\n']);
  });

  it('marks what it will not read not checked: missing, a folder, oversized, past the file cap', async () => {
    const reads = await readWorktreeFiles(root, ['nope.ts', 'src', 'src/a.ts', 'src/b.ts'], {
      maxBytes: 5,
      maxFiles: 3,
    });
    // one-citation-reader-and-shared-helpers 1.1: a missing file is `absent` (was `unreadable`).
    expect(reads.map((read) => [read.path, read.notChecked])).toEqual([
      ['nope.ts', 'absent'],
      ['src', 'not_a_file'],
      ['src/a.ts', 'oversized'],
      ['src/b.ts', 'over_file_cap'],
    ]);
    expect(reads.every((read) => read.content === null)).toBe(true);
  });

  it('reads nothing from a worktree that is not there, and does not throw', async () => {
    const reads = await readWorktreeFiles(path.join(root, 'gone'), ['src/a.ts']);
    expect(reads).toEqual([{ path: 'src/a.ts', content: null, notChecked: 'unreadable' }]);
  });
});

// one-citation-reader-and-shared-helpers 4.6: the one `readCited` both designs' `prepareGate` read
// their cited files through (it was a copy in each contract).
describe('readCited — the cited files a prepareGate reads', () => {
  it('reads nothing when there is nothing to read, or nowhere to read it from', async () => {
    expect(await readCited([], root)).toBeNull();
    expect(await readCited([], root, createSubmitReader(root))).toBeNull();
    // A gate context with no worktree, as a contract hands its `worktreeRoot`.
    const rootless: { worktreeRoot?: string } = {};
    expect(await readCited(['src/a.ts'], rootless.worktreeRoot)).toBeNull();
  });

  it('reads on its own from the worktree when no reader is handed', async () => {
    expect(await readCited(['./src/a.ts', 'nope.ts'], root)).toEqual([
      { path: 'src/a.ts', content: 'export const a = 1;\n' },
      { path: 'nope.ts', content: null, notChecked: 'absent' },
    ]);
  });

  it("reads through the submit's reader, on its one budget, ahead of the root", async () => {
    const reader = createSubmitReader(root, { maxFiles: 1 });
    await reader.read(['src/b.ts']);
    const reads = await readCited(['src/b.ts', 'src/a.ts'], path.join(root, 'gone'), reader);
    expect(reads?.map((read) => [read.path, read.notChecked ?? 'read'])).toEqual([
      ['src/b.ts', 'read'],
      ['src/a.ts', 'over_file_cap'],
    ]);
  });
});

// ── the submit gate awaits the hook ──────────────────────────────────────────

const schema = z.object({ note: z.string() });
type Payload = z.infer<typeof schema>;
interface Ctx {
  // What the hook read for THIS payload; the gate refuses on it.
  read?: string;
}

function contract(prepareGate?: (payload: Payload, ctx: Ctx) => Promise<Ctx>) {
  const base: SubmitGateContract<Payload, Ctx> = {
    id: 'prepare_test@1',
    submitTool: 'submit_prepare_test',
    schema,
    gate: (_payload, ctx) => (ctx.read === 'bad' ? 'the file says bad' : null),
    gateFindings: (_payload, ctx) =>
      ctx.read === 'bad' ? [{ code: 'read_bad', reason: 'the file says bad' }] : [],
  };
  return prepareGate === undefined ? base : { ...base, prepareGate };
}

function gated(c: SubmitGateContract<Payload, Ctx>, ctx: Ctx = {}) {
  const rejections: SubmitRejection[] = [];
  const inner: SessionToolDefinition = {
    name: c.submitTool,
    description: '',
    inputSchema: {},
    handler: () => Promise.resolve({ submitted: true }),
  };
  const tool = gateSubmit(inner, c, ctx, (rejection) => {
    rejections.push(rejection);
    return Promise.resolve();
  });
  return { call: (raw: Record<string, unknown>) => tool.handler(raw, {} as never), rejections };
}

// A hook that reads only after a turn of the event loop: a gate that did not
// await it would judge the context without `read`.
const lateRead = async (payload: Payload, ctx: Ctx): Promise<Ctx> => {
  await new Promise((resolve) => setTimeout(resolve, 1));
  return { ...ctx, read: payload.note };
};

describe('gateSubmit — prepareGate is awaited before the gate', () => {
  it('judges with what the hook read for this payload', async () => {
    const h = gated(contract(lateRead));
    await expect(h.call({ note: 'bad' })).rejects.toThrow('the file says bad');
    expect(h.rejections).toEqual([{ kind: 'gate', issues: [], codes: ['read_bad'] }]);
    await expect(h.call({ note: 'fine' })).resolves.toEqual({ submitted: true });
  });

  it('keeps the run context unchanged — each payload is judged on its own read', async () => {
    const ctx: Ctx = {};
    const h = gated(contract(lateRead), ctx);
    await expect(h.call({ note: 'bad' })).rejects.toThrow();
    expect(ctx).toEqual({});
  });

  it('a hook that throws has read nothing: the payload is judged unextended, and it is logged', async () => {
    const warn = vi.spyOn(getLogger(), 'warn');
    const h = gated(contract(() => Promise.reject(new Error('disk on fire'))));
    await expect(h.call({ note: 'bad' })).resolves.toEqual({ submitted: true });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        contractId: 'prepare_test@1',
        err: expect.objectContaining({ message: 'disk on fire' }),
      }),
      'submit_gate.prepare_failed',
    );
    warn.mockRestore();
  });

  it('each round is one contract.submit.decided line: refused at warn with its rule and reason, accepted at info (run-logging 6.1)', async () => {
    const warn = vi.spyOn(getLogger(), 'warn');
    const info = vi.spyOn(getLogger(), 'info');
    try {
      const h = gated(contract(lateRead));
      await expect(h.call({ note: 'bad' })).rejects.toThrow();
      await expect(h.call({ note: 'fine' })).resolves.toEqual({ submitted: true });
      expect(warn.mock.calls.filter(([, msg]) => msg === 'contract.submit.decided')).toEqual([
        [
          {
            contractId: 'prepare_test@1',
            submitTool: 'submit_prepare_test',
            stage: 'submit',
            decision: 'refused',
            kind: 'gate',
            codes: ['read_bad'],
            issues: 0,
            reason: 'the file says bad',
          },
          'contract.submit.decided',
        ],
      ]);
      expect(info.mock.calls.filter(([, msg]) => msg === 'contract.submit.decided')).toEqual([
        [
          {
            contractId: 'prepare_test@1',
            submitTool: 'submit_prepare_test',
            stage: 'submit',
            decision: 'accepted',
          },
          'contract.submit.decided',
        ],
      ]);
    } finally {
      warn.mockRestore();
      info.mockRestore();
    }
  });

  it('a contract without the hook is judged with its context as it is', async () => {
    const ctx: Ctx = { read: 'bad' };
    expect(await judgedGateContext(contract(), { note: 'x' }, ctx)).toBe(ctx);
    await expect(gated(contract(), ctx).call({ note: 'x' })).rejects.toThrow('the file says bad');
  });
});
