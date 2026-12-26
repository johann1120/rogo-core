import { promises as disk } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { sha256 } from '../../core/domain/content-digest.js';
import { processGitExecution } from './GitExecution.js';

import { inspectHistory, loadLfs, restoreLfs } from './workspace-lfs.js';

const oid = z.string().regex(/^[0-9a-f]{40}$/);
const selection = z.strictObject({
  head: oid,
  branch: z.string().min(1).nullable(),
  tree: oid,
  indexTree: oid.optional(),
  refs: z.record(z.string(), oid).optional(),
});
const base = selection.extend({
  version: z.literal(1),
  indexTree: oid,
  refs: z.record(z.string(), oid),
  pack: z.string().min(1),
  lfs: z.record(z.string(), z.string()),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
});

export type WorkspaceArchive = z.infer<typeof base> & {
  modules: { file: string; workspace: WorkspaceArchive }[];
};
export const archive: z.ZodType<WorkspaceArchive> = base.extend({
  modules: z.array(z.strictObject({ file: z.string(), workspace: z.lazy(() => archive) })),
});
type Selection = z.infer<typeof selection>;
type Pinned = Pick<Selection, 'head'> & Partial<Selection>;

function repository(cwd: string, extra: NodeJS.ProcessEnv = {}) {
  const bytes = async (args: string[], input?: Buffer) => {
    const result = await processGitExecution.execute({
      cwd,
      args: ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
      env: {
        PATH: process.env['PATH'],
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_NO_REPLACE_OBJECTS: '1',
        GIT_NO_LAZY_FETCH: '1',
        GIT_ALLOW_PROTOCOL: '',
        GIT_OPTIONAL_LOCKS: '0',
        ...extra,
      },
      maxBuffer: 256 * 1024 * 1024,
      ...(input ? { input } : {}),
    });
    return result.stdout;
  };
  const run = async (...args: string[]) => {
    const result = await bytes(args);
    return result.toString().trimEnd();
  };
  return { run, bytes };
}

type Repo = ReturnType<typeof repository>;

async function readState(source: string, scratch: string, objects: string) {
  const repo = repository(source);
  const head = await repo.run('rev-parse', 'HEAD');
  const branch = (await repo.run('branch', '--show-current')) || null;
  const staged = await repo.bytes(['ls-files', '--stage', '-z']);
  const temp = repository(source, {
    GIT_DIR: scratch,
    GIT_WORK_TREE: source,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: objects,
  });
  await temp.run('read-tree', '--empty');
  await temp.bytes(['update-index', '-z', '--index-info'], staged);
  const indexTree = await temp.run('write-tree');
  await temp.run('add', '-A', '--', '.');
  const tree = await temp.run('write-tree');
  return selection.parse({ head, branch, tree, indexTree });
}

function roots(state: Selection & { indexTree: string }) {
  return [state.head, state.tree, state.indexTree, ...Object.values(state.refs ?? {})];
}

async function validateState(repo: Repo, state: Selection & { indexTree: string }) {
  const { run } = repo;
  if (state.branch) await run('check-ref-format', '--branch', state.branch);
  for (const [name, value] of Object.entries(state.refs ?? {})) {
    if (!name.startsWith('refs/heads/') && !name.startsWith('refs/tags/'))
      throw new Error('Only approved branches and tags may be restored');
    await run('check-ref-format', name);
    if (state.branch && name === `refs/heads/${state.branch}` && value !== state.head)
      throw new Error('Branch conflicts with the selected head');
  }
  if ((await run('cat-file', '-t', state.head)) !== 'commit') throw new Error('Invalid head');
  for (const tree of new Set([
    state.tree,
    state.indexTree,
    await run('rev-parse', `${state.head}^{tree}`),
  ])) {
    await validateTree(repo, tree);
  }
}

async function checkConfig(name: string, read: () => Promise<string>) {
  if (/^\.npmrc$|^\.env\..*(?:example|template)$/i.test(name)) {
    const text = await read();
    const lines = text.split('\n');
    for (const line of lines) {
      const [key, ...parts] = line.split('=');
      if (
        !key ||
        key.trimStart().startsWith('#') ||
        !/auth|password|secret|token|key|credential/i.test(key)
      )
        continue;
      const value = parts.join('=').trim();
      if (value && !/^\$\{\w+\}$/.test(value))
        throw new Error('Possible credential in configuration');
    }
    return;
  }
  if (
    /^(?:\.env|\.netrc|id_rsa|id_ed25519)$/i.test(name) ||
    /^\.env\./i.test(name) ||
    /\.(?:pem|key)$/i.test(name)
  )
    throw new Error('Possible credential file in workspace');
}

async function validateTree({ run }: Repo, tree: string) {
  if ((await run('cat-file', '-t', tree)) !== 'tree') throw new Error('Invalid tree');
  const listing = await run('ls-tree', '-rz', tree);
  const files = listing.split('\0');
  for (const file of files) {
    const name = file.slice(file.indexOf('\t') + 1);
    await checkConfig(path.basename(name), () =>
      run('cat-file', 'blob', file.split('\t')[0]?.split(' ')[2] ?? ''),
    );
    if (file.startsWith('120000 ')) {
      const target = await run('cat-file', 'blob', file.slice(12, 52));
      if (path.isAbsolute(target) || path.join(path.dirname(name), target).split('/')[0] === '..')
        throw new Error('Symlink escapes workspace');
    }
  }
}

function gitLinks(listing: string) {
  const links = new Map<string, string>();
  for (const entry of listing.split('\0')) {
    if (!entry.startsWith('160000 ')) continue;
    const [mode, file] = entry.split(/\t(.*)/s);
    if (
      !mode ||
      !file ||
      path.isAbsolute(file) ||
      file
        .split('/')
        .some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')
    )
      throw new Error('Invalid submodule path');
    links.set(file, oid.parse(mode.slice(-40)));
  }
  return links;
}

async function captureModules(source: string, listing: string, pinned: boolean) {
  const modules: WorkspaceArchive['modules'] = [];
  for (const [file, head] of gitLinks(listing)) {
    const directory = path.join(await disk.realpath(source), file);
    const location = await disk.realpath(directory).catch((error: unknown) => {
      throw new Error('Missing submodule checkout', { cause: error });
    });
    if (
      location !== directory ||
      (await repository(directory).run('rev-parse', '--show-toplevel')) !== directory
    )
      throw new Error('Missing or linked submodule checkout');
    const workspace = await captureWorkspace(directory, pinned ? { head } : undefined);
    if (workspace.head !== head) throw new Error('Submodule moved during capture');
    modules.push({ file, workspace });
  }
  return modules;
}

async function restoreModules(
  worktree: string,
  listing: string,
  modules: WorkspaceArchive['modules'],
) {
  const links = gitLinks(listing);
  if (links.size !== modules.length) throw new Error('Incomplete submodule inventory');
  for (const [index, { file, workspace }] of modules.entries()) {
    if (links.get(file) !== workspace.head) throw new Error('Submodule selection mismatch');
    links.delete(file);
    const nested = await restoreWorkspace(
      workspace,
      path.join(path.dirname(worktree), `module-${String(index)}`),
    );
    await disk.rename(nested.worktree, path.join(worktree, file));
  }
}

export async function captureWorkspace(
  directory: string,
  pinned?: Pinned,
): Promise<WorkspaceArchive> {
  const source = path.resolve(directory);
  const scratch = await disk.mkdtemp(path.join(tmpdir(), 'activity-git-'));
  try {
    const objects = await repository(source).run(
      'rev-parse',
      '--path-format=absolute',
      '--git-path',
      'objects',
    );
    if (objects.includes(path.delimiter)) throw new Error('Ambiguous object directory');
    const repo = repository(scratch, { GIT_ALTERNATE_OBJECT_DIRECTORIES: objects });
    await repo.run('init', '--bare', '--template=');
    const start = pinned
      ? selection.parse({
          ...pinned,
          branch: pinned.branch ?? null,
          tree: pinned.tree ?? (await repo.run('rev-parse', `${oid.parse(pinned.head)}^{tree}`)),
        })
      : await readState(source, scratch, objects);
    const state = {
      ...start,
      refs: start.refs ?? {},
      indexTree: start.indexTree ?? (await repo.run('rev-parse', `${start.head}^{tree}`)),
    };
    await validateState(repo, state);
    const modules = await captureModules(
      source,
      await repo.run('ls-tree', '-rz', state.tree),
      pinned !== undefined,
    );
    const pointers = await inspectHistory(repo.bytes, roots(state));
    const lfs = await loadLfs(path.dirname(await disk.realpath(objects)), pointers);
    const pack = await repo.bytes(
      ['pack-objects', '--revs', '--stdout', '--no-reuse-delta'],
      Buffer.from(`${roots(state).join('\n')}\n`),
    );
    if (
      !pinned &&
      JSON.stringify(start) !== JSON.stringify(await readState(source, scratch, objects))
    )
      throw new Error('Workspace changed during capture');
    return {
      version: 1,
      ...state,
      modules,
      lfs,
      pack: pack.toString('base64'),
      digest: sha256(pack),
    };
  } finally {
    await disk.rm(scratch, { recursive: true, force: true });
  }
}

async function restoreObjects(
  remote: Repo,
  local: Repo,
  state: WorkspaceArchive,
  pack: Buffer,
  linkedPath?: string,
) {
  for (const repo of linkedPath ? [remote] : [remote, local]) {
    await repo.bytes(['index-pack', '--stdin', '--strict'], pack);
    if (await repo.run('fsck', '--unreachable', '--no-reflogs', ...roots(state)))
      throw new Error('Unexpected objects outside selected history');
    if (repo === remote) await validateState(repo, state);
    for (const [ref, value] of Object.entries(state.refs)) await repo.run('update-ref', ref, value);
    if (state.branch) await repo.run('symbolic-ref', 'HEAD', `refs/heads/${state.branch}`);
    await repo.run('update-ref', ...(state.branch ? [] : ['--no-deref']), 'HEAD', state.head);
  }
}

export async function restoreWorkspace(
  input: WorkspaceArchive,
  directory: string,
  linkedPath?: string,
): Promise<{ worktree: string; origin: string }> {
  const state = archive.parse(input);
  const pack = Buffer.from(state.pack, 'base64');
  if (sha256(pack) !== state.digest) throw new Error('Workspace pack checksum mismatch');
  const root = path.resolve(directory);
  await disk.mkdir(root, { mode: 0o700 });
  try {
    const worktree = linkedPath ?? path.join(root, 'worktree');
    const origin = path.join(root, 'origin.git');
    const init = repository(root);
    await init.run('init', '--bare', '--template=', origin);
    if (!linkedPath) await init.run('init', '--template=', worktree);
    const local = repository(worktree);
    const remote = repository(origin);
    await restoreObjects(remote, local, state, pack, linkedPath);
    if (linkedPath) {
      await remote.run(
        'worktree',
        'add',
        '--force',
        '--no-checkout',
        ...(state.branch ? [] : ['--detach']),
        worktree,
        state.branch ?? state.head,
      );
      if ((await local.run('rev-parse', 'HEAD')) !== state.head)
        throw new Error('Wrong linked checkout head');
    }
    await local.run('remote', 'add', 'origin', origin);
    await local.run('read-tree', '--reset', '-u', state.tree);
    await local.run('read-tree', state.indexTree);
    const pointers = await inspectHistory(local.bytes, roots(state));
    const listing = await local.run('ls-tree', '-rz', state.tree);
    await restoreLfs(
      pointers,
      state.lfs,
      await disk.realpath(worktree),
      origin,
      listing,
      !!linkedPath,
    );
    await restoreModules(worktree, listing, state.modules);
    return { worktree, origin };
  } catch (error) {
    await disk.rm(root, { recursive: true, force: true });
    throw error;
  }
}

async function withPack<T>(
  pack: Buffer,
  use: (repo: Repo, source: string) => Promise<T>,
): Promise<T> {
  const source = await disk.mkdtemp(path.join(tmpdir(), 'activity-pack-'));
  try {
    const repo = repository(source);
    await repo.run('init', '--bare', '--template=');
    await repo.bytes(['index-pack', '--strict', '--stdin'], pack);
    return await use(repo, source);
  } finally {
    await disk.rm(source, { recursive: true, force: true });
  }
}

export function verifyPack(pack: Buffer, oids: string[]): Promise<string[]> {
  return withPack(pack, async ({ bytes, run }) => {
    const ids = z.array(oid).parse(oids);
    if (ids.length === 0) {
      if (await run('cat-file', '--batch-all-objects', '--batch-check'))
        throw new Error('Unrequested Git objects');
      return [];
    }
    const result = await bytes(['cat-file', '--batch-check'], Buffer.from(`${ids.join('\n')}\n`));
    const lines = result.toString().trimEnd().split('\n');
    if (lines.length !== ids.length) throw new Error('Incomplete object inventory');
    const missing = ids.filter((id, index) => lines.at(index) === `${id} missing`);
    const found = ids.filter((id) => !missing.includes(id));
    if (await run('fsck', '--unreachable', '--no-reflogs', ...found))
      throw new Error('Unrequested Git objects');
    if (found.length > 0) await inspectHistory(bytes, found);
    return missing;
  });
}

export function captureWorkspaceFromPack(pack: Buffer, pinned: Pinned) {
  return withPack(pack, (_repo, source) => captureWorkspace(source, pinned));
}

export function workspaceDelta(before: WorkspaceArchive, after: WorkspaceArchive) {
  return withPack(Buffer.from(before.pack, 'base64'), async ({ bytes }) => {
    await bytes(['index-pack', '--strict', '--stdin'], Buffer.from(after.pack, 'base64'));
    const patch = await bytes([
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--binary',
      oid.parse(before.tree),
      oid.parse(after.tree),
      '--',
    ]);
    return {
      before: before.tree,
      after: after.tree,
      digest: sha256(patch),
      patch: patch.toString('base64'),
    };
  });
}
