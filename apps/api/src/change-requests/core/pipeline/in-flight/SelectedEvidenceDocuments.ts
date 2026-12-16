// The CR-owned canonical source reader validates selected revisions and accepted outputs once.
import type {
  IOverlapSourceContentReader,
  ISelectedEvidenceDocuments,
  OverlapSources,
  SelectedEvidenceDocument,
} from '../../../../dispatch/core/ports/OverlapSources.port.js';
import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';
import { requirementsBrief } from '../../deliverables/requirements-brief.js';
import type { IProducedDocumentRepository } from '../../ports/ProducedDocumentRepository.port.js';

export class SelectedEvidenceDocuments implements ISelectedEvidenceDocuments {
  constructor(
    private readonly documents: Pick<IProducedDocumentRepository, 'revision'>,
    private readonly sourceContent?: IOverlapSourceContentReader,
  ) {}
  async read(
    crId: string,
    sources: OverlapSources,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly SelectedEvidenceDocument[] | null> {
    options.signal?.throwIfAborted();
    const documents: SelectedEvidenceDocument[] = [];
    for (const source of sources.documents) {
      options.signal?.throwIfAborted();
      const revision = await this.documents.revision(crId, source.id);
      if (
        revision?.path !== source.path ||
        revision.contentHash !== source.contentHash ||
        sha256(revision.content) !== source.contentHash
      )
        return null;
      const content =
        source.kind === 'brief' ? requirementsBrief(revision.content) : revision.content;
      if (sha256(content) !== source.sourceContentHash) return null;
      documents.push({ path: source.path, content, provenance: source });
    }
    if (sources.brief !== null) {
      options.signal?.throwIfAborted();
      const content = await this.sourceContent?.brief(crId);
      if (content == null || sha256(content) !== sources.brief.contentHash) return null;
      documents.push({
        path: 'original-brief',
        content,
        provenance: {
          kind: 'brief' as const,
          id: sources.brief.contentHash,
          path: 'original-brief',
          contentHash: sources.brief.contentHash,
          sourceContentHash: sources.brief.contentHash,
          activityRecordId: null,
          sequence: 0,
        },
      });
    }
    const accepted = await this.loadAcceptedOutputs(crId, sources.accepted, options);
    return accepted === null ? null : [...documents, ...accepted];
  }

  private async loadAcceptedOutputs(
    crId: string,
    acceptedSources: OverlapSources['accepted'],
    options: { readonly signal?: AbortSignal },
  ): Promise<readonly SelectedEvidenceDocument[] | null> {
    const documents: SelectedEvidenceDocument[] = [];
    for (const accepted of acceptedSources) {
      options.signal?.throwIfAborted();
      const output = await this.sourceContent?.delivery(crId, accepted.recordId);
      if (output == null) return null;
      const content = canonicalJson(output);
      if (sha256(content) !== accepted.digest) return null;
      const path = `accepted/${accepted.activityType}/${accepted.recordId}.json`;
      documents.push({
        path,
        content,
        provenance: {
          id: accepted.recordId,
          path,
          kind: 'accepted_output',
          activityRecordId: accepted.recordId,
          contentHash: accepted.digest,
          sourceContentHash: accepted.digest,
          sequence: 0,
        },
      });
    }
    return documents;
  }
}
