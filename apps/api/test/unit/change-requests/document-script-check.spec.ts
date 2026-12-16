/* eslint-disable security/detect-non-literal-fs-filename -- temp folders this spec creates */
// A document's `check: allowlisted_script` (in-session-doer-validation 3.2, 3.3), end to end on
// the real runner: the key names a command in the repository's `settings.verification.scripts`
// (Q5), the completion check runs it in the doer's worktree under the write guard, keeps the
// result on the run's validation record with the work revision it ran on, and the submit gate
// trusts it only for the work as it is now. Only a result of the command itself passes or fails
// the check; no package.json, a key that is not allowlisted, a timeout and a run the check's own
// time cut short are not checked — on the record, never a pass and never a denial.

import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CompiledDocument, DocumentConformance } from '@rogo/api-schemas';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type IVerificationRunner,
  registerVerificationRunner,
  resetVerificationRunner,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import {
  type AnswersObligations,
  type CompletionContext,
  type CompletionWorkspace,
  createValidationRecordStore,
  DOCUMENT_SCRIPTS_CHECK_ID,
  DraftState,
  documentScriptCheckOf,
  judgedGateContext,
  judgeGate,
  type ScriptRun,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { completionWorkspaceFor } from '../../../src/change-requests/infrastructure/agents/execution/completion-workspace.js';
import { readVerificationScripts } from '../../../src/change-requests/infrastructure/agents/system/verify.js';
import { ChildProcessVerificationRunner } from '../../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import type { DocumentProfile } from '../../../src/governance/core/document-driven-governance/profile.js';
import { stampDocumentVerification } from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import type { LedgerGateFields } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import { ledgerContextOf } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import { getLogger } from '../../../src/logger.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';

// ── the doer ─────────────────────────────────────────────────────────────────

interface Payload {
  documentConformance: DocumentConformance[];
  fileChanges: { filePath: string; operation: 'create' | 'modify' | 'delete' }[];
}

type Ctx = Required<Pick<LedgerGateFields, 'documents'>>;

const answering: AnswersObligations<Payload, Ctx> = {
  answersOf: (payload) => payload.documentConformance,
  citablePaths: (payload) =>
    payload.fileChanges
      .filter((change) => change.operation !== 'delete')
      .map((change) => change.filePath),
  removedPaths: (payload) =>
    payload.fileChanges
      .filter((change) => change.operation === 'delete')
      .map((change) => change.filePath),
  codeExists: true,
  contextOf: ledgerContextOf,
};

const contract = { id: 'doer@1', gate: () => null, answersObligations: answering };

function scriptDoc(script: string): CompiledDocument {
  return {
    id: 'rule.docs-build',
    title: 'The docs build',
    description: 'A test document.',
    kind: 'rule',
    status: 'active',
    concerns: ['process'],
    activities: { coder: 'Run the docs build.' },
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    modality: 'must',
    evidence: 'none',
    delivery: 'inline',
    check: { runner: 'allowlisted_script', script },
    replaces: [],
    supersededBy: null,
    sourceFile: '_rogo/rules/docs-build.md',
    body: '## Statement\n\nThe docs build.',
    bodySections: [],
    statement: 'The docs build.',
    digest: '0123abcd',
  };
}

function gateCtxFor(script: string): Ctx {
  const profile: DocumentProfile = {
    schemaVersion: 1,
    profileDigest: 'p',
    warnings: [],
    entries: [{ ...scriptDoc(script), matchedBy: ['developer'] }],
  };
  return { documents: { profile, pathExists: () => true, acceptedDecisionIds: [] } };
}

const PAYLOAD: Payload = {
  documentConformance: [{ documentId: 'rule.docs-build', status: 'holds' }],
  fileChanges: [
    { filePath: 'src/change.ts', operation: 'create' },
    { filePath: 'src/old.ts', operation: 'delete' },
  ],
};

function completionCtx(gateContext: Ctx): CompletionContext<Payload, Ctx> {
  return {
    trigger: 'end_turn',
    activityType: 'developer',
    submitTool: 'mcp__developer__submit_file_changes',
    submitted: PAYLOAD,
    rejections: [],
    submits: { attempts: 1, rejected: 0 },
    finalText: 'Submitted.',
    gateContext,
    followUpsSent: [],
    run: { stepParameters: {}, priorOutputs: {} },
  };
}

// ── the repository and the box ───────────────────────────────────────────────

const SCRIPTS = {
  'docs-ok': { command: "node -e require('fs').writeFileSync('built.txt','x')" },
  'docs-fail': { command: 'node -e console.error(String(42));process.exit(3)' },
  'docs-slow': { command: 'node -e setTimeout(Boolean,10000)', timeoutMs: 300 },
  'not-a-script': { timeoutMs: 5 },
};

let worktree: string;
let bare: string;
let runs: string[];

function workspaceIn(worktreePath: string): CompletionWorkspace {
  return completionWorkspaceFor({ repositoryId: 'repo-1', changeRequestId: 'cr-1', worktreePath });
}

beforeAll(async () => {
  worktree = await mkdtemp(path.join(tmpdir(), 'rogo-doc-scripts-'));
  bare = await mkdtemp(path.join(tmpdir(), 'rogo-doc-scripts-bare-'));
  await mkdir(path.join(worktree, 'src'));
  await writeFile(path.join(worktree, 'package.json'), '{"name":"fixture","private":true}\n');
  await writeFile(path.join(worktree, 'src', 'change.ts'), 'export const change = 1;\n');
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: worktree, stdio: 'ignore' });
  };
  git('init', '-q');
  git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'add', '.');
  git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'base');
});

afterAll(async () => {
  await rm(worktree, { recursive: true, force: true });
  await rm(bare, { recursive: true, force: true });
});

beforeEach(() => {
  runs = [];
  const real = new ChildProcessVerificationRunner();
  const counting: IVerificationRunner = {
    verify: (worktreePath, options) => {
      runs.push(options?.commands?.join(' ') ?? '');
      return real.verify(worktreePath, options);
    },
  };
  registerVerificationRunner(counting);
  registerRepositoryService({
    findById: () => Promise.resolve({ settings: { verification: { scripts: SCRIPTS } } }),
  } as never);
});

afterEach(() => {
  resetVerificationRunner();
  resetRepositoryService();
});

// One run of the check, on a fresh validation record kept on a draft.
async function checkOnce(script: string, worktreePath = worktree) {
  const state = new DraftState<Payload>('doer@1');
  const store = createValidationRecordStore({ activityRecordId: 'record-1', state });
  const check = documentScriptCheckOf(contract, { validation: store });
  if (check === null) throw new Error('the doer takes the check');
  const gateContext = gateCtxFor(script);
  const finding = await check.check(completionCtx(gateContext), workspaceIn(worktreePath));
  return { finding, state, store, check, gateContext };
}

// What the submit gate makes of the record, on the work as it is now.
async function judged(state: DraftState<Payload>, gateContext: Ctx) {
  const ctx = await judgedGateContext(
    contract,
    PAYLOAD,
    gateContext,
    worktree,
    state.validationRecord()?.documentChecks,
  );
  const refusal = judgeGate(contract, PAYLOAD, ctx);
  const rows = stampDocumentVerification(PAYLOAD.documentConformance, ledgerContextOf(ctx).answers);
  return { refusal, verified: rows[0]?.verified };
}

describe('readVerificationScripts — the allowlist, read defensively', () => {
  it('keeps entries with a command; drops what is not a script or of the wrong type', () => {
    const scripts = readVerificationScripts({
      verification: {
        scripts: {
          ok: { command: '  pnpm docs:build ', timeoutMs: 1000, install: false, extra: 1 },
          odd: { command: 'pnpm x', timeoutMs: -3, install: 'yes' },
          blank: { command: '   ' },
          nothing: null,
          list: ['pnpm x'],
        },
      },
    });
    expect([...scripts.entries()]).toEqual([
      ['ok', { command: 'pnpm docs:build', timeoutMs: 1000, install: false }],
      ['odd', { command: 'pnpm x' }],
    ]);
    expect(readVerificationScripts({ verification: { scripts: ['lint'] } }).size).toBe(0);
    expect(readVerificationScripts({}).size).toBe(0);
  });
});

describe('the document script check', () => {
  it('is a capability of a doer whose work is code, and of no other', () => {
    expect(documentScriptCheckOf(contract)?.id).toBe(DOCUMENT_SCRIPTS_CHECK_ID);
    const design: AnswersObligations<Payload, Ctx> = {
      answersOf: (payload) => payload.documentConformance,
      contextOf: ledgerContextOf,
    };
    expect(documentScriptCheckOf({ answersObligations: design })).toBeNull();
  });

  it('success: passes, under the write guard; the gate stamps the row checked; the same work is not run twice', async () => {
    const { finding, state, check, gateContext } = await checkOnce('docs-ok');
    expect(finding).toBeNull();
    const entries = state.validationRecord()?.documentChecks ?? [];
    expect(entries).toMatchObject([
      { documentId: 'rule.docs-build', script: 'docs-ok', outcome: 'passed', exitCode: 0 },
    ]);
    expect(entries[0]?.revision).toMatch(/^[0-9a-f]{16}$/);
    // What the command wrote is put back: the work stays the doer's.
    expect(await readdir(worktree)).not.toContain('built.txt');
    expect(await judged(state, gateContext)).toEqual({ refusal: null, verified: 'checked' });
    // The next turn end on the same work reuses the result.
    await check.check(completionCtx(gateContext), workspaceIn(worktree));
    expect(runs).toHaveLength(1);
  });

  it('a real failure: the doer is told the command and its output; the gate refuses the holds', async () => {
    const { finding, state, gateContext } = await checkOnce('docs-fail');
    expect(finding?.checkId).toBe(DOCUMENT_SCRIPTS_CHECK_ID);
    expect(finding?.message).toContain('rule.docs-build — its check `docs-fail`');
    expect(finding?.message).toContain('(exit 3)');
    expect(finding?.message).toContain('42');
    expect(finding?.message).toContain('mcp__developer__submit_file_changes');
    const { refusal, verified } = await judged(state, gateContext);
    expect(refusal?.codes).toEqual(['document_check_failed']);
    expect(refusal?.obligationIds).toEqual(['rule.docs-build#1']);
    expect(refusal?.reason).toContain('its check `docs-fail` fails on the work');
    expect(verified).toBe('not_checked');
  });

  it('a failure on other work is no result: after an edit the gate does not check it', async () => {
    const { state, gateContext } = await checkOnce('docs-fail');
    await writeFile(path.join(worktree, 'src', 'change.ts'), 'export const change = 2;\n');
    try {
      expect(await judged(state, gateContext)).toEqual({ refusal: null, verified: 'not_checked' });
    } finally {
      await writeFile(path.join(worktree, 'src', 'change.ts'), 'export const change = 1;\n');
    }
  });

  it('no package.json: skipped, not checked, nothing told', async () => {
    const { finding, state, gateContext } = await checkOnce('docs-ok', bare);
    expect(finding).toBeNull();
    expect(state.validationRecord()?.documentChecks).toMatchObject([
      { outcome: 'not_checked', reason: 'skipped: no package.json' },
    ]);
    expect((await judged(state, gateContext)).verified).toBe('not_checked');
  });

  it('a missing script — a key that is not allowlisted, or one with no command — is not checked', async () => {
    for (const key of ['no-such-key', 'not-a-script']) {
      const { finding, state, gateContext } = await checkOnce(key);
      expect(finding).toBeNull();
      expect(state.validationRecord()?.documentChecks).toMatchObject([
        { script: key, outcome: 'not_checked', reason: expect.stringContaining('unknown_script') },
      ]);
      expect(await judged(state, gateContext)).toEqual({ refusal: null, verified: 'not_checked' });
    }
    expect(runs).toEqual([]);
  });

  it('a timeout is not checked, kept with what it printed', async () => {
    const { finding, state, gateContext } = await checkOnce('docs-slow');
    expect(finding).toBeNull();
    expect(state.validationRecord()?.documentChecks).toMatchObject([
      { outcome: 'not_checked', reason: 'timeout', output: expect.stringContaining('timed out') },
    ]);
    expect(await judged(state, gateContext)).toEqual({ refusal: null, verified: 'not_checked' });
  });

  it('a run the check’s own time cuts short is recorded as a timeout, its late result discarded', async () => {
    const state = new DraftState<Payload>('doer@1');
    const store = createValidationRecordStore({ activityRecordId: 'record-1', state });
    const check = documentScriptCheckOf(contract, { validation: store });
    const controller = new AbortController();
    const running: { finish?: (run: ScriptRun) => void } = {};
    const workspace: CompletionWorkspace = {
      verification: () => Promise.reject(new Error('not asked')),
      readFiles: (relPaths) =>
        Promise.resolve(relPaths.map((relPath) => ({ path: relPath, content: 'x' }))),
      runScript: () =>
        new Promise<ScriptRun>((resolve) => {
          running.finish = resolve;
        }),
    };
    const pending = check?.check(
      completionCtx(gateCtxFor('docs-fail')),
      workspace,
      controller.signal,
    );
    await Promise.resolve();
    controller.abort();
    running.finish?.({
      status: 'ran',
      command: 'x',
      exitCode: 1,
      ok: false,
      timedOut: false,
      output: 'late',
    });
    expect(await pending).toBeNull();
    expect(state.validationRecord()?.documentChecks).toMatchObject([
      { outcome: 'not_checked', reason: 'timeout' },
    ]);
  });

  it('execution that is unavailable is recorded and reported unavailable, never told', async () => {
    const state = new DraftState<Payload>('doer@1');
    const check = documentScriptCheckOf(contract, {
      validation: createValidationRecordStore({ activityRecordId: 'record-1', state }),
    });
    const workspace: CompletionWorkspace = {
      verification: () => Promise.reject(new Error('not asked')),
      readFiles: (relPaths) =>
        Promise.resolve(relPaths.map((relPath) => ({ path: relPath, content: 'x' }))),
      runScript: () => Promise.reject(new Error('too little of the attempt left')),
    };
    await expect(check?.check(completionCtx(gateCtxFor('docs-ok')), workspace)).rejects.toThrow(
      'too little of the attempt left',
    );
    expect(state.validationRecord()?.documentChecks).toMatchObject([
      { outcome: 'not_checked', reason: 'unavailable: too little of the attempt left' },
    ]);
  });
});

// run-logging 6.3: each script run is one `document_script.ran` line — its command, exit code and
// duration; a failure carries the tail of its output as `evidence`. A timeout's record write that
// fails is logged, never an unhandled rejection.
describe('the document script check — its log lines', () => {
  it('a failing script logs its exit code and its output tail', async () => {
    const info = vi.spyOn(getLogger(), 'info');
    try {
      await checkOnce('docs-fail');
      const ran = info.mock.calls.filter(([, msg]) => msg === 'document_script.ran');
      expect(ran).toHaveLength(1);
      const fields = ran[0]?.[0] as Record<string, unknown>;
      expect(fields).toMatchObject({
        documentId: 'rule.docs-build',
        script: 'docs-fail',
        outcome: 'failed',
        exitCode: 3,
        command: expect.stringContaining('process.exit(3)') as unknown,
      });
      expect(fields['durationMs']).toEqual(expect.any(Number));
      expect(fields['evidence']).toContain('42');
    } finally {
      info.mockRestore();
    }
  });

  it('a passing script logs its exit code, no evidence', async () => {
    const info = vi.spyOn(getLogger(), 'info');
    try {
      await checkOnce('docs-ok');
      const fields = info.mock.calls.find(([, msg]) => msg === 'document_script.ran')?.[0];
      expect(fields).toMatchObject({ outcome: 'passed', exitCode: 0 });
      expect(fields).not.toHaveProperty('evidence');
    } finally {
      info.mockRestore();
    }
  });

  it('a timeout whose record write fails is logged with its error', async () => {
    const warn = vi.spyOn(getLogger(), 'warn').mockImplementation(() => {
      // Silenced: the spec reads the call.
    });
    try {
      const failure = new Error('draft write down');
      const check = documentScriptCheckOf(contract, {
        validation: {
          read: () => createValidationRecordStore({ activityRecordId: 'r', state: {} }).read(),
          update: () => Promise.reject(failure),
        },
      });
      const controller = new AbortController();
      controller.abort();
      const workspace: CompletionWorkspace = {
        verification: () => Promise.reject(new Error('not asked')),
        readFiles: (relPaths) =>
          Promise.resolve(relPaths.map((relPath) => ({ path: relPath, content: 'x' }))),
        runScript: () => Promise.reject(new Error('not asked')),
      };
      expect(
        await check?.check(completionCtx(gateCtxFor('docs-ok')), workspace, controller.signal),
      ).toBeNull();
      await new Promise((resolve) => setImmediate(resolve));
      expect(warn).toHaveBeenCalledWith(
        { documentId: 'rule.docs-build', script: 'docs-ok', err: failure },
        'document_script.record_failed',
      );
    } finally {
      warn.mockRestore();
    }
  });
});
