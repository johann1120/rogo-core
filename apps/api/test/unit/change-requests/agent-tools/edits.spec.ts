/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */
// The developer's editing tools (model-step-tools Phase 7): `edit_files` applies exact-match
// replacements over several files, all or none, naming each miss; `format_files` runs the
// repository's fix commands on the phase's changed files, Rogo's records left out, held like a
// check, on the runner fake.

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ToolCallRefusedError } from '../../../../src/agent-execution/core/ports/session-tools.js';
import { bindEntry } from '../../../../src/agent-execution/core/run-tools/RunTools.port.js';
import type {
  VerificationResult,
  VerifyOptions,
} from '../../../../src/change-requests/core/ports/VerificationRunner.port.js';
import type { CrChanges } from '../../../../src/change-requests/core/scope/cr-changes.js';
import {
  type EditPolicy,
  editFiles,
} from '../../../../src/change-requests/core/scope/worktree-edits.js';
import {
  closeRunChecks,
  createRunChecks,
  openRunChecks,
} from '../../../../src/change-requests/core/verification/check-runs.js';
import { formatFilesTool } from '../../../../src/change-requests/features/agent-tools/edits.js';
import { stubCheckSources } from '../../../_helpers/run-tools.js';

let root: string;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'edit-files-'));
  await mkdir(path.join(root, 'src'), { recursive: true });
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

function policy(over: Partial<EditPolicy> = {}): EditPolicy {
  return {
    worktreePath: root,
    permitted: ['src/a.ts', 'src/b.ts'],
    provenance: { exportedPaths: [] },
    ...over,
  };
}

async function seed(): Promise<void> {
  await writeFile(path.join(root, 'src/a.ts'), 'const one = 1;\nconst two = 2;\n', 'utf8');
  await writeFile(path.join(root, 'src/b.ts'), 'x();\nx();\n', 'utf8');
}

const read = (rel: string) => readFile(path.join(root, rel), 'utf8');

describe('edit_files', () => {
  it('applies every edit across files, in order, and counts them', async () => {
    await seed();
    const answer = await editFiles(
      [
        { path: 'src/a.ts', old: 'const one = 1;', new: 'const one = 10;' },
        { path: 'src/a.ts', old: 'const one = 10;', new: 'const one = 100;' },
        { path: 'src/b.ts', old: 'x();', new: 'y();', all: true },
      ],
      policy(),
    );
    expect(answer.files).toEqual([
      { path: 'src/a.ts', replacements: 2 },
      { path: 'src/b.ts', replacements: 2 },
    ]);
    expect(await read('src/a.ts')).toBe('const one = 100;\nconst two = 2;\n');
    expect(await read('src/b.ts')).toBe('y();\ny();\n');
  });

  it('all or none: one miss writes nothing, and every miss is named', async () => {
    await seed();
    const call = editFiles(
      [
        { path: 'src/a.ts', old: 'const one = 1;', new: 'const one = 9;' },
        { path: 'src/a.ts', old: 'const three = 3;', new: '' },
        { path: 'src/b.ts', old: 'x();', new: 'y();' },
      ],
      policy(),
    );
    await expect(call).rejects.toThrow(ToolCallRefusedError);
    await expect(call).rejects.toThrow(/edit 2 \(src\/a\.ts\): `old` is not in the file/u);
    await expect(call).rejects.toThrow(/edit 3 \(src\/b\.ts\): `old` occurs 2 times/u);
    expect(await read('src/a.ts')).toBe('const one = 1;\nconst two = 2;\n');
  });

  it("refused outside the phase's files, and while a check holds the tree", async () => {
    await seed();
    await expect(editFiles([{ path: 'src/c.ts', old: 'a', new: 'b' }], policy())).rejects.toThrow(
      /not one of this phase's files/u,
    );
    await expect(
      editFiles(
        [{ path: 'src/a.ts', old: 'one', new: 'uno' }],
        policy({ heldBy: () => 'test, id c1' }),
      ),
    ).rejects.toThrow(/A check \(test, id c1\) is running/u);
    expect(await read('src/a.ts')).toBe('const one = 1;\nconst two = 2;\n');
  });
});

describe('format_files', () => {
  let runs = 0;
  const PASSED: VerificationResult = {
    packageManager: 'pnpm',
    checks: [
      { name: 'format', command: 'prettier --write', exitCode: 0, ok: true, outputTail: '' },
    ],
  };

  function setup(settings: Record<string, unknown>) {
    runs += 1;
    const runId = `fmt-${String(runs)}`;
    const calls: (VerifyOptions | undefined)[] = [];
    const checks = createRunChecks({
      ledger: openRunChecks(runId),
      runner: {
        verify: (_root, options) => {
          calls.push(options);
          return Promise.resolve(PASSED);
        },
      },
      sources: stubCheckSources({
        settings: () => Promise.resolve(settings),
        pathKind: () => Promise.resolve('file'),
      }),
      worktreePath: '/wt',
      changeRequestId: 'cr-1',
      undoWrites: false,
      fingerprint: () => Promise.resolve(null),
      kept: () => Promise.resolve(null),
      keep: () => Promise.resolve(false),
    });
    const changes: CrChanges = {
      scope: 'phase',
      from: 'start',
      to: null,
      files: [
        { path: 'src/a.ts', op: 'M', additions: 1, deletions: 0, pipeline: false },
        { path: 'src/gone.ts', op: 'D', additions: 0, deletions: 3, pipeline: false },
      ],
      records: [
        {
          path: '_rogo/change-requests/CR-1-x/plan.yaml',
          op: 'M',
          additions: 1,
          deletions: 1,
          pipeline: true,
        },
      ],
    };
    const facts = {
      checks: {
        ...checks,
        environment: () => Promise.reject(new Error('not read')),
        baseChecks: () => Promise.reject(new Error('not read')),
      },
      changes: () => Promise.resolve(changes),
    };
    return { runId, calls, facts };
  }

  it("runs each fix command on the phase's changed files, records and deleted files left out", async () => {
    const { runId, calls, facts } = setup({
      verification: { fixCommands: ['prettier --write', 'eslint --fix'] },
    });
    const answer = (await bindEntry(formatFilesTool, facts).handler({}, {} as never)) as {
      state: string;
      check: string;
    };
    expect(answer).toMatchObject({ state: 'passed', check: 'format src/a.ts' });
    expect(calls[0]?.invocations).toEqual([
      { name: 'format 1', command: 'prettier --write', args: ['src/a.ts'] },
      { name: 'format 2', command: 'eslint --fix', args: ['src/a.ts'] },
    ]);
    closeRunChecks(runId);
  });

  it('refused where the repository names no fix commands', async () => {
    const { runId, facts } = setup({});
    await expect(bindEntry(formatFilesTool, facts).handler({}, {} as never)).rejects.toThrow(
      /names no fix commands/u,
    );
    closeRunChecks(runId);
  });
});
