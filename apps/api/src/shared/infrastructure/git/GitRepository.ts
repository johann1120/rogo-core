/* eslint-disable security/detect-non-literal-fs-filename -- managed Git metadata. */
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { isAbsence } from '../../core/domain/absent-on.js';

async function optionalText(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (isAbsence(error, ['ENOENT', 'ENOTDIR'])) return null;
    throw error;
  }
}
async function optionalStat(file: string) {
  try {
    return await stat(file);
  } catch (error) {
    if (isAbsence(error, ['ENOENT', 'ENOTDIR'])) return null;
    throw error;
  }
}
async function commonDirectory(
  marker: string,
  directory: string,
  isFile: boolean,
): Promise<string> {
  let gitDir = marker;
  if (isFile) {
    const raw = await readFile(marker, 'utf8');
    const text = raw.trim();
    if (!text.startsWith('gitdir: ')) throw new Error('Invalid Git worktree metadata');
    gitDir = path.resolve(directory, text.slice('gitdir: '.length));
  }
  const common = await optionalText(path.join(gitDir, 'commondir'));
  return realpath(common === null ? gitDir : path.resolve(gitDir, common.trim()));
}

// Global location arguments precede the command. Respect explicit bare repos
// and -C in standalone scripts rather than charging their own working clone.
export function gitRepositoryLocation(
  cwd: string,
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
): string {
  let directory = cwd;
  let gitDir = env?.['GIT_DIR'];
  for (let index = 0; index < args.length; index++) {
    const arg = args.at(index);
    if (arg === '-C') {
      directory = path.resolve(directory, args[++index] ?? '.');
      continue;
    }
    if (arg === '--git-dir') {
      gitDir = args[++index];
      continue;
    }
    if (arg?.startsWith('--git-dir=') === true) {
      gitDir = arg.slice('--git-dir='.length);
      continue;
    }
    if (arg === '-c' || arg === '--work-tree' || arg === '--namespace') {
      index++;
      continue;
    }
    if (arg?.startsWith('-') !== true) break;
  }
  return gitDir === undefined ? directory : path.resolve(directory, gitDir);
}

// One lookup per operation, no cross-operation cache. Moved worktrees and
// rewritten gitdir/commondir metadata apply on the next operation.
export async function gitRepositoryOf(cwd: string): Promise<string> {
  let directory = await realpath(cwd);
  for (;;) {
    const marker = path.join(directory, '.git');
    const markerStat = await optionalStat(marker);
    if (markerStat !== null) return commonDirectory(marker, directory, markerStat.isFile());
    const head = await optionalStat(path.join(directory, 'HEAD'));
    const objects = await optionalStat(path.join(directory, 'objects'));
    if (head?.isFile() === true && objects?.isDirectory() === true) return directory;
    const parent = path.dirname(directory);
    if (parent === directory) return realpath(cwd);
    directory = parent;
  }
}
