import { describe, expect, it } from 'vitest';

import { selectOverlapSources } from '../../../src/change-requests/core/pipeline/in-flight/overlap-sources.js';
import type { ProjectedProducerDelivery } from '../../../src/change-requests/core/pipeline/in-flight/projected-designs.js';
import type { ProducedDocumentRevisionMetadata } from '../../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';

const docs = '_rogo/change-requests/CR-1-example';
const briefPath = `${docs}/requirements.md`;
const designPath = `${docs}/design/design.md`;

function revision(
  id: string,
  path: string,
  activityRecordId: string | null,
  sequence: number,
  sourceContentHash: string | null = `semantic-${id}`,
): ProducedDocumentRevisionMetadata {
  return {
    id,
    changeRequestId: 'cr',
    path,
    activityRecordId,
    sequence,
    contentHash: `bytes-${id}`,
    sourceContentHash,
    writeIntentId: null,
    createdAt: new Date('2026-11-12T12:00:00.000Z'),
  };
}

function fixture() {
  const deliveries: ProjectedProducerDelivery[] = [
    {
      recordId: 'accepted',
      activityType: 'detailed_design',
      output: { payload: { design: 'accepted' }, documents: [designPath] },
    },
  ];
  return {
    brief: 'Original request',
    deliveries,
    revisions: [
      revision('brief-original', briefPath, null, 1, 'brief-semantic'),
      revision('design-original', designPath, 'accepted', 2),
    ],
    intakeRecordIds: ['intake'],
  };
}

describe('immutable overlap source selection', () => {
  it('selects exact accepted record-owned revisions despite newer output at the same path', () => {
    const f = fixture();
    f.revisions.push(revision('newer-unaccepted', designPath, 'unaccepted', 3));
    const selected = selectOverlapSources(f);
    expect(selected?.documents.map((row) => row.id).toSorted()).toEqual([
      'brief-original',
      'design-original',
    ]);
    expect(selected?.accepted.map((row) => row.recordId)).toEqual(['accepted']);
  });

  it('keeps the earliest representative of the same brief after derived-context refreshes', () => {
    const f = fixture();
    const baseline = selectOverlapSources(f);
    f.revisions.push(revision('parallel-refresh', briefPath, null, 3, 'brief-semantic'));
    expect(selectOverlapSources(f)).toEqual(baseline);
  });

  it('selects a new semantic brief and changes identity after a person edits the request', () => {
    const f = fixture();
    const baseline = selectOverlapSources(f);
    f.revisions.push(revision('brief-edited', briefPath, null, 3, 'edited-semantic'));
    const selected = selectOverlapSources(f);
    expect(selected?.version).not.toBe(baseline?.version);
    expect(selected?.documents.find((row) => row.kind === 'brief')?.id).toBe('brief-edited');
  });

  it('recognizes intake-owned briefs while excluding unrelated producer requirements', () => {
    const f = fixture();
    f.revisions = [
      revision('intake-brief', briefPath, 'intake', 1, 'brief-semantic'),
      revision('design-original', designPath, 'accepted', 2),
      revision('producer-requirements', briefPath, 'unaccepted', 3),
    ];
    expect(selectOverlapSources(f)?.documents.find((row) => row.kind === 'brief')?.id).toBe(
      'intake-brief',
    );
  });

  it('refuses a legacy latest brief whose semantic hash has not been backfilled', () => {
    const f = fixture();
    f.revisions.push(revision('legacy-brief', briefPath, null, 3, null));
    expect(selectOverlapSources(f)).toBeNull();
  });

  it('refuses a selected document missing its exact owner revision', () => {
    const f = fixture();
    f.revisions = [revision('wrong-owner', designPath, 'unaccepted', 1)];
    expect(selectOverlapSources(f)).toBeNull();
  });

  it('uses the last retained revision of an accepted record without reading document bytes', () => {
    const f = fixture();
    f.revisions.push(revision('design-revised', designPath, 'accepted', 3));
    expect(selectOverlapSources(f)?.documents.find((row) => row.kind === 'delivery')?.id).toBe(
      'design-revised',
    );
  });

  it('changes identity for a document-only revision even when accepted output is unchanged', () => {
    const f = fixture();
    const baseline = selectOverlapSources(f);
    f.revisions.push(revision('design-revised', designPath, 'accepted', 3));
    const selected = selectOverlapSources(f);
    expect(selected?.accepted).toEqual(baseline?.accepted);
    expect(selected?.version).not.toBe(baseline?.version);
  });

  it('ignores irrelevant document progress and revision timestamps', () => {
    const f = fixture();
    const baseline = selectOverlapSources(f);
    f.revisions = f.revisions.map((row) => ({
      ...row,
      createdAt: new Date('2026-11-12T18:00:00.000Z'),
    }));
    f.revisions.push(revision('progress', `${docs}/implementation/progress.md`, null, 3));
    expect(selectOverlapSources(f)).toEqual(baseline);
  });

  it('uses the original brief when there is no retained requirements revision', () => {
    const f = fixture();
    f.revisions = f.revisions.filter((row) => row.path !== briefPath);
    const before = selectOverlapSources(f);
    expect(before?.brief?.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(selectOverlapSources({ ...f, brief: 'A different request' })?.version).not.toBe(
      before?.version,
    );
    expect(selectOverlapSources({ ...f, brief: null })?.brief).toBeNull();
  });

  it('publishes metadata and digests without document or output bodies', () => {
    const selected = selectOverlapSources(fixture());
    expect(selected).not.toBeNull();
    for (const row of selected?.documents ?? []) {
      expect(row).not.toHaveProperty('content');
      expect(row).not.toHaveProperty('output');
    }
    expect(selected?.accepted[0]).not.toHaveProperty('output');
    expect(JSON.stringify(selected)).not.toContain('Original request');
  });
});
