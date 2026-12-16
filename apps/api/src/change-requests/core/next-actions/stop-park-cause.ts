import type { CrStatePark, StopPointSource } from '@rogo/api-schemas';
// Deterministic: only the source captured by the start/CR store, never live settings.
export function stopParkCause(
  source: StopPointSource | undefined,
  after: string,
): CrStatePark['cause'] {
  if (source?.kind === 'person') return { kind: 'person', code: after };
  return source?.kind === 'repository_policy'
    ? { kind: 'system', code: 'repository_stop_policy' }
    : { kind: 'unknown', code: 'stop_source_unknown' };
}
