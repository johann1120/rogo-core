// Whether redoing a change request's design with main taken in may be sent alone
// (_plans/dispatcher-keeps-work-moving.md 2.5, decided 2026-11-05): automatic at the design stage,
// a suggestion needing a person's approval once code is committed. Read from its canonical
// workflow position — what its committed phases changed and how far along its station is — never
// from the overlap rule's `isImplementing`, which with `stopAfter: none` counts every started
// change request, one mid-design included. Pure.

import { STATION_IDS } from '@rogo/api-schemas';

import type { DispatchChangeRequest } from '../facts/facts.js';

export type RedoStage = 'design' | 'committed';

// The first station that commits code: everything before it designs or plans.
const BUILD = (STATION_IDS as readonly string[]).indexOf('build');

// `design`: nothing committed (`changed` empty) and its station before the build. `committed`
// otherwise — a redo would throw away code, so a person decides.
export function redoStageOf(cr: Pick<DispatchChangeRequest, 'changed' | 'progress'>): RedoStage {
  return cr.changed.length === 0 && cr.progress < BUILD ? 'design' : 'committed';
}
