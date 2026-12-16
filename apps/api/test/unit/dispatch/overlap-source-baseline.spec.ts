// Expanded migration baseline: preserve unknown evidence and committed-source semantics.
import { describe, expect, it, vi } from 'vitest';
import { NO_DESIGN } from '../../../src/change-requests/core/pipeline/in-flight/areas.js';
import { overlapIdentityOf } from '../../../src/change-requests/core/pipeline/in-flight/overlap-identity.js';
import { selectOverlapSources } from '../../../src/change-requests/core/pipeline/in-flight/overlap-sources.js';
import { SelectedEvidenceDocuments } from '../../../src/change-requests/core/pipeline/in-flight/SelectedEvidenceDocuments.js';
import { GitOverlapEvidence } from '../../../src/dispatch/infrastructure/git/GitOverlapEvidence.js';
import { canonicalJson, sha256 } from '../../../src/shared/core/domain/content-digest.js';
import { dcr, NOW } from '../../_helpers/dispatch.js';

describe('overlap source preservation baseline', () => {
  it('does no Git or document work when the committed identity is unavailable', async () => {
    const treeEvidence = vi.fn();
    const pathChurn = vi.fn();
    const readFilesAtSha = vi.fn();
    const revision = vi.fn();
    expect(
      await new GitOverlapEvidence(
        { treeEvidence, pathChurn, readFilesAtSha },
        new SelectedEvidenceDocuments({ revision }),
      ).of(dcr(1), NOW),
    ).toBeNull();
    for (const call of [treeEvidence, pathChurn, readFilesAtSha, revision])
      expect(call).not.toHaveBeenCalled();
  });

  it('keeps absent code distinct from an empty diff and keeps complete selected bytes', async () => {
    const treeEvidence = vi.fn();
    const pathChurn = vi.fn();
    const content = 'full evidence\n'.repeat(100_000);
    const cr = dcr(1);
    const identity = overlapIdentityOf(cr.ref.id, NO_DESIGN, [], null);
    const read = await new GitOverlapEvidence(
      { treeEvidence, pathChurn, readFilesAtSha: vi.fn() },
      new SelectedEvidenceDocuments({
        revision: () =>
          Promise.resolve({
            id: 'selected',
            contentHash: sha256(content),
            sequence: 1,
            writeIntentId: null,
            changeRequestId: cr.ref.id,
            activityRecordId: null,
            path: 'requirements.md',
            content,
            createdAt: NOW,
          }),
      }),
    ).of(
      {
        ...cr,
        overlapIdentity: identity,
        overlapSources: {
          version: 'selected',
          brief: null,
          accepted: [],
          documents: [
            {
              id: 'selected',
              path: 'requirements.md',
              contentHash: sha256(content),
              sourceContentHash: sha256(content),
              activityRecordId: null,
              sequence: 1,
              kind: 'delivery',
            },
          ],
        },
      },
      NOW,
    );
    expect(read).toMatchObject({ diff: null, changes: [], churn: [], documents: [{ content }] });
    expect(treeEvidence).not.toHaveBeenCalled();
    expect(pathChurn).not.toHaveBeenCalled();
  });

  it('serves whole accepted structured output when the producer declared no rendered document', async () => {
    const output = {
      payload: { plan: 'Complete accepted plan\n'.repeat(60_000) },
      delivered: { documents: [] },
    };
    const sources = selectOverlapSources({
      brief: null,
      revisions: [],
      intakeRecordIds: [],
      deliveries: [{ recordId: 'accepted-planner', activityType: 'release_planner', output }],
    });
    if (sources === null) throw new Error('Missing selected planner');
    const cr = dcr(1);
    const identity = overlapIdentityOf(cr.ref.id, NO_DESIGN, [], null, { generation: 0, sources });
    const revision = vi.fn();
    const delivery = vi.fn(() => Promise.resolve(output));
    const adapter = new GitOverlapEvidence(
      { treeEvidence: vi.fn(), pathChurn: vi.fn(), readFilesAtSha: vi.fn() },
      new SelectedEvidenceDocuments({ revision }, { brief: () => Promise.resolve(null), delivery }),
    );
    const selected = { ...cr, overlapIdentity: identity, overlapSources: sources };
    const read = await adapter.of(selected, NOW);
    expect(read?.documents[0]?.content).toBe(canonicalJson(output));
    expect(read?.documents[0]?.content.length).toBeGreaterThan(1_048_576);
    expect(read?.documents[0]?.provenance).toMatchObject({
      kind: 'accepted_output',
      id: 'accepted-planner',
    });
    expect(delivery).toHaveBeenCalledWith(cr.ref.id, 'accepted-planner');
    expect(revision).not.toHaveBeenCalled();
    delivery.mockResolvedValue({ ...output, payload: { plan: 'unaccepted replacement' } });
    expect(await adapter.of(selected, NOW)).toBeNull();
  });

  it('ignores irrelevant progress and fences a branch head from an older run or phase', () => {
    const first = overlapIdentityOf('cr', NO_DESIGN, [{ commitSha: 'phase' }], 'base', {
      currentRunId: 'current',
      generation: 2,
    });
    expect(
      overlapIdentityOf('cr', NO_DESIGN, [{ commitSha: 'phase' }], 'base', {
        currentRunId: 'current',
        generation: 2,
        branchHead: {
          generation: 1,
          runId: 'old',
          headSha: 'stale',
          baseSha: 'old-base',
          afterPhaseCommitSha: 'phase',
          at: NOW.toISOString(),
        },
      }),
    ).toEqual(first);
  });
});
