// biome-ignore-all lint/suspicious/noTemplateCurlyInString: literal npm configuration interpolation.
import { rm } from 'node:fs/promises';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RepoEnvKeyRepository } from '../../../src/change-requests/core/domain/repo-env-keys.js';
import {
  RepoEnvKeyReader,
  type RepoEnvKeyReaderIo,
} from '../../../src/change-requests/infrastructure/git/RepoEnvKeyReader.js';

const repo: RepoEnvKeyRepository = {
  id: 'r',
  name: 'repo',
  clonePath: 'customer/product/_repos/repo',
  defaultBranch: 'main',
  settings: {},
};
const clone = '/source/customer/product/_repos/repo';
const present = (text: string) => ({ state: 'present' as const, text });
const missing = { state: 'missing' as const };
function fixture() {
  const io: RepoEnvKeyReaderIo = {
    readText: vi.fn(() => Promise.resolve(missing)),
    isDirectory: vi.fn(() => Promise.resolve(true)),
    git: vi.fn(() => Promise.reject(new Error('not cloned'))),
    readKeys: vi.fn(() => Promise.resolve({ state: 'present' as const, keys: ['KEY'], empty: [] })),
  };
  return { io, reader: new RepoEnvKeyReader('/source', io) };
}

describe('RepoEnvKeyReader required names', () => {
  it('prefers the dedicated file, unions mandatory npm names, ignores optional names and stack template', async () => {
    const { io, reader } = fixture();
    vi.mocked(io.readText).mockImplementation((file) => {
      if (file.endsWith('.env.checks.example'))
        return Promise.resolve(present('Z=secret\nexport A=\nZ=last\n'));
      if (file.endsWith('.npmrc'))
        return Promise.resolve(present('token=${TOKEN}\nagain=${A}\noptional=${OPTIONAL?}\n'));
      return Promise.resolve(present('STACK_SECRET=should-not-be-read\n'));
    });
    expect(await reader.requiredKeys(repo)).toEqual({ keys: ['A', 'TOKEN', 'Z'] });
    expect(io.readText).not.toHaveBeenCalledWith(`${clone}/.env.example`);
    expect(io.readText).not.toHaveBeenCalledWith(`${clone}/.env`);
  });

  it('falls back to the clone custom envPath when no dedicated example exists', async () => {
    const { io, reader } = fixture();
    vi.mocked(io.readText).mockImplementation((file) =>
      Promise.resolve(file.endsWith('service/checks.env') ? present('APP_KEY=private\n') : missing),
    );
    expect(
      await reader.requiredKeys({
        ...repo,
        settings: { verification: { envPath: 'service/checks.env' } },
      }),
    ).toEqual({ keys: ['APP_KEY'] });
    expect(io.readText).toHaveBeenCalledWith(`${clone}/service/checks.env`);
  });

  it('returns none needed only after a reachable clone has no sources', async () => {
    const { reader } = fixture();
    expect(await reader.requiredKeys(repo)).toEqual({ keys: [] });
  });

  it('does not mistake an absent clone for none needed', async () => {
    const { io, reader } = fixture();
    vi.mocked(io.isDirectory).mockResolvedValue(false);
    expect(await reader.requiredKeys(repo)).toEqual({
      keys: [],
      error: 'repository key source unavailable',
    });
  });

  it.each([
    '.env.checks.example',
    '.npmrc',
    '.env',
  ])('reports unreadable %s without exposing its content', async (name) => {
    const { io, reader } = fixture();
    vi.mocked(io.readText).mockImplementation((file) =>
      Promise.resolve(file.endsWith(`/${name}`) ? { state: 'unreadable' } : missing),
    );
    const result = await reader.requiredKeys(repo);
    expect(result.error).toContain('unreadable');
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it('reads cached origin branch files without fetching or reading the edit clone', async () => {
    const { io, reader } = fixture();
    vi.mocked(io.git).mockImplementation((_dir, args) => {
      if (args[0] === 'ls-tree') return Promise.resolve('.env.checks.example\n.npmrc\n');
      return Promise.resolve(
        args[1]?.endsWith('.npmrc') ? 'token=${TOKEN}' : 'AUTH=private-value\n',
      );
    });
    vi.mocked(io.isDirectory).mockResolvedValue(false);
    expect(await reader.requiredKeys(repo)).toEqual({ keys: ['AUTH', 'TOKEN'] });
    expect(io.readText).not.toHaveBeenCalled();
    expect(io.git).toHaveBeenCalledWith(`${clone}.git`, [
      'show',
      'refs/remotes/origin/main:.env.checks.example',
    ]);
    expect(vi.mocked(io.git).mock.calls.every(([, args]) => !args.includes('fetch'))).toBe(true);
  });

  it('falls back per absent cached file before reading legacy envPath', async () => {
    const { io, reader } = fixture();
    vi.mocked(io.git).mockResolvedValue('');
    vi.mocked(io.readText).mockImplementation((file) => {
      if (file.endsWith('.env.checks.example')) return Promise.resolve(present('CHECKS_ONLY=\n'));
      if (file.endsWith('.npmrc')) return Promise.resolve(present('token=${NPM_TOKEN}\n'));
      return Promise.resolve(present('STACK_SECRET=do-not-read\n'));
    });
    expect(await reader.requiredKeys(repo)).toEqual({ keys: ['CHECKS_ONLY', 'NPM_TOKEN'] });
    expect(io.readText).not.toHaveBeenCalledWith(`${clone}/.env`);
  });

  it('a bare clone alone (no edit clone): its tracked npm names are the whole requirement', async () => {
    const { io, reader } = fixture();
    vi.mocked(io.git).mockImplementation((_dir, args) =>
      Promise.resolve(args[0] === 'ls-tree' ? '.npmrc\n' : 'token=${NPM_TOKEN}\n'),
    );
    vi.mocked(io.isDirectory).mockResolvedValue(false);
    expect(await reader.requiredKeys(repo)).toEqual({ keys: ['NPM_TOKEN'] });
    expect(io.readText).not.toHaveBeenCalledWith(`${clone}/.env`);
  });

  it('a bare clone alone with no tracked sources needs nothing', async () => {
    const { io, reader } = fixture();
    vi.mocked(io.git).mockResolvedValue('');
    vi.mocked(io.isDirectory).mockResolvedValue(false);
    expect(await reader.requiredKeys(repo)).toEqual({ keys: [] });
  });

  it('keeps existing cached files authoritative when other cached files are absent', async () => {
    const { io, reader } = fixture();
    vi.mocked(io.git).mockImplementation((_dir, args) =>
      Promise.resolve(args[0] === 'ls-tree' ? '.env.checks.example\n' : 'CACHED=\n'),
    );
    vi.mocked(io.readText).mockImplementation((file) =>
      Promise.resolve(
        file.endsWith('.npmrc') ? present('token=${NPM_TOKEN}\n') : present('LOCAL=\n'),
      ),
    );
    expect(await reader.requiredKeys(repo)).toEqual({ keys: ['CACHED', 'NPM_TOKEN'] });
    expect(io.readText).not.toHaveBeenCalledWith(`${clone}/.env.checks.example`);
  });

  it('does not silently drop a cached file that cannot be read', async () => {
    const { io, reader } = fixture();
    vi.mocked(io.git).mockImplementation((_dir, args) => {
      if (args[0] === 'ls-tree') return Promise.resolve('.env.checks.example\n');
      return Promise.reject(new Error('secret error output'));
    });
    expect(await reader.requiredKeys(repo)).toEqual({
      keys: [],
      error: 'repository key source unreadable',
    });
  });

  it('uses edit clone sources when the cached branch is unavailable', async () => {
    const { io, reader } = fixture();
    vi.mocked(io.readText).mockImplementation((file) =>
      Promise.resolve(file.endsWith('.env.checks.example') ? present('FALLBACK=private') : missing),
    );
    expect(await reader.requiredKeys(repo)).toEqual({ keys: ['FALLBACK'] });
  });

  it('refuses an invalid fallback path without reading outside the clone', async () => {
    const { io, reader } = fixture();
    expect(
      await reader.requiredKeys({ ...repo, settings: { verification: { envPath: '../secret' } } }),
    ).toEqual({ keys: [], error: 'checks envPath is invalid' });
    expect(vi.mocked(io.readText).mock.calls.some(([file]) => file.includes('secret'))).toBe(false);
  });

  it.each([
    null,
    '',
    '../escape',
    '/absolute',
    'customer/../../escape',
  ])('reports unavailable clone path %s', async (clonePath) => {
    const { io, reader } = fixture();
    const invalid = { ...repo, clonePath };
    expect((await reader.requiredKeys(invalid)).error).toContain('unavailable');
    expect(await reader.readEnv(invalid)).toMatchObject({ state: 'unavailable' });
    expect(io.readText).not.toHaveBeenCalled();
    expect(io.git).not.toHaveBeenCalled();
  });
});

describe('RepoEnvKeyReader checks file', () => {
  it('reads the product local environment, even with a custom placement path', async () => {
    const { io, reader } = fixture();
    expect(
      await reader.readEnv({ ...repo, settings: { verification: { envPath: 'service/.env' } } }),
    ).toEqual({ state: 'present', keys: ['KEY'], empty: [] });
    expect(io.readKeys).toHaveBeenCalledWith('/source/customer/product/_local/repo/.env');
  });

  it.each(['missing', 'unreadable'] as const)('keeps %s distinct', async (state) => {
    const { io, reader } = fixture();
    vi.mocked(io.readKeys).mockResolvedValue({ state });
    expect(await reader.readEnv(repo)).toEqual({ state });
  });

  it('reports a clone outside _repos without reading an invented env file', async () => {
    const { io, reader } = fixture();
    expect(await reader.readEnv({ ...repo, clonePath: 'repos/repo' })).toMatchObject({
      state: 'unavailable',
    });
    expect(io.readKeys).not.toHaveBeenCalled();
  });

  it('reports invalid placement even when the product local file might exist', async () => {
    const { reader } = fixture();
    expect(
      await reader.readEnv({ ...repo, settings: { verification: { envPath: '/secret' } } }),
    ).toMatchObject({ state: 'unavailable' });
  });
});

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
