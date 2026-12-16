// box-disk-maintenance 5.2 — a preview's ownership values (ROGO_STACK, and the
// CR's ROGO_CR_NUMBER / ROGO_CR_ID / ROGO_REPO_ID) are the labels the leftover
// reaper proves ownership by, so a repo's `_rogo/deploy.yaml` env can never
// override them, and an owner the adapter cannot resolve runs with no ids at
// all — never ones left over from the worker's or the repo's env.

import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PreviewDeployOptions } from '../../../src/change-requests/core/ports/PreviewDeployer.port.js';
import {
  ChildProcessPreviewDeployer,
  type PreviewOwner,
} from '../../../src/change-requests/infrastructure/git/ChildProcessPreviewDeployer.js';

const warn = vi.fn();
vi.mock('../../../src/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/logger.js')>();
  return { ...actual, getLogger: () => ({ ...actual.getLogger(), warn }) };
});

const OWNER: PreviewOwner = {
  crId: '11111111-1111-4111-8111-111111111111',
  repoId: '22222222-2222-4222-8222-222222222222',
};

// A repo env that tries to take over every ownership value.
const HOSTILE_REPO_ENV = {
  ROGO_STACK: 'rogo-develop',
  ROGO_CR_NUMBER: '99',
  ROGO_CR_ID: 'not-this-cr',
  ROGO_REPO_ID: 'not-this-repo',
  PREVIEW_URL_HOST: 'repo-host',
};

function options(command: string[], env?: Record<string, string>): PreviewDeployOptions {
  return {
    slot: { port: 5266, containerName: 'rogo-preview-rogo-mvp-6' },
    command,
    ...(env === undefined ? {} : { env }),
    crFacts: {
      crNumber: 6,
      crSlug: 'sample-change',
      branch: 'feature/cr-6-sample-change',
      repoName: 'rogo-mvp',
    },
  };
}

const PRINT_ENV = [
  process.execPath,
  '-e',
  `const k=['ROGO_STACK','ROGO_CR_NUMBER','ROGO_CR_ID','ROGO_REPO_ID','ROGO_PREVIEW_CONTAINER','PREVIEW_URL_HOST'];
   console.log(JSON.stringify(Object.fromEntries(k.map((n)=>[n, process.env[n] ?? null]))));`,
];

// Runs a command that prints the env it got, through the real adapter.
async function seen(
  resolveOwner: (worktreePath: string) => Promise<PreviewOwner | null>,
  via: 'deploy' | 'stop',
): Promise<{ env: Record<string, string | null>; asked: string[] }> {
  const worktree = await mkdtemp(path.join(tmpdir(), 'preview-env-'));
  const asked: string[] = [];
  const deployer = new ChildProcessPreviewDeployer({
    stack: 'rogo-local',
    resolveOwner: async (wt) => {
      asked.push(wt);
      return resolveOwner(wt);
    },
  });
  const opts = options(PRINT_ENV, HOSTILE_REPO_ENV);
  const result =
    via === 'deploy' ? await deployer.deploy(worktree, opts) : await deployer.stop(worktree, opts);
  expect(result.exitCode).toBe(0);
  const line = result.outputTail.trim().split('\n').at(-1) ?? '';
  expect(asked).toEqual([worktree]);
  return { env: JSON.parse(line) as Record<string, string | null>, asked };
}

describe('ChildProcessPreviewDeployer — the env the command sees', () => {
  beforeEach(() => warn.mockClear());

  it.each(['deploy', 'stop'] as const)('%s: the resolved owner and this stack win', async (via) => {
    const { env } = await seen(() => Promise.resolve(OWNER), via);
    expect(env).toEqual({
      ROGO_STACK: 'rogo-local',
      ROGO_CR_NUMBER: '6',
      ROGO_CR_ID: OWNER.crId,
      ROGO_REPO_ID: OWNER.repoId,
      ROGO_PREVIEW_CONTAINER: 'rogo-preview-rogo-mvp-6',
      PREVIEW_URL_HOST: 'repo-host',
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('an unresolved owner still runs, without id labels, and says so', async () => {
    const { env } = await seen(() => Promise.resolve(null), 'deploy');
    expect(env['ROGO_CR_ID']).toBeNull();
    expect(env['ROGO_REPO_ID']).toBeNull();
    expect(env['ROGO_STACK']).toBe('rogo-local');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[1])).toMatch(/^preview\.owner\.unresolved/);
  });

  it('a failed lookup still runs, without id labels, and says so once', async () => {
    const { env } = await seen(() => Promise.reject(new Error('database down')), 'stop');
    expect(env['ROGO_CR_ID']).toBeNull();
    expect(env['ROGO_REPO_ID']).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[1])).toMatch(/^preview\.owner\.lookup_failed/);
  });
});
