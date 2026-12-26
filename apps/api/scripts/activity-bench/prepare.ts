import { promises as disk } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inventory, selectAttempt } from '../../src/run-insights/core/activity-replay/manifest.js';
import {
  continuation,
  historicalContext,
  reconcile,
  workspaceSelection,
} from '../../src/run-insights/core/activity-replay/preparation.js';
import {
  captureWorkspaceFromPack,
  restoreWorkspace,
  archive as workspaceSchema,
} from '../../src/shared/infrastructure/git/workspace.js';
import type { Bank } from './bank.js';

export type Saved = Awaited<ReturnType<Bank['open']>>;
export function selectionFor(saved: Saved, record: string, attempt: number) {
  const { source, manifest } = saved;
  const selected = selectAttempt(manifest.attempts, record, attempt);
  const row = selectAttempt(source.attempts, record, attempt);
  const start = source.start;
  if (
    start &&
    (start.repository !== source.repository ||
      start.head !== row.head ||
      start.input.activityType !== row.step)
  )
    throw new Error('Mismatched attempt evidence');
  const gaps = new Set([...selected.gaps, ...reconcile(source, row)]);
  const context = start ? null : historicalContext(source, row);
  for (const gap of context?.gaps ?? []) gaps.add(gap);
  if (context?.revision) {
    gaps.delete('revision feedback and preceding reviewed workspace');
    if (!selected.inputs.history.digest || gaps.has('priorComments'))
      gaps.add('scheduled revision comments');
  }
  if (start) {
    gaps.delete('pre-attempt CR document and version');
    gaps.delete('scheduled workflow input');
    for (const gap of start.gaps) gaps.add(gap);
  }

  return { source, manifest, selected, row, start, context, gaps };
}

export async function prepare(saved: Saved, record: string, attempt: number) {
  const { source, manifest, selected, row, start, context, gaps } = selectionFor(
    saved,
    record,
    attempt,
  );
  const scratch = await disk.mkdtemp(path.join(tmpdir(), 'replay-prepare-'));
  try {
    const archive = start
      ? workspaceSchema.parse(start.workspace)
      : await captureWorkspaceFromPack(saved.pack, workspaceSelection(source, row));
    await restoreWorkspace(archive, path.join(scratch, 'trial'));
    return {
      case: manifest.ref,
      record,
      attempt,
      step: row.step,
      run: row.run,
      phase: row.phase,
      cycle: row.cycle,
      seat: row.seat,
      generation: selected.generation,
      assignment: selected.execution,
      session: start?.boundary?.[0]?.session ?? continuation(row, 'unknown'),
      originalRequests: start?.boundary?.map((b) => b.fingerprint),
      context,
      productionPrompts: row.sessions?.map((s) => s['prompt']),
      inputs: selected.inputs,
      preAttempt: inventory(start, 'executor start'),
      workspace: {
        head: archive.head,
        tree: archive.tree,
        index: archive.indexTree,
        branch: archive.branch,
        state: start ? 'captured' : 'reconstructed',
      },
      gaps: [...gaps],
      modelCalls: 0,
    };
  } finally {
    await disk.rm(scratch, { recursive: true, force: true });
  }
}
