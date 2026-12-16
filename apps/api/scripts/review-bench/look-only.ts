// A look-only copy of a bench worktree, handed to a run the way the api hands one
// (`LookOnlyCopyAccess`, models/core/domain/subscriptions/look-only-copy.ts): the subscription gate
// opens it for a link whose harness cannot hold a read-only run (`readOnly: 'checked'` — Codex, the
// claim verifier's), runs there, reads what changed in it, and removes it. What
// `SimpleGitService.openLookOnlyCopy` does for a change request's worktree, done for the bench's
// scratch one (a detached checkout of a design's base SHA, `worktrees.ts`):
//
//   open     a second detached checkout of the worktree's HEAD beside it, at
//            `<worktree>.look-only/<copy id>` — the folder shape the verifier's answer reader strips
//            from a path written absolute (`claim-verifier-prompt.ts`) — with the worktree's working
//            tree (untracked files in, ignored ones out) and index put on it; its start snapshot
//            (HEAD, the working tree as a tree, the index as a tree) and its refs as one digest
//   changes  the files whose content differs from the start tree, whether the index or a ref moved
//   remove   the checkout dropped from the repository's worktree list and from disk; its folder
//            with its last copy. Whatever is left is removed with the pool's scratch folder.
//
// The bench runs a design's verifier batches side by side, each opening a copy of the same
// worktree: opening and removing one take the worktree's index and the repository's worktree list,
// so they run one at a time per worktree (`serially`). The runs in the copies do not wait.

/* eslint-disable security/detect-non-literal-fs-filename -- the bench's own scratch folders */

import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, rmdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type {
  LookOnlyChanges,
  LookOnlyCopy,
  LookOnlyCopyAccess,
} from '../../src/models/core/domain/subscriptions/look-only-copy.js';
import { sha256 } from '../../src/shared/core/domain/content-digest.js';

import { processGitExecution } from '../../src/shared/infrastructure/git/GitExecution.js';

async function git(dir: string, args: readonly string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await processGitExecution.execFile(['-c', 'safe.directory=*', ...args], {
    cwd: dir,
    maxBuffer: 64 * 1024 * 1024,
    ...(env !== undefined && { env: { ...process.env, ...env } }),
  });
  return stdout;
}

// A git command's one line of output, trimmed.
async function gitLine(
  dir: string,
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  const out = await git(dir, args, env);
  return out.trim();
}

// The tail of each worktree's queue of opens and removes.
const queues = new Map<string, Promise<unknown>>();

// `work` after every open or remove of `worktree` asked before it.
function serially<T>(worktree: string, work: () => Promise<T>): Promise<T> {
  const before = queues.get(worktree) ?? Promise.resolve();
  const done = before.then(work, work);
  const tail = done.catch(() => null);
  queues.set(worktree, tail);
  void tail.then(() => {
    if (queues.get(worktree) === tail) queues.delete(worktree);
  });
  return done;
}

/** The look-only copies of `worktree`, as a run's `subscription.lookOnlyCopy` takes them. */
export function lookOnlyCopyOf(worktree: string): LookOnlyCopyAccess {
  const parent = `${worktree}.look-only`;
  return {
    open: () => serially(worktree, () => openCopy(worktree, parent)),
    async changes(copy: LookOnlyCopy): Promise<LookOnlyChanges> {
      const now = await workingTreeOf(copy.path);
      const diff = await git(copy.path, [
        'diff',
        '--name-only',
        '--no-renames',
        '-z',
        copy.start.tree,
        now,
      ]);
      const paths = diff
        .split('\0')
        .filter((entry) => entry !== '')
        .toSorted((a, b) => a.localeCompare(b));
      const index = await git(copy.path, ['write-tree']).then(
        (out) => out.trim(),
        () => null,
      );
      const refs = await refsDigest(copy.path).catch(() => null);
      return { paths, indexMoved: index !== copy.start.index, headMoved: refs !== copy.refs };
    },
    remove: (copy: LookOnlyCopy) =>
      serially(worktree, async () => {
        await dropCheckout(worktree, copy.path);
        // The copies folder goes with its last copy; another run's copy keeps it.
        await rmdir(parent).catch(() => null);
      }),
  };
}

async function openCopy(worktree: string, parent: string): Promise<LookOnlyCopy> {
  const copyPath = path.join(parent, randomUUID());
  const head = await gitLine(worktree, ['rev-parse', '--verify', 'HEAD']);
  const start = {
    head,
    tree: await workingTreeOf(worktree),
    index: await gitLine(worktree, ['write-tree']),
  };
  await mkdir(parent, { recursive: true });
  try {
    await git(worktree, ['worktree', 'add', '--detach', '--quiet', copyPath, head]);
    // The working tree from the snapshot's tree, then the index from its own — as the api's.
    await git(copyPath, ['read-tree', '--reset', '-u', start.tree]);
    await git(copyPath, ['read-tree', start.index]);
    await git(copyPath, ['update-index', '-q', '--refresh']).catch(() => '');
    return { path: copyPath, start, refs: await refsDigest(copyPath) };
  } catch (error) {
    await dropCheckout(worktree, copyPath);
    throw error;
  }
}

async function dropCheckout(worktree: string, copyPath: string): Promise<void> {
  await git(worktree, ['worktree', 'remove', '--force', copyPath]).catch(() => '');
  await rm(copyPath, { recursive: true, force: true });
  await git(worktree, ['worktree', 'prune']).catch(() => '');
}

// The working tree as a tree object: every file but the ignored ones, untracked ones included,
// written through an index of its own so the checkout's index is left as it is.
async function workingTreeOf(dir: string): Promise<string> {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'rogo-review-bench-index-'));
  const env = { GIT_INDEX_FILE: path.join(scratch, 'index') };
  try {
    await git(dir, ['read-tree', 'HEAD'], env);
    await git(dir, ['add', '-A'], env);
    return await gitLine(dir, ['write-tree'], env);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

// HEAD and every ref, as one digest: whether HEAD is detached and where it points, then each ref.
async function refsDigest(dir: string): Promise<string> {
  const head = await gitLine(dir, ['rev-parse', '--verify', 'HEAD']);
  const symbolic = await git(dir, ['symbolic-ref', '-q', 'HEAD']).then(
    (out) => out.trim(),
    () => '',
  );
  const refs = await git(dir, ['for-each-ref', '--format=%(objectname) %(refname)']);
  return sha256(`HEAD ${symbolic === '' ? 'detached' : symbolic} ${head}\n${refs}`);
}
