'use client';

// How much of a conversation's work to show (Focus / Normal / Verbose): one stored choice per
// viewer, for every conversation the person reads — a session view, a run's thread, a step's chat.
// `useStoredString` renders `null` on the server and on the very first client render, then the
// stored value, so it reads as Normal until then.

import { useStoredString } from '@/shared/hooks/useStoredString';

import type { DetailLevel } from './projection';

export const LEVEL_KEY = 'rogo.session.detail';

export function parseLevel(stored: string | null): DetailLevel {
  return stored === 'focus' || stored === 'verbose' ? stored : 'normal';
}

export function useDetailLevel(): readonly [DetailLevel, (level: DetailLevel) => void] {
  const [raw, setRaw] = useStoredString(LEVEL_KEY, 'local');
  return [parseLevel(raw), setRaw] as const;
}
