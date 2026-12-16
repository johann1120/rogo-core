// A revise run's base (obligation-list-review-and-scoped-revision Phase 3): the previous accepted
// delivery of this doer at this gate run, and the failed list the next doer fixes on top of it.
// Built once before the run by the engine (`prepareActivity`) and carried on the gate context
// under `revise` (`GateContextInput.revise`) — pure and sync once built. The merge (3.2), the carry
// (3.3) and the scope rule (3.4) read it; a run without it is not a revise and submits whole.
//
// Read STRUCTURALLY (`reviseOf`), the way the ledger reads its gate fields: every doer contract's
// `buildGateContext` copies `input.revise` onto its own gate context under this one key, and no
// rule learns a contract's context type.
//
// Beside it, `reviseWork`: what the submit gate saw of the work at THIS submit
// (`withReviseWork`, `revise-scope-rule.ts`) — the tree's changes against the base's delivered
// tree, and the obligations the judge called in this run. Put on per submit, never before the run.

import { isRecord } from '@rogo/api-schemas/primitives';
import type { TreeChange } from '../../../shared/core/ports/GitService.port.js';
import type { FailedEntry } from './failed-list.js';

export interface ReviseBase {
  // Answers retired at this round's boundary, before both merge and scope judgement.
  droppedDocuments?: string[];
  // The previous accepted delivery's activity record id.
  baseRecordId: string;
  // The exact phase owning the delivery; absent on old standalone fixtures.
  basePhaseId?: string | null;
  // A stable digest of its stored payload.
  baseDigest: string;
  // The stored payload (parsed with the contract's `storedSchema ?? schema`).
  basePayload: unknown;
  // The failed list from the execute input (Phase 2).
  failedList: FailedEntry[];
  // The base output's stamped full validation record (3.3).
  baseValidationRecord?: unknown;
  // Code: the tree the base delivered (`deliveredTree` on its record, 3.5); null or absent when
  // none was stamped.
  baseTree?: string | null;
  // The delivery-only paths (`core/domain/delivery-only-paths.ts`) the work tree now is taken
  // without, as a delivered tree is (plan-review-on-the-shared-doer-reviewer-base 4.3) — put on by
  // the engine before the run when there is a base tree. Absent: the tree now is taken whole (a
  // base built by hand; what the set leaves out is Rogo's records, which the scope rule never
  // counts either way).
  treeExclude?: readonly string[];
  // The step parameters the base was TOLD (_plans/mvp-rework/08-planner.md): its record's
  // `inputData.parameters` without the gate's `cycle`, under what its output stamped as told
  // (`TOLD_PARAMETERS_KEY`). A revise turn is handed no row parameters, so a doer that reads a
  // told fact on its first run reads it here on a revise — and stamps it again, so the next
  // revise's base carries it too. Absent: the base recorded none.
  baseParameters?: Record<string, unknown>;
}

/** Retire answers the new round did not deliver. The saved record and digest stay immutable. */
export function reviseForDocuments(
  revise: ReviseBase | undefined,
  delivered: readonly { id: string }[] | null | undefined,
): ReviseBase | undefined {
  if (revise === undefined || delivered === undefined || !isRecord(revise.basePayload))
    return revise;
  const rows = revise.basePayload['documentConformance'];
  if (!Array.isArray(rows)) return revise;
  const ids = new Set((delivered ?? []).map((document) => document.id));
  const dropped = rows.filter(
    (row): row is Record<string, unknown> =>
      isRecord(row) && typeof row['documentId'] === 'string' && !ids.has(row['documentId']),
  );
  if (dropped.length === 0) return revise;
  const retired = new Set<unknown>(dropped);
  return {
    ...revise,
    basePayload: {
      ...revise.basePayload,
      documentConformance: rows.filter((row: unknown) => !retired.has(row)),
    },
    droppedDocuments: [
      ...new Set([
        ...(revise.droppedDocuments ?? []),
        ...dropped.map((row) => String(row['documentId'])),
      ]),
    ],
  };
}

// What the submit gate read for a revise at this submit. Each field absent: not read.
export interface ReviseWork {
  // The work tree now against `ReviseBase.baseTree`, one row per path, less what a merge from
  // origin brought in since; null: the diff was attempted and failed (not checked).
  treeChanges?: readonly TreeChange[] | null;
  // The obligations the independent judge called `contradicts` / `unsupported` in this run —
  // a change made to answer the judge is not the doer's to justify against the failed list.
  judgeCalled?: readonly string[];
}

// The gate-context fields a revise is carried in.
export interface ReviseGateFields {
  revise?: ReviseBase;
  reviseWork?: ReviseWork;
}

// The output key the delivered tree is stamped under on a doer's record (3.5).
export const DELIVERED_TREE_KEY = 'deliveredTree';

// The output key a doer stamps the step parameters it was told under — its own or inherited from
// its revise base — so a later revise of it inherits them (08).
export const TOLD_PARAMETERS_KEY = 'toldParameters';

/** The gate context's revise base, or undefined when this run is not a revise. */
export function reviseOf(ctx: unknown): ReviseBase | undefined {
  const revise = fieldOf(ctx, 'revise');
  return isReviseBase(revise) ? revise : undefined;
}

/** What the submit gate read for this revise, or undefined when nothing was. */
export function reviseWorkOf(ctx: unknown): ReviseWork | undefined {
  const work = fieldOf(ctx, 'reviseWork');
  return typeof work === 'object' && work !== null ? work : undefined;
}

function fieldOf(ctx: unknown, key: string): unknown {
  if (typeof ctx !== 'object' || ctx === null) return undefined;
  return Object.getOwnPropertyDescriptor(ctx, key)?.value;
}

function isReviseBase(value: unknown): value is ReviseBase {
  if (typeof value !== 'object' || value === null) return false;
  const fields = value as Record<string, unknown>;
  return typeof fields['baseRecordId'] === 'string' && Array.isArray(fields['failedList']);
}
