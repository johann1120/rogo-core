// Implementation position comes from the station, never a stop arrival written later.
import { type DispatchChangeRequestRef, STATION_IDS } from '@rogo/api-schemas';

export type DispatchPlace = 'designing' | 'claimed' | 'running' | 'waiting' | 'stuck' | 'done';
export interface PlaceInput {
  ref: Pick<DispatchChangeRequestRef, 'station' | 'state' | 'started'>;
  stop: { releasedAt: string | null; stoppedAt?: string | null } | null;
  stepped?: boolean;
}

export function placeOf(cr: PlaceInput): DispatchPlace {
  const { station, state } = cr.ref;
  if (station === 'final_review' || station === 'done' || state === 'done') return 'done';
  // Waiting at its stop, not released: it has not gone into implementation, whatever station its
  // run's position names — a stop after the plan stands on the Build step already (prod nexus
  // CR-9 and CR-12: both at their stops at `build`, each held the other as implementing work, and
  // degree mode never took either as a candidate for release).
  if (cr.stop?.stoppedAt != null && cr.stop.releasedAt == null) return 'designing';
  const beforeBuild = STATION_IDS.indexOf(station) < STATION_IDS.indexOf('build');
  // A release claimed under admission reserves capacity before the workflow leaves its stop.
  if (beforeBuild && cr.stop?.releasedAt == null) return 'designing';
  if (cr.stepped === true || state === 'yours') return 'waiting';
  if (state === 'stuck') return 'stuck';
  // Paused at an exact pending stop arrival still reserves the implementation claim. A
  // person's later pause (the stop already left) frees capacity like every other person wait.
  if (state === 'paused' && cr.stop?.stoppedAt == null) return 'waiting';
  if (beforeBuild && cr.stop?.releasedAt != null) return 'claimed';
  if (state === 'paused') return 'waiting';
  return state === 'moving' ? 'running' : 'waiting';
}
