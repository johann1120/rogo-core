import type { PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import { CrDocumentRetention } from '../../../src/change-requests/core/deliverables/retention.js';
import {
  registerCrDocumentRetention,
  resetCrDocumentRetention,
} from '../../../src/change-requests/core/ports/CrDocumentRetention.port.js';
import { PrismaArtifactPersister } from '../../../src/change-requests/infrastructure/data/prisma/PrismaArtifactPersister.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakeProducedDocumentRepository } from '../../../src/shared/core/ports/__fakes__/FakeProducedDocumentRepository.js';
import { FakeWorkspace } from '../../../src/shared/core/ports/__fakes__/FakeWorkspace.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { folderExportOver } from '../../_helpers/folder-export.js';

const docsDir = '_rogo/change-requests/CR-1-retention';
const worktreePath = '/fake/worktree';
const target = { changeRequestId: 'cr-1', worktreePath, crDocsDir: `${worktreePath}/${docsDir}` };
const canonical = `${docsDir}/design/design.md`;
const key = 'default-cr-2--solution_architect';
const result: AgentResult = {
  status: 'success',
  artifacts: [],
  outputData: { shape: 'system_result', summary: 'Exact report', evidence: ['one', 'two'] },
};
function fixture() {
  const store = createInMemoryStore();
  const documents = new FakeProducedDocumentRepository(store);
  const git = new FakeGitService(store);
  registerCrDocumentRetention(
    new CrDocumentRetention({
      folder: folderExportOver({
        memory: store,
        documents,
        workspace: new FakeWorkspace(git),
        git,
      }),
      git,
      documents,
      changeRequests: { findById: () => Promise.resolve(null) },
    }),
  );
  return {
    store,
    documents,
    git,
    real: new PrismaArtifactPersister({} as PrismaClient),
    fake: new FakeArtifactPersister(store),
  };
}

afterEach(() => {
  resetCrDocumentRetention();
});
for (const adapter of ['real', 'fake'] as const) {
  describe(`artifact retention — ${adapter}`, () => {
    let f: ReturnType<typeof fixture>;
    beforeEach(() => {
      f = fixture();
    });
    it('keeps full content over 256 KiB, canonical and distinct cycle copies after worktree removal', async () => {
      const content = 'λ'.repeat(200_000);
      await (adapter === 'real' ? f.real : f.fake).persistArtifacts(
        'record-1',
        `${key}/cycle-1`,
        null,
        target,
        { ...result, artifacts: [{ artifactType: 'document', relativePath: canonical, content }] },
      );
      await (adapter === 'real' ? f.real : f.fake).writeArtifact(
        'record-2',
        `${key}/cycle-2`,
        null,
        target,
        { artifactType: 'document', relativePath: canonical, content: 'revised' },
      );
      f.store.worktreesByPath.clear();
      expect((await f.documents.latest('cr-1', canonical))?.content).toBe('revised');
      expect(
        (await f.documents.latest('cr-1', `${docsDir}/steps/${key}/cycle-1/design.md`))?.content,
      ).toBe(content);
      expect(
        (await f.documents.latest('cr-1', `${docsDir}/steps/${key}/cycle-2/design.md`))?.content,
      ).toBe('revised');
      expect(await f.documents.underPath('cr-1', `${docsDir}/steps/`)).toHaveLength(2);
    });
    it('retains output.md with summary and exact full JSON independently for each cycle', async () => {
      await (adapter === 'real' ? f.real : f.fake).persistStepOutput(
        'record-1',
        `${key}/cycle-1`,
        'solution_architect',
        target,
        result,
      );
      await (adapter === 'real' ? f.real : f.fake).persistStepOutput(
        'record-2',
        `${key}/cycle-2`,
        'solution_architect',
        target,
        { status: 'failed', artifacts: [], outputData: null, errorMessage: 'failed with evidence' },
      );
      const first = await f.documents.latest('cr-1', `${docsDir}/steps/${key}/cycle-1/output.md`);
      expect(first?.content).toBe(
        '# solution_architect — success\n\nExact report\n\n```json\n{\n  "shape": "system_result",\n  "summary": "Exact report",\n  "evidence": [\n    "one",\n    "two"\n  ]\n}\n```\n',
      );
      expect(first?.activityRecordId).toBe('record-1');
      expect(
        (await f.documents.latest('cr-1', `${docsDir}/steps/${key}/cycle-2/output.md`))?.content,
      ).toContain('failed with evidence');
    });
  });
}

describe('required artifact writes fail loudly', () => {
  // one-cr-store 9.3: the store first, then the export — a failed export fails the write, and
  // the revision the store kept is what every reader answers with.
  it('propagates a failed export after the store kept the revision', async () => {
    const f = fixture();
    vi.spyOn(f.git, 'writeFile').mockRejectedValueOnce(new Error('disk unavailable'));
    await expect(
      f.real.persistArtifacts('record-1', `${key}/cycle-1`, null, target, {
        ...result,
        artifacts: [{ artifactType: 'document', relativePath: canonical, content: 'required' }],
      }),
    ).rejects.toThrow('disk unavailable');
    expect((await f.documents.latest('cr-1', canonical))?.content).toBe('required');
  });
  it('propagates store failures on both artifact and output writes', async () => {
    const f = fixture();
    vi.spyOn(f.documents, 'save').mockRejectedValue(new Error('retention unavailable'));
    await expect(
      f.real.writeArtifact('record-1', `${key}/cycle-1`, null, target, {
        artifactType: 'document',
        relativePath: canonical,
        content: 'required',
      }),
    ).rejects.toThrow('retention unavailable');
    await expect(
      f.real.persistStepOutput('record-1', `${key}/cycle-1`, 'solution_architect', target, result),
    ).rejects.toThrow('retention unavailable');
  });
  it('a failed cycle copy fails delivery even after the canonical artifact was stored', async () => {
    const f = fixture();
    const save = f.documents.save.bind(f.documents);
    let calls = 0;
    vi.spyOn(f.documents, 'save').mockImplementation((...args) => {
      calls += 1;
      return calls === 2 ? Promise.reject(new Error('cycle copy failed')) : save(...args);
    });
    await expect(
      f.real.persistArtifacts('record-1', `${key}/cycle-1`, null, target, {
        ...result,
        artifacts: [{ artifactType: 'document', relativePath: canonical, content: 'required' }],
      }),
    ).rejects.toThrow('cycle copy failed');
    expect((await f.documents.latest('cr-1', canonical))?.content).toBe('required');
    expect(
      await f.documents.latest('cr-1', `${docsDir}/steps/${key}/cycle-1/design.md`),
    ).toBeNull();
  });
});
