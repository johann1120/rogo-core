// A park's decision subject (_plans/jev/jev-pilots-implementation.md 4.2): `park:<eventId>`, the
// `cr.blocked` event's workflow event id — one row per park, whoever asks. Never `try`, the
// subject kind of `pnpm decide:try`'s sample rows (`TRY_SUBJECT_KIND`).

import type { DecisionSubject } from '../types.js';

export const PARK_SUBJECT_KIND = 'park';

export function parkSubject(eventId: string): DecisionSubject {
  return { kind: PARK_SUBJECT_KIND, key: eventId };
}
