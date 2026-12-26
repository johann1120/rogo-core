import { promises as disk } from 'node:fs';

export async function privateDir(
  dir: string,
  create = true,
  fs: Pick<typeof disk, 'mkdir' | 'lstat' | 'realpath'> = disk,
) {
  if (create) await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(dir);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o077) !== 0 ||
    (await fs.realpath(dir)) !== dir
  )
    throw new Error('Expected a private, owned directory without symlinks');
}
