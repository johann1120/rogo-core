// A Start the api refused because the change request overlaps started work
// (_plans/functional-areas/functional-area-hierarchy.md, Phase 5, 1.7 and 5.3). Two codes, both
// 409, with what it waits for in `details`:
//
// - `OVERLAP_HELD`: the Dispatcher is switched on, and no permission lets the two run together.
//   The way on is Allow together (5.4), or waiting for that work's merge;
// - `OVERLAP_WARNING`: switched off, or the code map cannot be trusted: a person may go on, and
//   Start anyway repeats the start with `anyway`.
//
// Pure: every Start button reads its rejection through `startRefusalOf`, and anything else stays
// the error it was.

import { BrowserApiError } from '@/shared/lib/browserApi';

/** One piece of started work a change request waits for: its number and where they meet. */
export interface WaitsForRef {
  readonly changeRequestId: string;
  readonly displayNumber: string;
  /** Where they meet: the waiting one's functional areas, as the caller names them. */
  readonly functionalAreas: readonly string[];
}

export type HoldReason = 'overlap' | 'code_map_invalid';

export interface StartRefusal {
  /** `OVERLAP_HELD`: refused while the Dispatcher acts; false: a warning a person may pass. */
  readonly held: boolean;
  readonly reason: HoldReason;
  readonly waitsFor: readonly WaitsForRef[];
  /** The api's own words. */
  readonly message: string;
}

export const OVERLAP_HELD = 'OVERLAP_HELD';
export const OVERLAP_WARNING = 'OVERLAP_WARNING';

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

// Its number: `ref` is the change request's ref (or, from an older api, its number alone).
function numberOf(entry: Record<string, unknown>): string {
  const ref = entry['ref'];
  if (typeof ref === 'string') return ref;
  const number = record(ref)?.['displayNumber'];
  return typeof number === 'string' ? number : 'a change request';
}

function waitsForOf(details: Record<string, unknown> | null): WaitsForRef[] {
  const list = details?.['waitsFor'];
  if (!Array.isArray(list)) return [];
  return list.flatMap((value) => {
    const entry = record(value);
    const id = entry?.['changeRequestId'];
    if (entry === null || typeof id !== 'string') return [];
    const areas = entry['functionalAreas'];
    return [
      {
        changeRequestId: id,
        displayNumber: numberOf(entry),
        functionalAreas: Array.isArray(areas)
          ? areas.filter((area): area is string => typeof area === 'string')
          : [],
      },
    ];
  });
}

/** The overlap refusal a Start was answered with; null for any other error. */
export function startRefusalOf(error: unknown): StartRefusal | null {
  if (!(error instanceof BrowserApiError)) return null;
  if (error.code !== OVERLAP_HELD && error.code !== OVERLAP_WARNING) return null;
  const details = record(error.details);
  return {
    held: error.code === OVERLAP_HELD,
    reason: details?.['reason'] === 'code_map_invalid' ? 'code_map_invalid' : 'overlap',
    waitsFor: waitsForOf(details),
    message: error.message,
  };
}

/** Its functional areas named: `name` turns each id into what the caller shows. */
export function namedRefusal(refusal: StartRefusal, name: (id: string) => string): StartRefusal {
  return {
    ...refusal,
    waitsFor: refusal.waitsFor.map((wait) => ({
      ...wait,
      functionalAreas: [...new Set(wait.functionalAreas.map((id) => name(id)))],
    })),
  };
}
