import {
  type RepoEnvKeyRead,
  type RepoEnvKeyRepository,
  type RepoRequiredKeys,
  repoEnvKeyGaps,
} from '../../../change-requests/core/domain/repo-env-keys.js';
import type { ReadinessOutcome } from '../domain/system-status.js';
import type { IReadinessCheck } from '../ports/ReadinessCheck.port.js';

export interface RepoEnvReadinessDeps {
  readonly repositories: () => Promise<readonly RepoEnvKeyRepository[]>;
  readonly requiredKeys: (repo: RepoEnvKeyRepository) => Promise<RepoRequiredKeys>;
  readonly readEnv: (repo: RepoEnvKeyRepository) => Promise<RepoEnvKeyRead>;
}

interface Line {
  readonly failing: boolean;
  readonly text: string;
  // What a reader threw, for the report's log line (never the banner): run-logging 14.2.
  readonly cause?: unknown;
}

// Reports names only. Readers own file and Git access; their diagnostics may
// contain environment values and must never be copied into the status banner.
export class RepoEnvReadinessCheck implements IReadinessCheck {
  readonly id = 'repos.env';
  readonly title = 'Repository checks environments are ready';
  readonly blocking = false;

  constructor(private readonly deps: RepoEnvReadinessDeps) {}

  async run(): Promise<ReadinessOutcome> {
    let repositories: readonly RepoEnvKeyRepository[];
    try {
      repositories = await this.deps.repositories();
    } catch (error) {
      return { passed: false, detail: 'governed repositories: unavailable', cause: error };
    }
    if (repositories.length === 0) return { passed: true, detail: 'no governed repositories' };
    const lines = await Promise.all(
      repositories
        .toSorted((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
        .map((repo) => this.lineFor(repo)),
    );
    const failing = lines.filter((line) => line.failing);
    const cause = failing.find((line) => line.cause !== undefined)?.cause;
    return {
      passed: failing.length === 0,
      ...(cause !== undefined && { cause }),
      detail: [...failing, ...lines.filter((line) => !line.failing)]
        .map((line) => line.text)
        .join('; '),
    };
  }

  private async lineFor(repo: RepoEnvKeyRepository): Promise<Line> {
    let required: RepoRequiredKeys;
    try {
      required = await this.deps.requiredKeys(repo);
    } catch (error) {
      return { failing: true, text: `${repo.name}: required keys unreadable`, cause: error };
    }
    if (required.error !== undefined) {
      return { failing: true, text: `${repo.name}: required keys unreadable` };
    }
    if (required.keys.length === 0) return { failing: false, text: `${repo.name}: none needed` };

    let actual: RepoEnvKeyRead;
    try {
      actual = await this.deps.readEnv(repo);
    } catch (error) {
      return { failing: true, text: `${repo.name}: unreadable`, cause: error };
    }
    if (actual.state !== 'present') {
      const status = actual.state === 'missing' ? 'missing file' : actual.state;
      return { failing: true, text: `${repo.name}: ${status}` };
    }
    const gaps = repoEnvKeyGaps(required.keys, actual);
    const issues = [
      ...(gaps.missing.length > 0 ? [`missing keys: ${gaps.missing.join(', ')}`] : []),
      ...(gaps.empty.length > 0 ? [`empty keys: ${gaps.empty.join(', ')}`] : []),
    ];
    return {
      failing: issues.length > 0,
      text: `${repo.name}: ${issues.length > 0 ? issues.join(', ') : 'ok'}`,
    };
  }
}
