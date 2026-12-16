/* eslint-disable security/detect-non-literal-fs-filename -- temp folders this spec creates */
// in-session-doer-validation 3.1 through the real developer contract and its submit tool, on
// fakes: a `_rogo` document declaring `check: glob_absent` (the fixture's `rule.no-merge-leftovers`,
// `*.orig`) is compiled off the worktree and delivered to the developer. A `holds` on it while the
// work has a matching file is refused at submit — the work as the run left it, listed at submit,
// not the snapshot taken before the run — with the files named; the doer's own `fileChanges`
// adjust the listing; once the file is gone the same payload is accepted and its row stamped
// `checked`.

import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { SubmitRejection } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { SessionToolDefinition } from '../../../src/agent-execution/core/ports/session-tools.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/contract.js';
import type { DeveloperGateContext } from '../../../src/change-requests/core/activities/developer/gate.js';
import { nullFileChangesPayload } from '../../../src/change-requests/core/activities/developer/null-payload.js';
import type { SubmitFileChangesInput } from '../../../src/change-requests/core/activities/developer/schema.js';
import {
  gateSubmit,
  outputOf,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { compileDocumentIndex } from '../../../src/governance/core/document-driven-governance/compile.js';
import type { DocumentProfile } from '../../../src/governance/core/document-driven-governance/profile.js';
import type { VerifiedDocumentConformance } from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const FIXTURE_DOCUMENT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../fixtures/document-checks/_rogo/rules/no-merge-leftovers.md',
);

let worktree: string;

beforeEach(async () => {
  registerDecisionMemory(new FakeDecisionMemory());
  worktree = await mkdtemp(path.join(tmpdir(), 'rogo-document-checks-'));
  await mkdir(path.join(worktree, '_rogo', 'rules'), { recursive: true });
  await mkdir(path.join(worktree, 'src'));
  await copyFile(FIXTURE_DOCUMENT, path.join(worktree, '_rogo', 'rules', 'no-merge-leftovers.md'));
  await writeFile(path.join(worktree, 'src', 'change.ts'), 'export const change = 1;\n');
  await writeFile(path.join(worktree, 'src', 'change.spec.ts'), "it('changes', () => {});\n");
});

afterEach(async () => {
  resetDecisionMemory();
  await rm(worktree, { recursive: true, force: true });
});

// The document as the developer is delivered it: compiled off the worktree.
async function deliveredProfile(): Promise<DocumentProfile> {
  const index = await compileDocumentIndex(worktree);
  expect(index.warnings).toEqual([]);
  return {
    schemaVersion: 1,
    profileDigest: 'p',
    warnings: [],
    rowsOwed: true,
    entries: index.documents.map((document) => ({ ...document, matchedBy: ['developer'] })),
  };
}

function acceptingTool(name: string): SessionToolDefinition {
  return {
    name,
    description: '',
    inputSchema: {},
    handler: () => Promise.resolve({ submitted: true }),
  };
}

const HOLDS = {
  ...nullFileChangesPayload('minimal'),
  documentConformance: [{ documentId: 'rule.no-merge-leftovers', status: 'holds' }],
};

// The developer's submit tool, its gate context — and its snapshot — taken before the run.
async function developerSubmit() {
  const ctx = await developerContract.buildGateContext({
    worktreePath: worktree,
    crDocsDir: path.join(worktree, '_rogo/change-requests/CR-7-dev'),
    activityRecordId: 'record-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    persister: new FakeArtifactPersister(createInMemoryStore()),
    priorOutputs: {},
    stepParameters: {},
    documentProfile: await deliveredProfile(),
  });
  const rejections: { rejection: SubmitRejection; reason: string }[] = [];
  const accepted: DeveloperGateContext[] = [];
  const tool = gateSubmit(
    acceptingTool(developerContract.submitTool),
    developerContract,
    ctx,
    (rejection, reason) => {
      rejections.push({ rejection, reason });
      return Promise.resolve();
    },
    undefined,
    {
      worktreeRoot: worktree,
      recordedScripts: () => [],
      onAccepted: (judged) => accepted.push(judged),
    },
  );
  return { tool, rejections, accepted };
}

describe('a document’s glob_absent check at the developer’s submit', () => {
  it('refuses the holds while the work has a match, and accepts it once the file is gone', async () => {
    const { tool, rejections, accepted } = await developerSubmit();

    // The run leaves a conflict backup behind — after the snapshot was taken.
    await writeFile(path.join(worktree, 'src', 'change.ts.orig'), 'export const change = 0;\n');
    await expect(tool.handler(HOLDS, {} as never)).rejects.toThrow('src/change.ts.orig');
    expect(rejections.map((entry) => entry.rejection.codes)).toEqual([['document_check_failed']]);
    expect(rejections[0]?.rejection.obligationIds).toEqual(['rule.no-merge-leftovers#1']);
    expect(rejections[0]?.reason).toContain(
      'its check asks that no file match `*.orig`, and 1 file of the work do: src/change.ts.orig',
    );

    // The file gone, the same payload passes, its row stamped checked.
    await rm(path.join(worktree, 'src', 'change.ts.orig'));
    await expect(tool.handler(HOLDS, {} as never)).resolves.toEqual({ submitted: true });
    expect(rejections).toHaveLength(1);
    const judged = accepted.at(-1);
    if (judged === undefined) throw new Error('nothing accepted');
    expect(judged.documents?.codeExists).toBe(true);
    const output = outputOf(developerContract, HOLDS as SubmitFileChangesInput, judged);
    const rows = output.documentConformance as VerifiedDocumentConformance[] | undefined;
    expect(rows?.map((row) => [row.documentId, row.verified])).toEqual([
      ['rule.no-merge-leftovers', 'checked'],
    ]);
  });

  it('the work as the payload leaves it: a file the report deletes is out of the listing', async () => {
    // A backup that was in the base, before the run.
    await writeFile(path.join(worktree, 'old.orig'), 'stale\n');
    const { tool, rejections } = await developerSubmit();
    await expect(tool.handler(HOLDS, {} as never)).rejects.toThrow('old.orig');
    const deleting = {
      ...HOLDS,
      fileChanges: [
        ...HOLDS.fileChanges,
        { filePath: 'old.orig', operation: 'delete', isTest: false, summary: ['A stale backup.'] },
      ],
    };
    await expect(tool.handler(deleting, {} as never)).resolves.toEqual({ submitted: true });
    expect(rejections.map((entry) => entry.rejection.codes)).toEqual([['document_check_failed']]);
  });
});
