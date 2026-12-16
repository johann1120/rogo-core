// What `unblock_cr` already did for a change request, counted from its history
// (_plans/dispatcher-keeps-work-moving.md 3.5, 3.9) — never from memory in a process, so it holds
// across passes, restarts and callers. Pure: the entries come from the store, newest first.
//
// An act counts once it may have been sent: `done`, `failed`, or `pending` (claimed, its outcome
// unknown — never sent twice). A `refused` act sent nothing and counts for nothing.

import {
  UNBLOCK_SERVICE,
  type UnblockHistoryEntry,
  type UnblockRowId,
} from '../ports/Unblock.port.js';

const SENT = new Set(['done', 'failed', 'pending']);

// The fields every entry's `detail` carries (`UnblockService.write`).
export interface EntryDetail {
  readonly row: UnblockRowId | null;
  readonly spell: string | null;
}

export function detailOf(entry: UnblockHistoryEntry): EntryDetail {
  const row = entry.detail['row'];
  const spell = entry.detail['spell'];
  return {
    row: typeof row === 'string' ? (row as UnblockRowId) : null,
    spell: typeof spell === 'string' ? spell : null,
  };
}

// This service's acts that may have been sent, newest first.
export function sentActs(entries: readonly UnblockHistoryEntry[]): UnblockHistoryEntry[] {
  return entries.filter(
    (e) => e.service === UNBLOCK_SERVICE && e.mode === 'act' && SENT.has(e.outcome),
  );
}

// Its acts on one row and step.
export function actsOn(
  entries: readonly UnblockHistoryEntry[],
  row: UnblockRowId,
  stepKey: string,
): UnblockHistoryEntry[] {
  return sentActs(entries).filter((e) => e.stepKey === stepKey && detailOf(e).row === row);
}

// The acts already tried on one block — the same row, step and fingerprint.
export function triedOnBlock(
  entries: readonly UnblockHistoryEntry[],
  row: UnblockRowId,
  stepKey: string,
  fingerprint: string,
): ReadonlySet<string> {
  return new Set(
    actsOn(entries, row, stepKey)
      .filter((e) => e.fingerprint === fingerprint)
      .map((e) => e.action),
  );
}

// What a repeatable row has used of its allowance on a step: each act once, and each act on the
// same fingerprint once more — the same failure again moves to the next action sooner (3.5).
export function allowanceUsed(
  entries: readonly UnblockHistoryEntry[],
  row: UnblockRowId,
  stepKey: string,
  fingerprint: string,
): number {
  const acts = actsOn(entries, row, stepKey);
  return acts.length + acts.filter((e) => e.fingerprint === fingerprint).length;
}

// Its acts in one stuck spell, whatever the row.
export function actsInSpell(entries: readonly UnblockHistoryEntry[], spell: string): number {
  return sentActs(entries).filter((e) => detailOf(e).spell === spell).length;
}

// An act of this kind already sent in one stuck spell.
export function sentInSpell(
  entries: readonly UnblockHistoryEntry[],
  spell: string,
  action: string,
): boolean {
  return sentActs(entries).some((e) => e.action === action && detailOf(e).spell === spell);
}

// The latest act on a step by a row: backoff runs from it.
export function lastActOn(
  entries: readonly UnblockHistoryEntry[],
  row: UnblockRowId,
  stepKey: string,
): UnblockHistoryEntry | null {
  return actsOn(entries, row, stepKey).at(0) ?? null;
}

// The latest act that has no "what happened next" yet, when it is the newest entry of the service:
// the entry `noteNext` would mark. Null otherwise — a read recorded after it would take the mark.
export function unnotedAct(entries: readonly UnblockHistoryEntry[]): UnblockHistoryEntry | null {
  const newest = entries.find((e) => e.service === UNBLOCK_SERVICE && e.next === null);
  if (newest === undefined) return null;
  return newest.mode === 'act' && newest.outcome === 'done' ? newest : null;
}

// Whether a block returned after an act on it: the same spell, or the same step and fingerprint.
export function sameBlock(
  act: UnblockHistoryEntry,
  now: { readonly spell: string; readonly stepKey: string; readonly fingerprint: string },
): boolean {
  if (detailOf(act).spell === now.spell) return true;
  return act.stepKey === now.stepKey && act.fingerprint === now.fingerprint;
}
