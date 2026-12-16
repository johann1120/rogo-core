import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  registerVerificationRunner,
  resetVerificationRunner,
  type VerifyOptions,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import { completionWorkspaceFor } from '../../../src/change-requests/infrastructure/agents/execution/completion-workspace.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';

const CONTEXT = {
  repositoryId: 'repo-1',
  changeRequestId: 'cr-1',
  activityRecordId: 'attempt-1',
  worktreePath: '/wt',
};
const SETTINGS = {
  verification: {
    install: false,
    scripts: {
      'browser-smoke': { command: 'pnpm e2e:smoke' },
      docs: { command: 'pnpm docs:build' },
    },
    requiredScripts: ['browser-smoke'],
  },
};
function wire(settings: Record<string, unknown> = SETTINGS, environmental = false) {
  registerRepositoryService({ findById: () => Promise.resolve({ settings }) } as never);
  const verify = vi.fn((_worktree: string, options?: VerifyOptions) =>
    Promise.resolve({
      packageManager: 'pnpm',
      checks: [
        {
          name: options?.requiredScripts?.[0]?.name ?? options?.commands?.[0] ?? 'lint',
          command: options?.commands?.[0] ?? 'pnpm lint',
          ok: !environmental,
          exitCode: environmental ? 1 : 0,
          outputTail: environmental ? 'boot unavailable' : 'passed',
          ...(environmental && {
            environmentFailure: 'required checks keys missing or empty: HEALTH_TOKEN',
          }),
        },
      ],
    }),
  );
  registerVerificationRunner({ verify });
  return verify;
}
afterEach(() => {
  resetVerificationRunner();
  resetRepositoryService();
});

describe('mandatory browser scripts in the completion workspace', () => {
  it('does not add browser work to generic in-session verification', async () => {
    const verify = wire();
    await completionWorkspaceFor(CONTEXT).verification(1000);
    expect(verify).toHaveBeenCalledExactlyOnceWith('/wt', {
      install: false,
      excludeCommands: ['pnpm e2e:smoke'],
      gate: 'quick',
      limits: { installMs: 1000, lintMs: 3_000_000, commandMs: 1000, requiredScriptMs: 1_200_000 },
      changeRequestId: 'cr-1',
    });
  });

  it('filters activated commands and prevents [] from falling back to the mandatory command', async () => {
    const verify = wire({
      verification: { ...SETTINGS.verification, commands: ['pnpm   e2e:smoke'] },
    });
    await completionWorkspaceFor(CONTEXT).verification(1000);
    expect(verify).toHaveBeenCalledExactlyOnceWith('/wt', {
      install: false,
      commands: [],
      excludeCommands: ['pnpm e2e:smoke'],
      gate: 'quick',
      limits: { installMs: 1000, lintMs: 3_000_000, commandMs: 1000, requiredScriptMs: 1_200_000 },
      changeRequestId: 'cr-1',
    });
  });

  it('routes an explicitly named mandatory document script through the managed runner with the same owner and cancellation signal', async () => {
    const verify = wire();
    const controller = new AbortController();
    const result = await completionWorkspaceFor({
      ...CONTEXT,
      signal: controller.signal,
    }).runScript?.('browser-smoke');
    expect(result).toMatchObject({ status: 'ran', command: 'pnpm e2e:smoke', ok: true });
    expect(verify).toHaveBeenCalledExactlyOnceWith('/wt', {
      commands: ['pnpm e2e:smoke'],
      install: false,
      limits: {
        installMs: 300_000,
        lintMs: 3_000_000,
        commandMs: 300_000,
        requiredScriptMs: 1_200_000,
      },
      changeRequestId: 'cr-1',
      undoWrites: true,
      signal: controller.signal,
      requiredScripts: [{ name: 'browser-smoke', command: 'pnpm e2e:smoke', timeoutMs: 1_200_000 }],
      runOwner: { repositoryId: 'repo-1', changeRequestId: 'cr-1', activityRecordId: 'attempt-1' },
    });
  });

  it('isolates an optional key alias of an activated command once, preserving its own timeout', async () => {
    const verify = wire({
      verification: {
        ...SETTINGS.verification,
        scripts: {
          ...SETTINGS.verification.scripts,
          'smoke-e2e': { command: 'pnpm   e2e:smoke', timeoutMs: 60_000 },
        },
      },
    });
    const result = await completionWorkspaceFor(CONTEXT).runScript?.('smoke-e2e');
    expect(result).toMatchObject({ status: 'ran', ok: true });
    expect(verify).toHaveBeenCalledExactlyOnceWith('/wt', {
      commands: ['pnpm   e2e:smoke'],
      install: false,
      limits: {
        installMs: 60_000,
        lintMs: 3_000_000,
        commandMs: 60_000,
        requiredScriptMs: 1_200_000,
      },
      changeRequestId: 'cr-1',
      undoWrites: true,
      requiredScripts: [{ name: 'smoke-e2e', command: 'pnpm   e2e:smoke', timeoutMs: 60_000 }],
      runOwner: { repositoryId: 'repo-1', changeRequestId: 'cr-1', activityRecordId: 'attempt-1' },
    });
  });

  it('fails closed before an alias can run if its activated command definition is invalid', async () => {
    const verify = wire({
      verification: {
        scripts: {
          'browser-smoke': { command: 'pnpm e2e:smoke', timeoutMs: 0 },
          'smoke-e2e': { command: 'pnpm   e2e:smoke' },
        },
        requiredScripts: ['browser-smoke'],
      },
    });
    await expect(completionWorkspaceFor(CONTEXT).runScript?.('smoke-e2e')).rejects.toThrow(
      'missing or invalid',
    );
    expect(verify).not.toHaveBeenCalled();
  });

  it('preserves the existing ordinary document-script path', async () => {
    const verify = wire();
    await completionWorkspaceFor(CONTEXT).runScript?.('docs');
    expect(verify).toHaveBeenCalledExactlyOnceWith('/wt', {
      commands: ['pnpm docs:build'],
      install: false,
      limits: {
        installMs: 300_000,
        lintMs: 3_000_000,
        commandMs: 300_000,
        requiredScriptMs: 1_200_000,
      },
      changeRequestId: 'cr-1',
      undoWrites: true,
    });
  });

  it('refuses mandatory execution without an owning activity record', async () => {
    const verify = wire();
    const withoutRecord = {
      repositoryId: CONTEXT.repositoryId,
      changeRequestId: CONTEXT.changeRequestId,
      worktreePath: CONTEXT.worktreePath,
    };
    await expect(
      completionWorkspaceFor(withoutRecord).runScript?.('browser-smoke'),
    ).rejects.toThrow('requires the owning activity record');
    expect(verify).not.toHaveBeenCalled();
  });

  it('reserves the mandatory command budget plus cleanup before starting', async () => {
    const verify = wire();
    await expect(
      completionWorkspaceFor({ ...CONTEXT, deadlineAt: Date.now() + 20 * 60_000 }).runScript?.(
        'browser-smoke',
      ),
    ).rejects.toThrow('too little of the attempt left');
    expect(verify).not.toHaveBeenCalled();
  });

  it('never downgrades an invalid mandatory script to ordinary execution', async () => {
    const verify = wire({
      verification: {
        scripts: { 'browser-smoke': { command: 'pnpm e2e:smoke', timeoutMs: 0 } },
        requiredScripts: ['browser-smoke'],
      },
    });
    await expect(completionWorkspaceFor(CONTEXT).runScript?.('browser-smoke')).rejects.toThrow(
      'missing or invalid',
    );
    expect(verify).not.toHaveBeenCalled();
  });

  it('reports trusted environment failures as unavailable instead of asking the model to repair them', async () => {
    wire(SETTINGS, true);
    await expect(completionWorkspaceFor(CONTEXT).runScript?.('browser-smoke')).rejects.toThrow(
      'HEALTH_TOKEN',
    );
  });
});
