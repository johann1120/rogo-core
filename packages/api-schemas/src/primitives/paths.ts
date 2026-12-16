// Repository-path helpers shared by the api, the web and the editor bridge
// (_plans/one-citation-reader-and-shared-helpers.md, Phase 2). A repo path is relative to the
// repository root, `/`-separated, with no `.`/`..` segment and no leading or trailing `/`; the root
// itself is `''`. Pure string work: nothing here touches a filesystem (the absolute inside-root test
// is `apps/api/src/shared/core/domain/fs-paths.ts`). Zod-free (eslint.config.js).

// `C:`, `C:/…`: a Windows drive, after `\` became `/`. `C:foo`-style names are not read as one, so
// a file named `x:12` stays a name.
const DRIVE = /^[A-Za-z]:(?:\/|$)/;

/**
 * `path` as a repo path, or null when it is not one.
 *
 * - Every `\` becomes `/`, then the whole is trimmed.
 * - Absolute — a leading `/` (UNC `\\host` too) or a drive (`C:`, `C:\x`) — gives null.
 * - Empty and `.` segments go: every leading `./`, every trailing `/`, every `//` collapsed, and a
 *   `/./` inside. So `.`, `./` and `''` are `''`, the root.
 * - A `..` segment anywhere gives null (`a/../b` too). A name that only starts with dots, such as
 *   `..x` or `...`, is a normal name.
 */
export function normalizeRepoPath(path: string): string | null {
  const slashed = path.replaceAll('\\', '/').trim();
  if (slashed.startsWith('/') || DRIVE.test(slashed)) return null;
  const segments = slashed.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.includes('..')) return null;
  return segments.join('/');
}

/**
 * Whether `path` is `prefix` or lies beneath it, segment by segment: `src/a/b.ts` and `src/a` are
 * under `src/a`, `src/ab` is not. Both go through `normalizeRepoPath` first, so `src/a/`,
 * `./src/a` and `src\a` are the same prefix, and `''` and `.` are the root, which everything is
 * under. A side that is not a repo path (absolute, or using `..`) gives false.
 */
export function isUnder(path: string, prefix: string): boolean {
  const normalPath = normalizeRepoPath(path);
  const normalPrefix = normalizeRepoPath(prefix);
  if (normalPath === null || normalPrefix === null) return false;
  if (normalPrefix === '') return true;
  return normalPath === normalPrefix || normalPath.startsWith(`${normalPrefix}/`);
}

/**
 * The directory `path` sits in: everything before its last `/`, once every `\` is a `/` and
 * trailing `/`s are dropped. `''` for a top-level name (`README.md`) and for `''`. `src/a/b.ts`
 * gives `src/a`, `src/a/` gives `src`. The path is not otherwise checked: give it a
 * `normalizeRepoPath` result to get a repo path back.
 */
export function dirOf(path: string): string {
  const slashed = path.replaceAll('\\', '/');
  let end = slashed.length;
  while (end > 0 && slashed[end - 1] === '/') end -= 1;
  const slash = slashed.lastIndexOf('/', end - 1);
  return slash <= 0 ? '' : slashed.slice(0, slash);
}
