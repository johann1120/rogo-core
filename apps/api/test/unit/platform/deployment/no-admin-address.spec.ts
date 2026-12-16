// Security boundary (_plans/deploy-instances.md): a Rogo instance never connects to rogo-admin, and
// no URL of the admin is configured anywhere an instance can read it. The api's configuration
// holds no admin address, and the deployment code that reads the admin's snapshot has no way out
// to the network — it reads a file.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it, vi } from 'vitest';

import { bootEnv } from '../../../../src/env.js';

const API = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const REPO_ROOT = path.resolve(API, '../..');

// eslint-disable-next-line security/detect-non-literal-fs-filename -- files this spec names
const read = (file: string) => readFileSync(file, 'utf8');

// What an admin address would be called, in any spelling the api or a stack file could use.
// ROGO_ADMIN_DIR is not one: it is the host folder the snapshot is bound from (compose only).
const ADMIN_KEY = /(^|[^A-Z])(ROGO_)?ADMIN_(URL|HOST|ADDR|ADDRESS|ENDPOINT|BASE_URL|PORT|API)\b/;

function filesUnder(dir: string): string[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- source folders this spec names
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

describe('the api holds no address of rogo-admin', () => {
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it('env.ts declares no admin key', () => {
    const keys = [...read(path.join(API, 'src/env.ts')).matchAll(/^ {4}([A-Z][A-Z0-9_]+):/gm)].map(
      (match) => match[1] ?? '',
    );
    expect(keys.length).toBeGreaterThan(50);
    expect(keys.filter((key) => ADMIN_KEY.test(key))).toEqual([]);
  });

  it('the parsed configuration carries no admin key and no admin value, even when one is set', () => {
    vi.stubEnv('ROGO_ADMIN_URL', 'https://admin.example.test:14700');
    const env = bootEnv(process.env);
    expect(Object.keys(env).filter((key) => ADMIN_KEY.test(key))).toEqual([]);
    expect(JSON.stringify(env)).not.toContain('admin.example.test');
  });

  it('no environment example an instance is configured from names one', () => {
    for (const example of ['.env.example', '.env.prod.example']) {
      const lines = read(path.join(REPO_ROOT, example))
        .split('\n')
        .filter((line) => /^#?\s*[A-Z][A-Z0-9_]*=/.test(line) && ADMIN_KEY.test(line));
      expect({ example, lines }).toEqual({ example, lines: [] });
    }
  });

  it('the deployment code reads a file and has no network client', () => {
    const files = [
      'src/platform/core/deployment',
      'src/platform/infrastructure/data/disk/deployment',
      'src/platform/features/deployment',
    ].flatMap((dir) => filesUnder(path.join(API, dir)));
    expect(files.length).toBeGreaterThanOrEqual(4);
    const network =
      /\bfetch\(|from 'node:(http|https|net|tls|dgram)'|from '(undici|axios|got|node-fetch|ws)'/;
    for (const file of files) {
      expect({ file, network: network.test(read(file)) }).toEqual({ file, network: false });
    }
  });
});
