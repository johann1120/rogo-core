import type { LandedCommit } from '@rogo/api-schemas';
import type { ChangeRequestGateway } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { JudgeInput } from '../design-currency/judge.js';
import type { DispatchChangeRequest } from '../facts/facts.js';
import type { ISelectedEvidenceDocuments } from '../ports/OverlapSources.port.js';

const ROGO = Viewer.rogo('the dispatcher judges every customer queue');

export class ImpactEvidenceService {
  constructor(
    private readonly selected: ISelectedEvidenceDocuments,
    private readonly gateway: Pick<ChangeRequestGateway, 'summaries' | 'briefs'>,
  ) {}
  async read(
    cr: DispatchChangeRequest,
    landed: readonly LandedCommit[],
    signal: AbortSignal,
  ): Promise<Pick<JudgeInput, 'brief' | 'documents' | 'merged'> | null> {
    if (cr.overlapSources == null) return null;
    const documents = await this.selected.read(cr.ref.id, cr.overlapSources, { signal });
    if (documents === null) return null;
    signal.throwIfAborted();
    const ids = [...new Set(landed.flatMap((commit) => commit.changeRequest?.id ?? []))];
    const [briefs, summaries] = await Promise.all([
      this.gateway.briefs(ids, ROGO),
      this.gateway.summaries(ids, ROGO),
    ]);
    signal.throwIfAborted();
    return {
      brief: documents
        .filter((doc) => doc.provenance.kind === 'brief')
        .map((doc) => doc.content)
        .join('\n\n'),
      documents: documents.filter((doc) => doc.provenance.kind !== 'brief'),
      merged: new Map(
        summaries.map((summary) => [
          summary.id,
          { title: summary.title, brief: briefs.get(summary.id)?.requirements ?? '' },
        ]),
      ),
    };
  }
}
