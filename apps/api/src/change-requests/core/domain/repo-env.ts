// A governed repo's own env file, as a CR's checks use it
// (_plans/governed-repo-secrets.md): where it comes from, where it lands in a
// worktree, and which of its values are secrets. Pure — the file I/O is the git
// adapter's (`infrastructure/git/repo-env.ts`).
//
// The file is `<product>/_local/<repo>/.env` (`repoEnvFile`). Rogo copies it
// into the worktree at `envPath` — where the repo's own loader reads it — and
// puts its keys in the checks' environment, which is how `npm ci` gets
// `NPM_TOKEN`: npm reads `${NPM_TOKEN}` from the environment, never from a file.

// What a check run needs to know about one repository's env file.
export interface RepoEnvSource {
  // Absolute path of `<product>/_local/<repo>/.env`.
  file: string;
  // Worktree-relative placement. `null` when the configured one was refused
  // (`envPathRefused` says why): the file is then not placed, and its keys
  // still reach the checks' environment.
  envPath: string | null;
  envPathRefused?: string;
  // Keys masked in the checks' output besides the ones `isSecretKey` names.
  maskKeys: string[];
}

export const DEFAULT_ENV_PATH = '.env';

// `envPath` is a repo-row string used as a write target, so it must name a
// file inside the worktree: a normalized relative path, no `..`, not absolute.
// A symlinked parent is the one escape a string cannot show — the placer
// checks that on disk. Returns the refusal, or null when the path is fine.
export function envPathRefusal(envPath: string): string | null {
  if (envPath === '') return 'is empty';
  if (envPath.includes('\\') || envPath.includes('\0')) return 'has a backslash or NUL';
  if (envPath.startsWith('/')) return 'is absolute';
  if (envPath.endsWith('/')) return 'names a directory';
  const segments = envPath.split('/');
  if (segments.includes('..')) return 'has a .. segment';
  if (segments.some((s) => s === '' || s === '.')) return 'is not normalized';
  return null;
}

// `repository.settings.verification.envPath` / `.maskKeys` — untyped JSON,
// read defensively, beside `readVerifyOptions`'s keys.
export function readRepoEnvSettings(
  settings: Record<string, unknown>,
): Pick<RepoEnvSource, 'envPath' | 'envPathRefused' | 'maskKeys'> {
  const raw = settings['verification'];
  const obj = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const maskKeys = Array.isArray(obj['maskKeys'])
    ? obj['maskKeys'].filter((k): k is string => typeof k === 'string' && k !== '')
    : [];
  const configured = obj['envPath'];
  if (configured === undefined) return { envPath: DEFAULT_ENV_PATH, maskKeys };
  if (typeof configured !== 'string') {
    return { envPath: null, envPathRefused: 'is not a string', maskKeys };
  }
  const refusal = envPathRefusal(configured);
  return refusal === null
    ? { envPath: configured, maskKeys }
    : { envPath: null, envPathRefused: `"${configured}" ${refusal}`, maskKeys };
}

// Masking fits an app `.env`: only what is a secret by its key, or a URL that
// carries a password. Masking every value would turn `true`, `5432` and
// `localhost` into `***` all over the failure tails that become gate comments.
const SECRET_KEY = /TOKEN|SECRET|KEY|PASSWORD|PASS|AUTH|CREDENTIAL|PRIVATE/i;
// Shorter values are masked nowhere: masking "1" would shred the log.
const MIN_MASKED_LENGTH = 4;

export function isSecretKey(key: string, maskKeys: readonly string[] = []): boolean {
  return SECRET_KEY.test(key) || maskKeys.includes(key);
}

// The strings to mask for one `.env`: each secret value, and for a URL with
// userinfo (`postgres://user:pass@host/db`) both the whole URL and its password,
// which errors print on their own.
export function secretsOf(
  env: Readonly<Record<string, string>>,
  maskKeys: readonly string[] = [],
): string[] {
  const out = new Set<string>();
  for (const [key, value] of Object.entries(env)) {
    if (isSecretKey(key, maskKeys)) out.add(value);
    const credential = urlCredential(value);
    if (credential !== null) {
      out.add(value);
      out.add(credential);
    }
  }
  return [...out].filter((s) => s.length >= MIN_MASKED_LENGTH);
}

function urlCredential(value: string): string | null {
  if (!/^[a-z][a-z0-9+.-]*:\/\/[^/@\s]*@/i.test(value)) return null;
  try {
    const url = new URL(value);
    const secret = url.password || url.username;
    return secret === '' ? null : decodeURIComponent(secret);
  } catch {
    // silent-catch-ok: URL parse probe — not a URL holds no credential (the value is never logged)
    return null;
  }
}

export function masked(text: string, secrets: readonly string[]): string {
  let out = text;
  // Longest first, so a URL is masked whole before its password is.
  for (const secret of secrets.toSorted((a, b) => b.length - a.length)) {
    out = out.replaceAll(secret, '***');
  }
  return out;
}
