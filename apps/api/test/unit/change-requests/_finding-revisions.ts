import { findingRevisionShape } from '@rogo/api-schemas';
import { expect } from 'vitest';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { findingOrigin } from '../../../src/change-requests/core/review-protocol/finding-projection.js';
import { reviseScopeFindings } from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import { contractForRun } from '../../../src/change-requests/core/structured-contract/for-run.js';
import { mergeRevise } from '../../../src/change-requests/core/structured-contract/revise-merge.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';

export async function revisionCase(
  id: string,
  basePayload: unknown,
  entry: FailedEntry | undefined,
  count: number,
) {
  if (entry?.source !== 'reviewer') throw new Error('Expected a reviewer finding.');
  const failedList = Array.from({ length: count }, (_, i) => {
    const findingId = `c${String(i)}`;
    return { ...entry, findingId, origin: findingOrigin('record-review', findingId) };
  });
  const revise = {
    baseRecordId: entry.deliveryRecordId ?? 'base',
    baseDigest: payloadDigest(basePayload),
    basePayload,
    failedList,
  };
  const ctx = {
    revise,
    reviewProtocol: { findingProtocol: 2 },
    pathExists: () => true,
    plannedStepIds: ['S1'],
  };
  const contract = await contractForRun(id, 'cr', () => Promise.resolve(null), {
    revise: true,
    findingProtocol: 2,
  });
  return { ctx, contract, revise };
}

export async function expectRevision(...args: Parameters<typeof revisionCase>) {
  const { ctx, contract, revise } = await revisionCase(...args);
  const envelope = contract.nullRevise?.('full', ctx);
  const count = revise.failedList.length;
  expect(contract.advertisedSchema?.safeParse(envelope).success).toBe(true);
  expect(contract.fileSchema?.safeParse(envelope).success).toBe(true);
  const responses = findingRevisionShape.responses.parse(envelope?.['responses']);
  expect(responses.map((row) => row.id)).toEqual(revise.failedList.map((entry) => entry.origin.id));
  expect(responses.every((row) => row.status === 'fixed')).toBe(true);
  expect(findingRevisionShape.fixes.parse(envelope?.['fixes']).at(0)?.entries).toHaveLength(count);
  const result = mergeRevise(contract, ctx, envelope);
  if (result.kind !== 'merged') throw new Error(JSON.stringify(result));
  const next = (contract.storedSchema ?? contract.schema).parse(
    contract.schema.parse(result.payload),
  );
  expect(next).toMatchObject({
    responses,
    responseBase: { recordId: revise.baseRecordId, digest: revise.baseDigest },
  });
  expect(reviseScopeFindings(contract, next, ctx)).toEqual([]);
}
