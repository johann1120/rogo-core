// What a model analysis or a conversation checks out of a record's code
// (_plans/cr-retro/run-analysis-service.md, 6.2): the target repository at the run's last head,
// its bundles in the order the attempts ran, then the redo heads' — only for a kind that reads the
// target (`code.target`); Rogo's own source is never checked out, it is the running build's.

import { contentOf } from '../../run-record/domain/part.js';
import type { StoredRecord } from '../../run-record/domain/records.js';
import type { RunRecordReader } from '../../run-record/ports/RunRecordReader.port.js';
import type { AnalysisCode } from '../kinds/kind.js';
import type { CheckoutPlan } from '../ports/RunCheckouts.port.js';

export async function checkoutPlansOf(
  reader: Pick<RunRecordReader, 'parts'>,
  code: AnalysisCode,
  record: StoredRecord,
): Promise<CheckoutPlan[]> {
  if (!code.target || record.repositoryId === null) return [];
  const { manifest } = record;
  const order = manifest.codeRefs.attempts.map(
    (a) => `code/${a.activityRecordId}#${String(a.attemptNumber)}`,
  );
  const codeRefs = manifest.parts
    .filter((p) => p.kind === 'code' || p.kind === 'redo_bundle')
    .toSorted((a, b) => rank(order, a.role) - rank(order, b.role));
  const parts = await reader.parts(codeRefs.map((p) => p.digest));
  const bundles = codeRefs.flatMap((ref) => {
    const part = parts.find((p) => p.digest === ref.digest);
    const content = part === undefined ? null : contentOf(part);
    return content === null ? [] : [new Uint8Array(content)];
  });
  return [
    {
      repositoryId: record.repositoryId,
      name: 'target',
      head: manifest.codeRefs.finalHead ?? manifest.codeRefs.base,
      bundles,
    },
  ];
}

function rank(order: readonly string[], role: string): number {
  const at = order.indexOf(role);
  return at === -1 ? order.length : at;
}
