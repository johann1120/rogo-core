// The editor bridge's token store on the box: a private file per api URL under
// `$XDG_CONFIG_HOME/rogo-mcp/credentials/` (default `~/.config/rogo-mcp/credentials/`), the folder
// 0700, each file 0600 — as Claude Code (`~/.claude/.credentials.json`) and Codex
// (`~/.codex/auth.json`) keep theirs. Not the macOS Keychain: over SSH (VS Code Remote-SSH, where
// the harnesses start `rogo-mcp serve`) the login Keychain is locked and `security` answers "User
// interaction is not allowed". `cli.ts` passes it; specs pass the in-memory store or a temp folder.
//
// A file is named by the api URL's hash and holds `{ apiUrl, refreshToken, savedAt }`. A write
// goes to a 0600 temp file and is renamed over the old one, so a reader never sees half a token.

import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import process from 'node:process';

import type { StoredCredential, TokenStore } from './token-store.js';

export function defaultCredentialsDir(): string {
  // An empty XDG_CONFIG_HOME counts as unset, as the XDG spec says.
  const xdg = process.env['XDG_CONFIG_HOME'] ?? '';
  const config = xdg === '' ? path.join(homedir(), '.config') : xdg;
  return path.join(config, 'rogo-core-mcp', 'credentials');
}

function isMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ENOENT';
}

export class FileTokenStore implements TokenStore {
  constructor(private readonly dir: string = defaultCredentialsDir()) {}

  // The credential file for `key`: its hash, so a URL makes a plain file name.
  pathOf(key: string): string {
    const hash = createHash('sha256').update(key).digest('hex').slice(0, 24);
    return path.join(this.dir, `${hash}.json`);
  }

  get lockDir(): string {
    return this.dir;
  }

  async read(key: string): Promise<StoredCredential | null> {
    let raw: string;
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a hash under the bridge's own folder.
      raw = await readFile(this.pathOf(key), 'utf8');
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    const parsed = JSON.parse(raw) as Partial<StoredCredential> & { apiUrl?: unknown };
    if (
      parsed.apiUrl !== key ||
      typeof parsed.refreshToken !== 'string' ||
      typeof parsed.savedAt !== 'string'
    )
      return null;
    return { refreshToken: parsed.refreshToken, savedAt: parsed.savedAt };
  }

  async write(key: string, credential: StoredCredential): Promise<void> {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the bridge's own folder.
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    // `mkdir`'s mode does not touch a folder that already exists.
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the bridge's own folder.
    await chmod(this.dir, 0o700);
    const target = this.pathOf(key);
    const temp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
    const body = JSON.stringify({ apiUrl: key, ...credential });
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a hash under the bridge's own folder.
      await writeFile(temp, body, { mode: 0o600, flag: 'wx' });
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a hash under the bridge's own folder.
      await rename(temp, target);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  async remove(key: string): Promise<boolean> {
    try {
      await rm(this.pathOf(key));
      return true;
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  }
}
