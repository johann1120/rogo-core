import { describe, expect, it } from 'vitest';
import {
  CHECK_FINGERPRINT_EXCLUSION,
  deliveryArtifactPaths,
} from '../../../src/change-requests/core/domain/check-fingerprint.js';
import {
  DELIVERY_TREE_EXCLUSION,
  deliveryOnlyPaths,
} from '../../../src/change-requests/core/domain/delivery-only-paths.js';
import { isPipelineRecord } from '../../../src/change-requests/core/domain/pipelineRecords.js';
import { isReviewableChange } from '../../../src/change-requests/core/domain/worktree-path-policy.js';
import { gateNowOf } from '../../../src/change-requests/core/gate-history/now.js';
import type { ProducedDocumentRevisionMetadata } from '../../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import {
  type ExportProvenanceDeps,
  exportProvenanceOf,
} from '../../../src/change-requests/core/review-protocol/export-provenance.js';
import { sha256 } from '../../../src/shared/core/domain/content-digest.js';

const DECISION = '_rogo/decisions/dm-23-readme-only.md';
const CONTENT = 'The exact exported decision\n';
const DOCS = '_rogo/change-requests/CR-23-readme';

function revision(sequence = 1, content = CONTENT): ProducedDocumentRevisionMetadata {
  return {
    id: `revision-${String(sequence)}`,
    changeRequestId: 'cr-23',
    activityRecordId: 'designer-1',
    path: DECISION,
    contentHash: sha256(content),
    createdAt: new Date('2026-11-13T00:00:00Z'),
    writeIntentId: null,
    sequence,
  };
}

function sources(
  metadata: ProducedDocumentRevisionMetadata[],
  content: string | null,
): ExportProvenanceDeps {
  return {
    revisions: () => Promise.resolve(metadata),
    repositoryId: () => Promise.resolve('repo-1'),
    read: () => Promise.resolve(content),
  };
}

describe('purpose-specific changed-path policy', () => {
  it.each([
    'README.md',
    '_rogo/standards/solid.md',
    '_rogo/architecture/run.md',
    '_rogo/functional-area-list.yaml',
    'apps/api/_rogo/policy.yaml',
    DECISION,
    '_rogo/change-requests/authored.md',
  ])('keeps authored or unproven %s reviewable', (file) => {
    expect(isReviewableChange(file)).toBe(true);
    expect(isPipelineRecord(file)).toBe(false);
  });

  it('recognizes CR exports and only explicitly proven decision exports', () => {
    const proof = { exportedPaths: [DECISION] };
    expect(isReviewableChange(`${DOCS}/steps/design/cycle-1/output.md`)).toBe(false);
    expect(isReviewableChange('_adf/change-requests/CR-1-x/plan.yaml')).toBe(false);
    expect(isReviewableChange(DECISION, proof)).toBe(false);
    expect(isPipelineRecord(DECISION, proof)).toBe(true);
    expect(isReviewableChange('_rogo/decisions/authored.md', proof)).toBe(true);
  });

  it('shows authored governance in the actual git brief and omits proven export writes', () => {
    const paths = [
      'README.md',
      '_rogo/architecture/run.md',
      DECISION,
      `${DOCS}/steps/review/cycle-1/output.md`,
    ];
    const rows = paths.map((file) => ({
      path: file,
      op: 'M' as const,
      additions: 1,
      deletions: 0,
    }));
    const now = gateNowOf(rows, DOCS, { exportedPaths: [DECISION] });
    expect(now.files.map((file) => file.path)).toEqual(['README.md', '_rogo/architecture/run.md']);
    expect(now.agentEditedRecords).toEqual([]);
  });

  it('versions delivery exclusions and leaves the whole CR docs folder out of verification', () => {
    const input = {
      worktreePath: '/wt',
      crDocsDir: `/wt/${DOCS}`,
      provenance: { exportedPaths: [DECISION] },
    };
    expect(deliveryOnlyPaths(input)).toEqual([DOCS, '.env', DECISION]);
    expect(DELIVERY_TREE_EXCLUSION).toBe('cr-docs-folder+checks-env+proven-exports@2');
    expect(deliveryArtifactPaths('/wt', `/wt/${DOCS}`)).toEqual([DOCS]);
    expect(CHECK_FINGERPRINT_EXCLUSION).toBe('delivery-artifacts@2');
  });
});

describe('exporter provenance', () => {
  it('exempts a decision only when its current bytes match the newest retained export', async () => {
    const proof = await exportProvenanceOf(
      { changeRequestId: 'cr-23' },
      sources([revision()], CONTENT),
    );
    expect(proof.exportedPaths).toEqual([DECISION]);
    expect(isReviewableChange(DECISION, proof)).toBe(false);
  });

  it('does not exempt a manual edit, missing file or older exported revision', async () => {
    for (const content of ['Authored change\n', null, CONTENT]) {
      const proof = await exportProvenanceOf(
        { changeRequestId: 'cr-23' },
        sources([revision(2, 'New authoritative bytes\n'), revision()], content),
      );
      expect(proof.exportedPaths).toEqual([]);
    }
  });

  it('never treats an authored governance file as a generated decision based on its stored path alone', async () => {
    const proof = await exportProvenanceOf(
      { changeRequestId: 'cr-23' },
      sources([{ ...revision(), path: '_rogo/architecture/run.md' }], CONTENT),
    );
    expect(proof.exportedPaths).toEqual([]);
  });

  it('keeps unknown provenance reviewable without fabricating an exemption', async () => {
    const proof = await exportProvenanceOf(
      { changeRequestId: 'cr-23' },
      {
        ...sources([], CONTENT),
        revisions: () => Promise.reject(new Error('retained revisions unavailable')),
      },
    );
    expect(isReviewableChange(DECISION, proof)).toBe(true);
  });
});
