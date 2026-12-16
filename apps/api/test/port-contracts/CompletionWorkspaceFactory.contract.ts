import { describe, expect, it } from 'vitest';
import type {
  CompletionWorkspaceTarget,
  ICompletionWorkspaceFactory,
} from '../../src/change-requests/core/ports/CompletionWorkspaceFactory.port.js';
import type { CompletionWorkspace } from '../../src/change-requests/core/structured-contract/completion/completion-check.js';

export function describeCompletionWorkspaceFactory(
  name: string,
  factory: (
    build: (target: CompletionWorkspaceTarget) => CompletionWorkspace,
  ) => ICompletionWorkspaceFactory,
): void {
  describe(`ICompletionWorkspaceFactory — ${name}`, () => {
    it('constructs the requested workspace lazily without running verification', async () => {
      let runs = 0;
      const seen: CompletionWorkspaceTarget[] = [];
      const port = factory((target) => {
        seen.push(target);
        return {
          verification: () => {
            runs++;
            return Promise.resolve({
              packageManager: null,
              checks: [],
              skipped: target.changeRequestId,
            });
          },
        };
      });
      const first = {
        changeRequestId: 'cr-1',
        repositoryId: 'repo-1',
        worktreePath: '/first',
        crDocsDir: '/first/docs',
        activityRecordId: 'attempt-1',
      };
      const second = {
        ...first,
        changeRequestId: 'cr-2',
        worktreePath: '/second',
        activityRecordId: 'attempt-2',
      };
      const a = port.forRun(first);
      const b = port.forRun(second);
      expect(runs).toBe(0);
      expect(seen).toEqual([first, second]);
      await expect(a.verification(1000)).resolves.toMatchObject({ skipped: 'cr-1' });
      await expect(b.verification(1000)).resolves.toMatchObject({ skipped: 'cr-2' });
      expect(runs).toBe(2);
    });
  });
}
