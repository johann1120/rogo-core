import { z } from 'zod';
import { startKey } from '../../src/run-insights/core/activity-replay/attempt-start.js';
import { sourceSchema } from '../../src/run-insights/core/activity-replay/manifest.js';
import {
  readAttemptStart,
  readBoundary,
} from '../../src/run-insights/infrastructure/bench/activity-replay/attempt-start.js';
import { archive } from '../../src/shared/infrastructure/git/workspace.js';
import type { Bank } from './bank.js';

export async function development(bank: Bank, name: string, raw: unknown, version?: number) {
  const key = startKey.parse(raw);
  const start = await readAttemptStart(bank.root, key);
  if (!start) throw new Error('No captured development start');
  const boundary = await readBoundary(bank.root, key);
  if (boundary.length > 0) {
    start.boundary = boundary;
    if (boundary.length !== 1) start.gaps.push('multiple original model requests');
    if (boundary.some((b) => b.session === 'continuation'))
      start.gaps.push('provider checkpoint required');
    if (boundary.some((b) => b.harness !== start.execution.harness))
      start.gaps.push('original harness differs');
  }
  const workspace = archive.parse(start.workspace);
  if (start.head !== workspace.head) throw new Error('Mismatched starting head');
  const { customer, repository, request } = z
    .object({
      customer: z.object({ id: z.uuid() }),
      repository: z.object({ id: z.uuid(), clonePath: z.string() }),
      request: z.looseObject({ crNumber: z.int() }),
    })
    .parse(start.parents);
  const {
    cr,
    cutoff,
    generation,
    version: storeVersion,
    document,
    input,
    record,
    attempt,
    execution,
  } = start;
  const source = sourceSchema.parse({
    cr,
    number: request.crNumber,
    repository: repository.id,
    customer: customer.id,
    clone: repository.clonePath,
    cutoff,
    schemaVersion: 'executor-start@1',
    generation,
    version: storeVersion,
    document,
    request,
    settings: request['settingsSnapshot'] ?? null,
    definitions: request['definitionSnapshot'] ?? null,
    start,
    attempts: [
      {
        id: record,
        attempt,
        run: input['runId'] ?? null,
        runNumber: null,
        phase: input['phaseId'] ?? null,
        step: input.activityType,
        stepKey: input['stepId'] ?? null,
        cycle: input['cycle'] ?? null,
        seat: null,
        head: start.head,
        delivered: null,
        input: { ...input, execution, completionGeneration: generation },
        output: null,
        trigger: null,
        agent: execution.agentId,
        deployment: null,
        caps: null,
        documents: null,
        started: cutoff,
        ended: null,
        status: 'captured',
        sessions: null,
      },
    ],
  });
  return bank.capture('development', name, source, Buffer.from(workspace.pack, 'base64'), version);
}
