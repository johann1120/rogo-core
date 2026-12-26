import { crViewSchema } from '@rogo/api-schemas';
import { z } from 'zod';
import type { RecordedExecution } from '../../../agent-execution/core/domain/agent.js';
import type { ExecuteActivityInput } from '../../../change-requests/core/domain/inputs.js';
import type { ICrStore } from '../../../change-requests/core/ports/CrStore.port.js';
import { canonicalJson } from '../../../shared/core/domain/content-digest.js';
import { safeFacts } from '../domain/safe-facts.js';

export const startKey = z.strictObject({
  cr: z.uuid(),
  record: z.uuid(),
  attempt: z.int().positive(),
});
export type StartKey = z.infer<typeof startKey>;

export const boundarySchema = startKey.extend({
  harness: z.string(),
  session: z.enum(['fresh', 'continuation']),
  fingerprint: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)),
});
export const attemptStartSchema = startKey
  .extend({
    schema: z.literal(1),
    boundary: z.array(boundarySchema).optional(),
    repository: z.uuid(),
    head: z.string().nullable(),
    cutoff: z.iso.datetime(),
    generation: z.int().nonnegative(),
    version: z.int().nonnegative(),
    document: crViewSchema,
    input: z.looseObject({
      activityType: z.string(),
      changeRequestId: z.uuid(),
      recordId: z.uuid().optional(),
      attempt: z.int().positive().optional(),
    }),
    execution: z.looseObject({ agentId: z.uuid(), harness: z.string() }),
    workspace: z.record(z.string(), z.unknown()).optional(),
    parents: z.record(z.string(), z.unknown()).optional(),
    attempts: z.array(
      z.looseObject({
        changeRequestId: z.uuid(),
        id: z.uuid(),
        attemptNumber: z.int().positive(),
        placement: z.record(z.string(), z.unknown()).nullable().optional(),
      }),
    ),
    gaps: z.array(z.string()),
  })
  .refine(
    (start) =>
      (start.boundary ?? []).every(
        (b) => b.cr === start.cr && b.record === start.record && b.attempt === start.attempt,
      ) &&
      start.cr === start.input.changeRequestId &&
      (start.input.recordId ?? start.record) === start.record &&
      (start.input.attempt ?? 1) === start.attempt &&
      start.attempts.every(
        (a) =>
          a.changeRequestId === start.cr &&
          (a.id !== start.record || a.attemptNumber < start.attempt),
      ),
    'Attempt evidence is foreign or includes a later result',
  );
export type AttemptStartEvidence = z.infer<typeof attemptStartSchema>;

interface StartFacts {
  worktree?: string | null;
  record: string;
  repository: string;
  head: string | null;
  input: ExecuteActivityInput;
  execution: RecordedExecution;
}

export type CaptureParents = (
  cr: string,
  agentId: string,
  activityType: string,
) => Promise<unknown>;
export type CaptureStart = (facts: StartFacts) => Promise<void>;

export function attemptCapture(
  cr: string,
  store: () => Pick<ICrStore, 'read' | 'attempts'>,
  write: (evidence: AttemptStartEvidence) => Promise<void>,
  loadParents?: CaptureParents,
  captureWorkspace?: (dir: string) => Promise<unknown>,
): CaptureStart {
  return async (facts) => {
    if (facts.input.changeRequestId !== cr) return;
    const reader = store();
    const state = await reader.read(cr);
    if (!state) throw new Error('Missing CR at activity start');
    const cutoff = new Date().toISOString();
    const rows = await reader.attempts.list(cr);
    const attempts = [];
    for (const row of rows) {
      attempts.push({ ...row, placement: await reader.attempts.placementOf(cr, row.id) });
    }
    const parents = await loadParents?.(cr, facts.execution.agentId, facts.input.activityType);
    const workspace =
      facts.worktree && captureWorkspace ? await captureWorkspace(facts.worktree) : undefined;
    const stable = await reader.attempts.list(cr);
    if (canonicalJson(stable) !== canonicalJson(rows))
      throw new Error('Attempts changed during evidence capture');
    const fence = await reader.read(cr);
    if (state.generation !== fence?.generation || state.version !== fence.version)
      throw new Error('CR changed during evidence capture');
    const raw = {
      ...facts,
      worktree: undefined,
      cr,
      cutoff,
      attempt: facts.input.attempt ?? 1,
      schema: 1,
      version: state.version,
      generation: state.generation,
      document: state.view,
      parents,
      attempts,
    };
    const clean = z.record(z.string(), z.unknown()).parse(safeFacts(raw));
    const gaps = JSON.stringify(raw) === JSON.stringify(clean) ? [] : ['sensitive values redacted'];

    const start = attemptStartSchema.parse({ ...clean, gaps, workspace });
    if (start.workspace && start.workspace['head'] !== start.head)
      throw new Error('Workspace head changed');
    if (canonicalJson(start.document) !== canonicalJson(clean['document']))
      throw new Error('Incompatible CR view');
    await write(start);
  };
}
