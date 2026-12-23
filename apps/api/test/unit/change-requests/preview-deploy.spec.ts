// `_rogo/deploy.yaml` is config-as-code (same convention as `_rogo/policy.yaml`
// — see area-map.spec.ts), so this reads/writes a real temp worktree rather
// than mocking RepositoryService.

// Widen the typed ActivityOutput union to a Record for key-level asserts.
const rec = (o: unknown): Record<string, unknown> => (o ?? {}) as Record<string, unknown>;

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */

import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { previewDeployHandler } from '../../../src/change-requests/infrastructure/agents/system/preview-deploy.js';
import { FakePreviewDeployer } from '../../../src/shared/core/ports/__fakes__/FakePreviewDeployer.js';

async function worktree(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), 'preview-deploy-'));
}

async function deployYaml(root: string, yaml: string): Promise<void> {
  const dir = path.join(root, '_rogo');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'deploy.yaml'), yaml, 'utf8');
}

function ctx(worktreePath: string): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'preview_deploy',
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 42,
    changeRequestTitle: 'Title',
    changeRequestSlug: 'title',
    changeRequestBranch: 'feature/cr-42-title',
    repositoryId: 'repo-1',
    repositoryName: 'rogo-mvp-test',
    worktreePath,
    crDocsDir: `${worktreePath}/_rogo/change-requests/CR-42-title`,
    activityRole: 'verifier',
    activityOutputShape: 'system_result',
    structuredContract: null,
    stepKey: 'step-9/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: agentConfigFromProfile('no-model', {
      id: 'system',
      name: 'system',
      type: 'system',
    }),
  };
}

describe('preview_deploy handler', () => {
  it('no _rogo/deploy.yaml → skip-succeeds', async () => {
    const root = await worktree();
    const deployer = new FakePreviewDeployer();

    const result = await previewDeployHandler(ctx(root), deployer);

    expect(result.status).toBe('success');
    expect(rec(result.outputData)['skipped']).toBe('no _rogo/deploy.yaml');
    expect(rec(result.outputData)['previewUrl']).toBeNull();
    expect(deployer.calls).toHaveLength(0);
  });

  it('an empty deploy.yaml → skip-succeeds, same as absent', async () => {
    const root = await worktree();
    await deployYaml(root, '');
    const deployer = new FakePreviewDeployer();

    const result = await previewDeployHandler(ctx(root), deployer);

    expect(result.status).toBe('success');
    expect(rec(result.outputData)['skipped']).toBe('no _rogo/deploy.yaml');
  });

  it('a deploy.yaml with only afterMerge → skip-succeeds: it names no preview', async () => {
    const root = await worktree();
    await deployYaml(root, 'afterMerge:\n  - scripts/after-merge.sh\n');
    const deployer = new FakePreviewDeployer();

    const result = await previewDeployHandler(ctx(root), deployer);

    expect(result.status).toBe('success');
    expect(rec(result.outputData)['skipped']).toBe('_rogo/deploy.yaml names no command');
    expect(deployer.calls).toHaveLength(0);
    expect(deployer.afterMerges).toHaveLength(0);
  });

  it('a deploy.yaml with neither command nor afterMerge → failed', async () => {
    const root = await worktree();
    await deployYaml(root, 'env:\n  A: b\n');

    const result = await previewDeployHandler(ctx(root), new FakePreviewDeployer());

    expect(result.status).toBe('failed');
    expect(result.errorMessage).toContain('command or afterMerge must be set');
  });

  it('a stop without a command → failed', async () => {
    const root = await worktree();
    await deployYaml(root, 'afterMerge:\n  - a.sh\nstop:\n  - down.sh\n');

    const result = await previewDeployHandler(ctx(root), new FakePreviewDeployer());

    expect(result.status).toBe('failed');
    expect(result.errorMessage).toContain('stop needs command');
  });

  it('malformed afterMerge (not a string array) → failed', async () => {
    const root = await worktree();
    await deployYaml(root, 'command:\n  - up.sh\nafterMerge: deploy.sh\n');

    const result = await previewDeployHandler(ctx(root), new FakePreviewDeployer());

    expect(result.status).toBe('failed');
    expect(result.errorMessage).toContain('afterMerge must be a non-empty array of strings');
  });

  it('configured → records the URL the command printed, sized by CR number', async () => {
    const root = await worktree();
    await deployYaml(root, 'command:\n  - /bin/deploy.sh\n');
    const deployer = new FakePreviewDeployer((_wt, opts) => ({
      previewUrl: `http://mac01:${String(opts.slot.port)}`,
      exitCode: 0,
      outputTail: 'ok',
    }));

    const result = await previewDeployHandler(ctx(root), deployer);

    expect(result.status).toBe('success');
    // CR 42 on base 5180 → 5180 + (42 % PREVIEW_BLOCK_SIZE) = 5182: the slot
    // never leaves the repo's registered 20-port block.
    expect(rec(result.outputData)['previewUrl']).toBe(`http://mac01:${String(5182)}`);
    expect(deployer.calls).toHaveLength(1);
    expect(deployer.calls[0]?.opts.slot).toEqual({
      port: 5182,
      containerName: 'rogo-preview-rogo-mvp-test-42',
    });
    expect(deployer.calls[0]?.opts.crFacts).toEqual({
      crNumber: 42,
      crSlug: 'title',
      branch: 'feature/cr-42-title',
      repoName: 'rogo-mvp-test',
    });
  });

  it('reads timeoutMs and env from the yaml and hands them to the deployer', async () => {
    const root = await worktree();
    await deployYaml(
      root,
      'command:\n  - /bin/deploy.sh\ntimeoutMs: 60000\nenv:\n  PREVIEW_SSH_HOST: mac01\n  PREVIEW_PORT_BASE: "5180"\n',
    );
    const deployer = new FakePreviewDeployer((_wt, opts) => ({
      previewUrl: `http://mac01:${String(opts.slot.port)}`,
    }));

    await previewDeployHandler(ctx(root), deployer);

    expect(deployer.calls[0]?.opts.timeoutMs).toBe(60_000);
    expect(deployer.calls[0]?.opts.env).toEqual({
      PREVIEW_SSH_HOST: 'mac01',
      PREVIEW_PORT_BASE: '5180',
    });
    expect(deployer.calls[0]?.opts.slot.port).toBe(5180 + (42 % 20));
  });

  it('no PREVIEW_URL= line → failed with a reason', async () => {
    const root = await worktree();
    await deployYaml(root, 'command:\n  - /bin/deploy.sh\n');
    const deployer = new FakePreviewDeployer(() => ({
      previewUrl: null,
      exitCode: 0,
      outputTail: 'built ok, no url printed',
    }));

    const result = await previewDeployHandler(ctx(root), deployer);

    expect(result.status).toBe('failed');
    expect(result.errorMessage).toContain('PREVIEW_URL=');
  });

  it('malformed command (not a string array) → failed', async () => {
    const root = await worktree();
    await deployYaml(root, 'command: not-an-array\n');
    const deployer = new FakePreviewDeployer();

    const result = await previewDeployHandler(ctx(root), deployer);

    expect(result.status).toBe('failed');
    expect(result.errorMessage).toContain('command');
    expect(deployer.calls).toHaveLength(0);
  });

  it('malformed stop (not a string array) → failed', async () => {
    const root = await worktree();
    await deployYaml(root, 'command:\n  - /bin/deploy.sh\nstop: down\n');
    const deployer = new FakePreviewDeployer();

    const result = await previewDeployHandler(ctx(root), deployer);

    expect(result.status).toBe('failed');
    expect(result.errorMessage).toContain('stop');
    expect(deployer.calls).toHaveLength(0);
  });

  it('a stop is never run at deploy time', async () => {
    const root = await worktree();
    await deployYaml(root, 'command:\n  - /bin/deploy.sh\nstop:\n  - /bin/down.sh\n');
    const deployer = new FakePreviewDeployer();

    const result = await previewDeployHandler(ctx(root), deployer);

    expect(result.status).toBe('success');
    expect(deployer.calls[0]?.opts.command).toEqual(['/bin/deploy.sh']);
    expect(deployer.stops).toHaveLength(0);
  });

  it('invalid YAML → failed', async () => {
    const root = await worktree();
    await deployYaml(root, 'command: [\n');
    const deployer = new FakePreviewDeployer();

    const result = await previewDeployHandler(ctx(root), deployer);

    expect(result.status).toBe('failed');
    expect(result.errorMessage).toContain('invalid YAML');
    expect(deployer.calls).toHaveLength(0);
  });

  it('timeoutMs over the 25-minute clamp → failed', async () => {
    const root = await worktree();
    await deployYaml(root, `command:\n  - /bin/deploy.sh\ntimeoutMs: ${String(30 * 60 * 1000)}\n`);
    const deployer = new FakePreviewDeployer();

    const result = await previewDeployHandler(ctx(root), deployer);

    expect(result.status).toBe('failed');
    expect(result.errorMessage).toContain('timeoutMs');
    expect(deployer.calls).toHaveLength(0);
  });
});
