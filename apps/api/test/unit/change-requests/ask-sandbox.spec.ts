/* eslint-disable security/detect-non-literal-fs-filename -- Fixture paths derive only from this spec’s mkdtemp root and fixed file names. */
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAskSandbox } from '../../../src/change-requests/core/ports/__fakes__/FakeAskWorkspace.js';
import type {
  AskSandboxContainer,
  AskSandboxRequest,
} from '../../../src/change-requests/core/ports/AskWorkspace.port.js';
import { askSandboxDockerArgs } from '../../../src/change-requests/infrastructure/docker/ask-sandbox-process.js';
import { writeAskWorkspaceFile } from '../../../src/change-requests/infrastructure/git/ask-workspace-files.js';
import { GitAskSandbox } from '../../../src/change-requests/infrastructure/git/GitAskSandbox.js';
import { askSandboxContract } from '../../port-contracts/ask-workspace/contracts.js';

let scratch: string;
beforeEach(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'ask-sandbox-'));
});
afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});
const REQUEST: AskSandboxRequest = {
  repositoryId: 'repo',
  changeRequestId: 'cr',
  conversationId: 'conv',
  jobId: 'job',
  script: 'test',
  timeoutMs: 1000,
  edits: [],
};

const ignoreLeaseEvent = (): void => {
  /* This injected test lease has no lifecycle of its own. */
};
const ignoreGrant = (): (() => void) => ignoreLeaseEvent;

function lease() {
  return {
    lost: new AbortController().signal,
    timings: { ladderMs: 100 },
    currentGrantMs: () => 1000,
    onGrant: ignoreGrant,
    adopt: ignoreLeaseEvent,
    assertHeld: () => Promise.resolve(),
    release: vi.fn(() => Promise.resolve(true)),
    expireNow: vi.fn(() => Promise.resolve()),
  };
}

async function fixture(tree = 'tree') {
  const live = path.join(scratch, 'live');
  const copy = path.join(scratch, 'copy');
  const objects = path.join(scratch, 'objects');
  await Promise.all([mkdir(live), mkdir(copy), mkdir(objects)]);
  await mkdir(path.join(copy, '.git'));
  await mkdir(path.join(live, 'node_modules'));
  await writeFile(path.join(live, 'node_modules', 'dependency.js'), 'module.exports = 1;');
  await writeFile(
    path.join(copy, 'package.json'),
    JSON.stringify({ scripts: { test: 'node check.js' } }),
  );
  await writeFile(path.join(copy, 'check.js'), 'before');
  await writeFile(path.join(live, 'check.js'), 'live');
  const held = lease();
  const runtime = {
    image: () => Promise.resolve('sha256:image'),
    execute: vi.fn((_container: AskSandboxContainer) =>
      Promise.resolve({ exitCode: 0, output: 'ok', truncated: false, timedOut: false }),
    ),
    cleanup: vi.fn((_name: string, _label: string) => Promise.resolve()),
  };
  const git = {
    openLookOnlyCopy: () =>
      Promise.resolve({
        path: copy,
        start: { head: 'head', tree, index: 'index' },
        refs: 'refs',
      }),
    resolveWorktreePath: () => Promise.resolve(live),
    lookOnlyCopyChanges: () =>
      Promise.resolve({ paths: ['check.js'], indexMoved: false, headMoved: false }),
    removeLookOnlyCopy: vi.fn(() => Promise.resolve()),
  };
  const service = new GitAskSandbox({
    git,
    runtime,
    packageManagerCache: null,
    supervisorScript: 'existing leash',
    environment: () => Promise.resolve(null),
    objectsDirectory: () => Promise.resolve(objects),
    lease: () => Promise.resolve(held),
  });
  return { service, git, runtime, held, live, copy, objects };
}

describe('confined Ask workspace preparation', () => {
  it.each([
    'clean-tree',
    'local-tree',
  ])('reports the original %s at the same HEAD before disposable edits', async (tree) => {
    const f = await fixture(tree);
    const result = await f.service.run({
      ...REQUEST,
      edits: [{ path: 'check.js', content: 'candidate' }],
    });
    expect(result.snapshot).toEqual({ head: 'head', tree });
    expect(f.git.removeLookOnlyCopy).toHaveBeenCalledOnce();
  });

  it('uses the configured pretest for a reviewer spec and preserves dependency symlinks', async () => {
    const f = await fixture();
    await writeFile(
      path.join(f.copy, 'package.json'),
      JSON.stringify({ scripts: { pretest: 'npm run build' }, devDependencies: { vitest: '*' } }),
    );
    await symlink('dependency.js', path.join(f.live, 'node_modules', 'linked.js'));
    await f.service.run({
      repositoryId: 'repo',
      changeRequestId: 'cr',
      conversationId: 'conv',
      jobId: 'job',
      timeoutMs: 1000,
      specPath: 'probe.test.ts',
      runPretest: true,
      edits: [{ path: 'probe.test.ts', content: 'test' }],
    });
    expect(f.runtime.execute.mock.calls[0]?.[0].command).toEqual([
      '/bin/sh',
      '-ec',
      'npm run pretest && exec "$@"',
      '--',
      '/work/node_modules/.bin/vitest',
      'run',
      'probe.test.ts',
    ]);
    const modules = path.join(f.copy, '.git', 'rogo-ask-dependencies', 'node_modules');
    expect(await realpath(path.join(modules, 'linked.js'))).toBe(
      await realpath(path.join(modules, 'dependency.js')),
    );
  });

  it('tries candidate edits only in the copy, privately prepares read-only dependencies and releases after cleanup', async () => {
    const f = await fixture();
    const output = await f.service.run({
      ...REQUEST,
      edits: [{ path: 'check.js', content: 'candidate' }],
    });
    expect(await readFile(path.join(f.live, 'check.js'), 'utf8')).toBe('live');
    expect(await readFile(path.join(f.copy, 'check.js'), 'utf8')).toBe('candidate');
    const input = f.runtime.execute.mock.calls[0]?.[0];
    expect(input?.readOnlyMounts).toEqual(
      expect.arrayContaining([
        {
          source: path.join(f.copy, '.git', 'rogo-ask-dependencies', 'node_modules'),
          target: '/work/node_modules',
        },
        { source: await realpath(f.objects), target: await realpath(f.objects) },
      ]),
    );
    expect(input?.environment).toMatchObject({ HOME: '/tmp', COREPACK_ENABLE_NETWORK: '0' });
    expect(input?.environment).not.toHaveProperty('DATABASE_URL');
    expect(output.changes).toEqual(['check.js']);
    expect(f.runtime.cleanup).toHaveBeenCalledOnce();
    expect(f.git.removeLookOnlyCopy).toHaveBeenCalledOnce();
    expect(f.held.release).toHaveBeenCalledOnce();
  });

  it('never releases a lease or deletes a copy after unproved container cleanup', async () => {
    const f = await fixture();
    f.runtime.cleanup.mockRejectedValueOnce(new Error('daemon unavailable'));
    await expect(f.service.run(REQUEST)).rejects.toThrow('daemon unavailable');
    expect(f.git.removeLookOnlyCopy).not.toHaveBeenCalled();
    expect(f.held.release).not.toHaveBeenCalled();
    expect(f.held.expireNow).toHaveBeenCalledOnce();
  });

  it('rejects traversal and symlinked edits without changing the outside file', async () => {
    const f = await fixture();
    await writeFile(path.join(scratch, 'outside'), 'kept');
    await symlink(scratch, path.join(f.copy, 'outside-link'));
    await expect(writeAskWorkspaceFile(f.copy, '../outside', 'lost')).rejects.toThrow();
    await expect(writeAskWorkspaceFile(f.copy, 'outside-link/outside', 'lost')).rejects.toThrow();
    await expect(writeAskWorkspaceFile(f.copy, '.git/config', 'lost')).rejects.toThrow();
    expect(await readFile(path.join(scratch, 'outside'), 'utf8')).toBe('kept');
  });

  it('pins a Docker boundary with no network, capabilities, socket or writable host dependency mount', () => {
    const args = askSandboxDockerArgs(
      {
        image: 'node:image',
        name: 'rogo-ask-job',
        label: 'conv:job',
        copyPath: '/source/copy',
        readOnlyMounts: [{ source: '/source/prepared-deps', target: '/work/node_modules' }],
        environment: { HOME: '/tmp' },
        command: ['npm', 'run', 'test'],
        supervisorScript: 'existing leash',
        timeoutMs: 1000,
      },
      500,
      100,
    );
    expect(args).toEqual(
      expect.arrayContaining([
        '--network=none',
        '--read-only',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        '--pull=never',
        'type=bind,src=/source/prepared-deps,dst=/work/node_modules,readonly',
      ]),
    );
    expect(args.join('\n')).not.toContain('docker.sock');
    expect(args).not.toContain('--privileged');
    expect(args.join('\n')).toContain('IFS= read -r grant || exit 1');
    expect(args.join('\n')).toContain('exec node -e "$script"');
  });
});

askSandboxContract('fake', () =>
  Promise.resolve({ subject: new FakeAskSandbox(), request: structuredClone(REQUEST) }),
);
askSandboxContract('git adapter', async () => ({
  subject: (await fixture()).service,
  request: structuredClone(REQUEST),
}));

describe("a hotfix's formatting in the sandbox (model-step-tools 7.2)", () => {
  const FORMAT = {
    repositoryId: 'repo',
    changeRequestId: 'cr',
    conversationId: 'conv',
    jobId: 'fmt',
    commands: ['prettier --write', 'eslint --fix'],
    files: [{ path: 'src/fix.ts', content: 'const  x=1' }],
    timeoutMs: 1000,
  };

  it('writes the files into the copy, runs each command on them as argv, reads them back, cleans up', async () => {
    const { service, runtime, held, git, copy } = await fixture();
    runtime.execute.mockImplementation(async (container: AskSandboxContainer) => {
      // The formatter rewrites the file in the copy, as a real one would.
      if (container.command[0] === 'prettier')
        await writeFile(path.join(copy, 'src/fix.ts'), 'const x = 1;\n');
      return { exitCode: 0, output: 'ok', truncated: false, timedOut: false };
    });
    const result = await service.format(FORMAT);
    expect(result).toEqual({
      files: [{ path: 'src/fix.ts', content: 'const x = 1;\n' }],
      failed: null,
    });
    expect(
      runtime.execute.mock.calls.map(([container]) => [container.name, container.command]),
    ).toEqual([
      ['rogo-ask-fmt-fmt1', ['prettier', '--write', 'src/fix.ts']],
      ['rogo-ask-fmt-fmt2', ['eslint', '--fix', 'src/fix.ts']],
    ]);
    expect(runtime.cleanup.mock.calls.map(([name]) => name)).toEqual([
      'rogo-ask-fmt-fmt1',
      'rogo-ask-fmt-fmt2',
    ]);
    expect(git.removeLookOnlyCopy).toHaveBeenCalledOnce();
    expect(held.release).toHaveBeenCalledOnce();
  });

  it('stops at the first command that fails, saying which, and still cleans up', async () => {
    const { service, runtime, held } = await fixture();
    runtime.execute.mockImplementation(() =>
      Promise.resolve({
        exitCode: 2,
        output: 'src/fix.ts: parse error',
        truncated: false,
        timedOut: false,
      }),
    );
    const result = await service.format(FORMAT);
    expect(result.failed).toEqual({
      command: 'prettier --write',
      exitCode: 2,
      timedOut: false,
      output: 'src/fix.ts: parse error',
    });
    expect(result.files).toEqual(FORMAT.files);
    expect(runtime.execute).toHaveBeenCalledOnce();
    expect(held.release).toHaveBeenCalledOnce();
  });

  it('refuses a file path out of the copy before running anything', async () => {
    const { service, runtime } = await fixture();
    await expect(
      service.format({ ...FORMAT, files: [{ path: '../escape.ts', content: 'x' }] }),
    ).rejects.toThrow();
    expect(runtime.execute).not.toHaveBeenCalled();
  });
});

it('returns a requested screenshot only from a regular PNG inside the disposable copy', async () => {
  const f = await fixture();
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+KDvHuAAAAABJRU5ErkJggg==',
    'base64',
  );
  await writeFile(path.join(f.copy, 'review.png'), image);
  expect((await f.service.run({ ...REQUEST, screenshot: true })).screenshotPng).toEqual(
    image.toString('base64'),
  );
});
it('never follows a screenshot link out of the disposable copy', async () => {
  const f = await fixture();
  await symlink(path.join(f.live, 'check.js'), path.join(f.copy, 'review.png'));
  await expect(f.service.run({ ...REQUEST, screenshot: true })).rejects.toThrow('regular PNG');
});
