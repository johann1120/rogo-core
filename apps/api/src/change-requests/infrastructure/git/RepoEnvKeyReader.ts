// Bounded, read-only lookup of the governed repository's checks requirements.
// No fetch and no application template (.env.example): that template belongs to
// the governed application's own stack, not necessarily its checks.
/* eslint-disable security/detect-non-literal-fs-filename -- validated repository paths. */
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { getLogger } from '../../../logger.js';
import { isAbsence } from '../../../shared/core/domain/absent-on.js';
import {
  type GitExecutionClient,
  processGitExecution,
} from '../../../shared/infrastructure/git/GitExecution.js';
import { gitFallback, noteFsFailure } from '../../../shared/infrastructure/git/git-failure.js';
import { readRepoEnvSettings } from '../../core/domain/repo-env.js';
import type {
  RepoEnvKeyRead,
  RepoEnvKeyRepository,
  RepoRequiredKeys,
} from '../../core/domain/repo-env-keys.js';
import { barePath, repoEnvFile } from '../../core/domain/worktree-layout.js';
import { parseRepoEnv, readRepoEnvKeys } from './repo-env.js';

type TextRead = { state: 'present'; text: string } | { state: 'missing' | 'unreadable' };

export interface RepoEnvKeyReaderIo {
  readText: (file: string) => Promise<TextRead>;
  isDirectory: (dir: string) => Promise<boolean>;
  git: (dir: string, args: string[]) => Promise<string>;
  readKeys: (file: string) => Promise<RepoEnvKeyRead>;
}

const defaultIo = (execution: GitExecutionClient): RepoEnvKeyReaderIo => ({
  async readText(file) {
    try {
      return { state: 'present', text: await readFile(file, 'utf8') };
    } catch (error) {
      if (isAbsence(error, ['ENOENT'])) return { state: 'missing' };
      getLogger().warn({ err: error, file }, 'repo_env.key_source.unreadable');
      return { state: 'unreadable' };
    }
  },
  async isDirectory(dir) {
    try {
      const entry = await stat(dir);
      return entry.isDirectory();
    } catch (error) {
      noteFsFailure(error, { op: 'repo_env.key_source.stat', path: dir });
      return false;
    }
  },
  git: async (dir, args) => {
    const { stdout } = await execution.execFile(
      ['-c', 'safe.bareRepository=all', '-c', 'safe.directory=*', ...args],
      { cwd: dir, timeoutMs: 400, maxBuffer: 1024 * 1024, operation: 'repo_env.key_source' },
    );
    return stdout;
  },
  readKeys: readRepoEnvKeys,
});

const uniqueNames = (keys: string[]): string[] =>
  [...new Set(keys)].toSorted((a, b) => a.localeCompare(b));
const namesOf = (text: string): string[] => Object.keys(parseRepoEnv(text));
const npmKeys = (text: string): string[] =>
  [...text.matchAll(/\$\{([A-Za-z_]\w*)\}/g)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  );

export class RepoEnvKeyReader {
  private readonly io: RepoEnvKeyReaderIo;

  constructor(
    private readonly sourceRoot: string,
    io?: RepoEnvKeyReaderIo,
    execution: GitExecutionClient = processGitExecution,
  ) {
    this.io = io ?? defaultIo(execution);
  }

  async requiredKeys(repo: RepoEnvKeyRepository): Promise<RepoRequiredKeys> {
    const clone = this.cloneRoot(repo);
    if (clone === null) return { keys: [], error: 'repository clone path unavailable' };
    const env = readRepoEnvSettings(repo.settings);
    const bare = await this.cachedFiles(repo);
    const cloneExists = await this.io.isDirectory(clone);
    if (bare === null && !cloneExists)
      return { keys: [], error: 'repository key source unavailable' };
    // A cached branch can predate a newly added requirements file. Fall back
    // per file only when absent; a present or unreadable cached file stays
    // authoritative, so stale local values cannot hide a read failure.
    const read = (file: string, cached: TextRead | undefined): Promise<TextRead> =>
      cached === undefined || cached.state === 'missing'
        ? this.io.readText(path.join(clone, file))
        : Promise.resolve(cached);
    const [example, npmrc] = await Promise.all([
      read('.env.checks.example', bare?.example),
      read('.npmrc', bare?.npmrc),
    ]);
    if (example.state === 'unreadable' || npmrc.state === 'unreadable') {
      return { keys: [], error: 'repository key source unreadable' };
    }
    const keys = npmrc.state === 'present' ? npmKeys(npmrc.text) : [];
    if (example.state === 'present') keys.push(...namesOf(example.text));
    else {
      // Match setup-repo's fallback: the edit clone's validated envPath, not
      // .env.example. The dedicated tracked file takes precedence when present.
      if (env.envPath === null)
        return { keys: uniqueNames(keys), error: 'checks envPath is invalid' };
      // A repo kept as its bare clone alone (no edit clone on this box): the
      // edit clone's envPath file is only a copy of `_local/<repo>/.env`, so its
      // tracked files — the cached branch read above — are the whole requirement.
      if (!cloneExists) return { keys: uniqueNames(keys) };
      const fallback = await this.io.readText(path.join(clone, env.envPath));
      if (fallback.state === 'unreadable')
        return { keys: uniqueNames(keys), error: 'checks key source unreadable' };
      if (fallback.state === 'present') keys.push(...namesOf(fallback.text));
    }
    return { keys: uniqueNames(keys) };
  }

  async readEnv(repo: RepoEnvKeyRepository): Promise<RepoEnvKeyRead> {
    if (this.cloneRoot(repo) === null)
      return { state: 'unavailable', reason: 'repository clone path unavailable' };
    if (readRepoEnvSettings(repo.settings).envPath === null) {
      return { state: 'unavailable', reason: 'checks envPath is invalid' };
    }
    const file = repoEnvFile(this.sourceRoot, repo.clonePath ?? '', 'local');
    if (file === null)
      return { state: 'unavailable', reason: 'clone has no product _repos folder' };
    return this.io.readKeys(file);
  }

  private cloneRoot(repo: RepoEnvKeyRepository): string | null {
    const rel = repo.clonePath;
    if (
      rel === null ||
      rel === '' ||
      path.isAbsolute(rel) ||
      rel.includes('\\') ||
      rel.includes('\0')
    )
      return null;
    const root = path.resolve(this.sourceRoot);
    const clone = path.resolve(root, rel);
    return clone.startsWith(`${root}${path.sep}`) ? clone : null;
  }

  private async cachedFiles(repo: RepoEnvKeyRepository): Promise<{
    example: TextRead;
    npmrc: TextRead;
  } | null> {
    const bare = barePath(this.sourceRoot, repo.clonePath ?? '');
    const ref = `refs/remotes/origin/${repo.defaultBranch}`;
    try {
      const list = await this.io.git(bare, [
        'ls-tree',
        '--name-only',
        ref,
        '--',
        '.env.checks.example',
        '.npmrc',
      ]);
      const files = new Set(list.trim().split('\n'));
      const read = async (file: string): Promise<TextRead> => {
        if (!files.has(file)) return { state: 'missing' };
        return this.io
          .git(bare, ['show', `${ref}:${file}`])
          .then(
            (text): TextRead => ({ state: 'present', text }),
            gitFallback<TextRead>({ state: 'unreadable' }, { op: 'repo_env.key_source.show' }),
          );
      };
      const [example, npmrc] = await Promise.all([read('.env.checks.example'), read('.npmrc')]);
      return { example, npmrc };
    } catch (error) {
      return gitFallback(null, { op: 'repo_env.key_source.ls_tree' })(error);
    }
  }
}
