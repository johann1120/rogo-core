import {
  type DocumentResolveParams,
  resolveDocumentsForActivity,
} from '../../../../governance/core/document-driven-governance/resolve.js';
import { activityTypeDefinition } from '../../activities/activity-types.js';
import {
  contractAnswersObligations,
  contractAttestsCode,
  contractAttestsObligations,
} from '../../structured-contract/registry.js';

function resolveForContract(params: DocumentResolveParams, contract: string | null) {
  return resolveDocumentsForActivity({
    ...params,
    attestsUpstream: contractAttestsObligations(contract),
    attestsCode: contractAttestsCode(contract),
    filesConformance: contractAnswersObligations(contract),
  });
}

export async function documentsForRun(
  params: DocumentResolveParams,
  contract: string | null,
  producerType?: string,
) {
  const documents = await resolveForContract(params, contract);
  if (!producerType) return { documents };
  const producer = activityTypeDefinition(producerType);
  if (!producer?.structuredContract) throw new Error('Missing producer contract');
  const requirement = producer.contextRequirements.find((item) => item.kind === 'documents');
  if (!requirement) return { documents, revisionDocuments: null };
  const source = { ...params };
  delete source.audit;
  const revisionDocuments = await resolveForContract(
    { ...source, activityType: producerType, mode: requirement.mode },
    producer.structuredContract,
  );
  if (!revisionDocuments) throw new Error('Missing producer document profile');
  return { documents, revisionDocuments };
}
