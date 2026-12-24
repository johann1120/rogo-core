import {
  type FindingResponse,
  findingRevisionShape,
  treeFindingResponsesField,
} from '@rogo/api-schemas';
import { z } from 'zod';
import { reviseOf } from '../review-protocol/revise-base.js';
import type { ContractScenario, StructuredContract } from './contract.js';
import { reviseVariantOf } from './revise-merge.js';

function cannedAnswers(ctx: unknown, envelope: Record<string, unknown> | null) {
  const revise = reviseOf(ctx);
  if (revise === undefined) return null;
  const fixes = findingRevisionShape.fixes.parse(envelope?.['fixes']);
  const responses = revise.failedList.flatMap((entry): FindingResponse[] => {
    if (entry.source !== 'reviewer' || entry.origin === undefined) return [];
    const id = entry.origin.id;
    const parts = fixes.filter((row) => row.entries.includes(id)).map((row) => row.part);
    return parts.length === 0
      ? [
          {
            id,
            status: 'blocked',
            parts: [],
            proof:
              'The hermetic author cannot edit the referenced part and needs an editable dependency.',
          },
        ]
      : [
          {
            id,
            status: 'fixed',
            parts,
            proof: `The revised ${parts.join(', ')} addresses: ${entry.toHold ?? entry.reason}`,
          },
        ];
  });
  return {
    base: { recordId: revise.baseRecordId, digest: revise.baseDigest },
    edits: [],
    ...envelope,
    responses,
  };
}

export function findingRevisionContract(contract: StructuredContract): StructuredContract {
  if (contract.revise === undefined) return contract;
  const legacy = contract.advertisedSchema;
  if (!(legacy instanceof z.ZodObject))
    throw new Error('Finding revision requires an edit envelope');
  const answering = {
    ...contract,
    nullRevise: (scenario: ContractScenario, ctx: unknown) =>
      cannedAnswers(ctx, contract.nullRevise?.(scenario, ctx) ?? null),
  };
  const adapter = contract.reviewProtocol;
  return adapter?.side === 'doer' && adapter.workFromTree === true
    ? reviseVariantOf(
        answering,
        legacy.extend({ responses: treeFindingResponsesField }),
        'Answer every open finding in `responses`: fixed, disputed or blocked. Your work is read from the work tree — send no file list.',
      )
    : reviseVariantOf(
        answering,
        legacy.extend(findingRevisionShape),
        'Answer every open finding in responses. A dispute or blocker can have no edits.',
      );
}
