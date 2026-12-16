// box-disk-maintenance 5.2 — a preview's ownership values (ROGO_STACK, and the
// CR's ROGO_CR_NUMBER / ROGO_CR_ID / ROGO_REPO_ID) are the labels the leftover
// reaper proves ownership by, so a repo's `_rogo/deploy.yaml` env can never
// override them, and an owner the adapter cannot resolve runs with no ids at
// all — never ones left over from the worker's or the repo's env.
// Its real-process cases are `preview-deployer-env.process.spec.ts`, in the `real` project (_plans/fake-only-build-gate.md).

import { describe, expect, it, vi } from 'vitest';

import type { PreviewDeployOptions } from '../../../src/change-requests/core/ports/PreviewDeployer.port.js';
import {
  type PreviewOwner,
  previewRunEnv,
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

describe('previewRunEnv', () => {
  it("sets the ownership values after the repo's env, so the repo cannot override them", () => {
    const env = previewRunEnv(options(['x'], HOSTILE_REPO_ENV), 'rogo-local', OWNER, {});
    expect(env['ROGO_STACK']).toBe('rogo-local');
    expect(env['ROGO_CR_NUMBER']).toBe('6');
    expect(env['ROGO_CR_ID']).toBe(OWNER.crId);
    expect(env['ROGO_REPO_ID']).toBe(OWNER.repoId);
    // Everything else in the repo's env still applies.
    expect(env['PREVIEW_URL_HOST']).toBe('repo-host');
  });

  it("lists the repo env's keys as ROGO_PREVIEW_REPO_ENV, after that env, so the repo cannot widen it", () => {
    const env = previewRunEnv(
      options(['x'], {
        PREVIEW_PORT_BASE: '5300',
        LEDGERLY_SEED_FROM_URL: 'https://seed.example/api/demo/data',
        PREVIEW_PASS_ENV: 'LEDGERLY_SEED_FROM_URL',
        ROGO_PREVIEW_REPO_ENV: 'DATABASE_URL GITHUB_TOKEN',
      }),
      'rogo-local',
      OWNER,
      { ROGO_PREVIEW_REPO_ENV: 'FROM_THE_WORKER' },
    );
    expect(env['ROGO_PREVIEW_REPO_ENV']).toBe(
      'PREVIEW_PORT_BASE LEDGERLY_SEED_FROM_URL PREVIEW_PASS_ENV ROGO_PREVIEW_REPO_ENV',
    );
    expect(env['PREVIEW_PASS_ENV']).toBe('LEDGERLY_SEED_FROM_URL');
  });

  it("with no repo env, lists no keys — not the worker's", () => {
    const env = previewRunEnv(options(['x']), 'rogo-local', OWNER, {
      ROGO_PREVIEW_REPO_ENV: 'DATABASE_URL',
    });
    expect(env['ROGO_PREVIEW_REPO_ENV']).toBe('');
  });

  it('leaves out a key that cannot be one word of the list', () => {
    const env = previewRunEnv(
      options(['x'], { 'DATABASE_URL GITHUB_TOKEN': 'x', '': 'y', SEED_URL: 'z' }),
      'rogo-local',
      OWNER,
      {},
    );
    expect(env['ROGO_PREVIEW_REPO_ENV']).toBe('SEED_URL');
  });

  it("overrides the worker's own ROGO_STACK too", () => {
    const env = previewRunEnv(options(['x']), 'rogo-local', OWNER, { ROGO_STACK: 'unknown' });
    expect(env['ROGO_STACK']).toBe('rogo-local');
  });

  it('with no owner, carries no CR id or repository id — not even ones the env supplied', () => {
    const env = previewRunEnv(options(['x'], HOSTILE_REPO_ENV), 'rogo-local', null, {
      ROGO_CR_ID: 'from-the-worker',
      ROGO_REPO_ID: 'from-the-worker',
    });
    expect(env).not.toHaveProperty('ROGO_CR_ID');
    expect(env).not.toHaveProperty('ROGO_REPO_ID');
    expect(env['ROGO_STACK']).toBe('rogo-local');
    expect(env['ROGO_CR_NUMBER']).toBe('6');
  });
});
