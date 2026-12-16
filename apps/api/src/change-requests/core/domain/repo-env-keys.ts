// Readiness carries names only. Env values remain inside the I/O adapter.
export interface RepoEnvKeyRepository {
  id: string;
  name: string;
  clonePath: string | null;
  defaultBranch: string;
  settings: Record<string, unknown>;
}

export type RepoEnvKeyRead =
  | { state: 'present'; keys: string[]; empty: string[] }
  | { state: 'missing' | 'unreadable' | 'unavailable'; reason?: string };

export interface RepoRequiredKeys {
  keys: string[];
  error?: string;
}

export function repoEnvKeyGaps(
  required: readonly string[],
  actual: { keys: readonly string[]; empty: readonly string[] },
): { missing: string[]; empty: string[] } {
  const keys = new Set(actual.keys);
  const empty = new Set(actual.empty);
  const names = [...new Set(required)].toSorted((a, b) => a.localeCompare(b));
  return {
    missing: names.filter((name) => !keys.has(name)),
    empty: names.filter((name) => keys.has(name) && empty.has(name)),
  };
}
