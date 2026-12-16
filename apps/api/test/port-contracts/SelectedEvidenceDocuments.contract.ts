import { describe, expect, it } from 'vitest';
import type { ProducedDocumentRevision } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import type {
  ISelectedEvidenceDocuments,
  OverlapSources,
} from '../../src/dispatch/core/ports/OverlapSources.port.js';
import { canonicalJson, sha256 } from '../../src/shared/core/domain/content-digest.js';
export interface SelectedDocumentsHarness {
  reader: ISelectedEvidenceDocuments;
  revisions: Map<string, ProducedDocumentRevision>;
  briefs: Map<string, string>;
  deliveries: Map<string, Record<string, unknown>>;
}
const empty = (): OverlapSources => ({
  version: 'fixture',
  documents: [],
  brief: null,
  accepted: [],
});
export function selectedEvidenceDocumentsContract(
  name: string,
  setup: () => SelectedDocumentsHarness,
) {
  describe(`Selected evidence documents — ${name}`, () => {
    it('retains whole selected documents and exact accepted structured outputs', async () => {
      const h = setup();
      const content = 'complete source\n'.repeat(10_000);
      const output = { payload: { complete: content } };
      h.revisions.set('revision', {
        id: 'revision',
        changeRequestId: 'cr',
        activityRecordId: 'accepted',
        path: 'design.md',
        content,
        contentHash: sha256(content),
        sourceContentHash: sha256(content),
        writeIntentId: null,
        sequence: 1,
        createdAt: new Date(0),
      });
      h.deliveries.set('cr:accepted', output);
      const sources = {
        ...empty(),
        documents: [
          {
            id: 'revision',
            path: 'design.md',
            contentHash: sha256(content),
            sourceContentHash: sha256(content),
            activityRecordId: 'accepted',
            sequence: 1,
            kind: 'delivery' as const,
          },
        ],
        accepted: [
          {
            recordId: 'accepted',
            activityType: 'detailed_design',
            digest: sha256(canonicalJson(output)),
          },
        ],
      };
      const read = await h.reader.read('cr', sources);
      expect(read?.map((doc) => doc.content)).toEqual([content, canonicalJson(output)]);
      h.deliveries.set('cr:accepted', { payload: { unaccepted: true } });
      expect(await h.reader.read('cr', sources)).toBeNull();
      expect(await h.reader.read('foreign', sources)).toBeNull();
    });
    it('strips generated parallel context only from a brief with matching semantic metadata', async () => {
      const h = setup();
      const brief = '# Brief\n\nKeep receipts.';
      const content = `${brief}\n\n## Work being built alongside this change\n\nGenerated context.\n`;
      h.revisions.set('brief', {
        id: 'brief',
        changeRequestId: 'cr',
        activityRecordId: null,
        path: 'requirements.md',
        content,
        contentHash: sha256(content),
        sourceContentHash: sha256(brief),
        writeIntentId: null,
        sequence: 1,
        createdAt: new Date(0),
      });
      const sources = {
        ...empty(),
        documents: [
          {
            id: 'brief',
            path: 'requirements.md',
            contentHash: sha256(content),
            sourceContentHash: sha256(brief),
            activityRecordId: null,
            sequence: 1,
            kind: 'brief' as const,
          },
        ],
      };
      expect((await h.reader.read('cr', sources))?.[0]?.content).toBe(brief);
      const selected = sources.documents.at(0);
      if (selected === undefined) throw new Error('Missing brief fixture');
      selected.sourceContentHash = 'stale';
      expect(await h.reader.read('cr', sources)).toBeNull();
    });
    it('refuses missing selected bytes and never replaces them with another document', async () => {
      const h = setup();
      h.briefs.set('cr', 'different brief');
      const sources = { ...empty(), brief: { contentHash: sha256('selected brief') } };
      expect(await h.reader.read('cr', sources)).toBeNull();
      expect(await h.reader.read('cr', empty())).toEqual([]);
    });
    it('cancels before reading selected content', async () => {
      const h = setup();
      const abort = new AbortController();
      abort.abort(new Error('cancelled'));
      await expect(h.reader.read('cr', empty(), { signal: abort.signal })).rejects.toThrow(
        'cancelled',
      );
    });
  });
}
