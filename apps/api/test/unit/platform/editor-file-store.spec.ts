// The `rogo-core-mcp` bridge's credential file (`file-store.ts`): one private file per api URL, the
// folder 0700 and the file 0600 even when the folder was looser, a round trip, a rewrite that
// replaces, nothing for an unknown URL, a file for another URL refused, and remove.

/* eslint-disable security/detect-non-literal-fs-filename -- a temp folder the spec creates */

import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  defaultCredentialsDir,
  FileTokenStore,
} from '../../../src/platform/features/mcp/editor/file-store.js';

const API = 'http://localhost:19301';
const OTHER = 'https://api.rogorails.com';
const mode = (file: string): number => statSync(file).mode & 0o777;
const byName = (a: string, b: string): number => a.localeCompare(b);

describe('FileTokenStore', () => {
  let root: string;
  let dir: string;
  let store: FileTokenStore;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'rogo-core-mcp-store-'));
    dir = path.join(root, 'rogo-core-mcp', 'credentials');
    store = new FileTokenStore(dir);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('keeps a credential per api URL in a 0600 file under a 0700 folder', async () => {
    await store.write(API, { refreshToken: 'rt-1', savedAt: '2026-10-21T00:00:00.000Z' });
    await store.write(OTHER, { refreshToken: 'rt-other', savedAt: '2026-10-21T00:00:01.000Z' });

    expect(await store.read(API)).toEqual({
      refreshToken: 'rt-1',
      savedAt: '2026-10-21T00:00:00.000Z',
    });
    expect((await store.read(OTHER))?.refreshToken).toBe('rt-other');
    expect(mode(dir)).toBe(0o700);
    expect(mode(store.pathOf(API))).toBe(0o600);
    expect(readdirSync(dir).toSorted(byName)).toEqual(
      [path.basename(store.pathOf(API)), path.basename(store.pathOf(OTHER))].toSorted(byName),
    );
  });

  it('tightens a folder that already exists, and a rewrite replaces without leftovers', async () => {
    await mkdir(dir, { recursive: true, mode: 0o755 });
    await store.write(API, { refreshToken: 'rt-1', savedAt: 'a' });
    await store.write(API, { refreshToken: 'rt-2', savedAt: 'b' });

    expect(mode(dir)).toBe(0o700);
    expect((await store.read(API))?.refreshToken).toBe('rt-2');
    expect(readdirSync(dir)).toEqual([path.basename(store.pathOf(API))]);
  });

  it('answers null for no file, and for a file that names another api URL', async () => {
    expect(await store.read(API)).toBeNull();
    await mkdir(dir, { recursive: true });
    writeFileSync(
      store.pathOf(API),
      JSON.stringify({ apiUrl: OTHER, refreshToken: 'rt', savedAt: 'a' }),
    );
    expect(await store.read(API)).toBeNull();
  });

  it('removes a credential once', async () => {
    await store.write(API, { refreshToken: 'rt-1', savedAt: 'a' });
    expect(await store.remove(API)).toBe(true);
    expect(await store.read(API)).toBeNull();
    expect(await store.remove(API)).toBe(false);
  });

  it('defaults to ~/.config/rogo-core-mcp/credentials, or XDG_CONFIG_HOME', () => {
    const saved = process.env['XDG_CONFIG_HOME'];
    try {
      process.env['XDG_CONFIG_HOME'] = '/x/config';
      expect(defaultCredentialsDir()).toBe('/x/config/rogo-core-mcp/credentials');
      delete process.env['XDG_CONFIG_HOME'];
      expect(defaultCredentialsDir()).toMatch(/\/\.config\/rogo-core-mcp\/credentials$/);
    } finally {
      if (saved === undefined) delete process.env['XDG_CONFIG_HOME'];
      else process.env['XDG_CONFIG_HOME'] = saved;
    }
  });
});
