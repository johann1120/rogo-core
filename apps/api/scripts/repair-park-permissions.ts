// One-shot repair for parks recorded before typed-step-park-outcome. Run read-only first:
//   pnpm --filter @rogo/api exec tsx scripts/repair-park-permissions.ts
// --apply refuses every still-open workflow. A worker restart does not reread a running
// workflow's stored progress. Once the operator has ended the affected execution, repair its
// stored permission, then use the existing redo_from_step on that failed step to start a new
// generation. CR-21's review-only park is left alone and needs no recovery.
// This is never installed as a startup migration or a background task.
import { pathToFileURL } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';
import type { ICrStore } from '../src/change-requests/core/ports/CrStore.port.js';

// Preserve review-only parks, including CR-21's round-2 not-converging park. An old
// unclassified gate park is a failure until its stored verdicts prove otherwise.
export function repairedParkInputs(state: CrProgressState): string[] | null {
  const park = state.park;
  if (!park?.allowedInputs.includes('override')) return null;
  const cause = park.cause;
  if (cause.code === 'not_converging' || cause.code === 'review_rejected') return null;
  if (park.kind === 'closer' && cause.kind === 'work' && cause.code === 'closer') return null;
  if (park.kind === 'exhausted' && park.exhaustedBudget !== 'checks') {
    const gate = new Map(Object.entries(state.gates)).get(park.stepKey);
    const decisions = Object.values(gate?.lastDecisions ?? gate?.decisions ?? {});
    if (
      decisions.length > 0 &&
      decisions.every((decision) => decision.status === 'success') &&
      decisions.some((decision) => decision.verdict === 'rejected' || decision.verdict === 'revise')
    )
      return null;
  }
  return park.allowedInputs.filter((kind) => kind !== 'override');
}

export async function repairParkPermissions(
  store: ICrStore,
  crIds: readonly string[],
  apply = false,
  workflowClosed?: (crId: string) => Promise<boolean>,
): Promise<{ crId: string; parkId: string; removed: boolean }[]> {
  const report: { crId: string; parkId: string; removed: boolean }[] = [];
  for (const crId of crIds) {
    const read = await store.read(crId);
    const state = read?.view.progress?.state;
    if (read === null || state?.park == null) continue;
    const inputs = repairedParkInputs(state);
    if (inputs === null) continue;
    if (apply && (workflowClosed === undefined || !(await workflowClosed(crId))))
      throw new Error(
        `Cannot repair ${crId}: its workflow must be closed; stopping its worker is insufficient.`,
      );
    if (apply)
      await store.apply(
        crId,
        {
          generation: read.generation,
          version: read.version,
          opId: `repair-park-permission:${state.park.id}`,
        },
        {
          kind: 'progressAdvanced',
          from: { generation: state.generation, seq: state.seq },
          ops: [
            { path: ['park', 'allowedInputs'], value: inputs },
            { path: ['seq'], value: state.seq + 1 },
          ],
          at: new Date().toISOString(),
          correlationId: 'repair-park-permissions',
          reason: 'Removed stale override permission from a park without a review-only blocker.',
        },
      );
    report.push({ crId, parkId: state.park.id, removed: apply });
  }
  return report;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const [
    { PrismaPg },
    { PrismaClient },
    { PrismaCrStore },
    { PrismaBlobStore },
    { PrismaActivityRecordRepository },
    { PrismaChangeRequestService },
  ] = await Promise.all([
    import('@prisma/adapter-pg'),
    import('@prisma/client'),
    import('../src/change-requests/infrastructure/data/prisma/PrismaCrStore.js'),
    import('../src/shared/infrastructure/data/prisma/PrismaBlobStore.js'),
    import('../src/change-requests/infrastructure/data/prisma/PrismaCrStoreAttemptRows.js'),
    import('../src/change-requests/infrastructure/data/prisma/PrismaChangeRequestService.js'),
  ]);
  const url = process.env['DATABASE_URL'];
  if (url === undefined) throw new Error('DATABASE_URL is required.');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  const temporal = apply ? await import('@temporalio/client') : null;
  const connection =
    temporal === null
      ? null
      : await temporal.Connection.connect({
          address: process.env['TEMPORAL_ADDRESS'] ?? 'temporal:7233',
        });
  const client =
    temporal === null || connection === null
      ? null
      : new temporal.Client({
          connection,
          namespace: process.env['TEMPORAL_NAMESPACE'] ?? 'default',
        });
  try {
    const records = new PrismaActivityRecordRepository(prisma);
    const store = new PrismaCrStore(prisma, {
      records: () => records,
      blobs: new PrismaBlobStore(prisma),
    });
    const changes = new PrismaChangeRequestService(prisma);
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await changes.list({ limit: 100, ...(cursor === undefined ? {} : { cursor }) });
      ids.push(...page.data.map((row) => row.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    const report = await repairParkPermissions(store, ids, apply, async (crId) => {
      if (client === null || temporal === null) return false;
      const { workflowIdFor } = await import('../src/change-requests/core/domain/workflow-id.js');
      try {
        const description = await client.workflow.getHandle(workflowIdFor(crId)).describe();
        return description.status.name !== 'RUNNING';
      } catch (error) {
        if (error instanceof temporal.WorkflowNotFoundError) return true;
        throw error;
      }
    });
    process.stdout.write(
      `${JSON.stringify({ mode: apply ? 'applied' : 'list', parks: report }, null, 2)}\n`,
    );
  } finally {
    await prisma.$disconnect();
    await connection?.close();
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main();
