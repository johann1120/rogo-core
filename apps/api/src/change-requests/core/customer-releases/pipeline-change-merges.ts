import type { ChangeRequestFacts, PipelineFactsReader } from '../pipeline/in-flight/facts.js';
import type { ChangeMerge, ChangeMerges } from '../ports/ChangeMerges.port.js';
import type { CrStateProjection, ICrStateReader } from '../ports/CrStateReader.port.js';

export interface PipelineChangeMergesDeps {
  facts: Pick<PipelineFactsReader, 'byIds'>;
  states: () => Pick<ICrStateReader, 'readMany'>;
}

function recordedMerge(cr: ChangeRequestFacts, projection: CrStateProjection | undefined) {
  const ref = projection?.state.delivery.mergeRecordRef ?? null;
  if (ref === null) return null;
  const sha = cr.records.find((record) => record.id === ref.id)?.outputData?.['mergeSha'];
  return typeof sha === 'string' && sha !== '' ? sha : null;
}

export class PipelineChangeMerges implements ChangeMerges {
  constructor(private readonly deps: PipelineChangeMergesDeps) {}

  async mergesOf(changeRequestIds: readonly string[]): Promise<Map<string, ChangeMerge>> {
    const facts = await this.deps.facts.byIds([...changeRequestIds]);
    const unread = facts.filter((cr) => cr.projection === undefined).map((cr) => cr.id);
    const read = unread.length > 0 ? await this.deps.states().readMany(unread) : [];
    const projections = new Map(read.map((projection) => [projection.state.crId, projection]));
    return new Map(
      facts.map((cr) => [
        cr.id,
        {
          repositoryId: cr.repositoryId,
          mergeSha: cr.hostMerge?.sha ?? recordedMerge(cr, cr.projection ?? projections.get(cr.id)),
        },
      ]),
    );
  }
}
