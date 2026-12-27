import { type Experiment, experimentsPartSchema } from '@rogo/api-schemas';

import { getLogger } from '../../../logger.js';
import type { CheckRunState } from './check-runs.js';

export const EXPERIMENTS_KEY = 'experiments';

const MAX_OUTPUT_CHARS = 4000;

export interface ExperimentCheck {
  readonly check: string;
  readonly state: Exclude<CheckRunState, 'running'>;
  readonly output: string | null;
  readonly files: readonly string[];
}

interface Entry {
  record: Experiment;
  readonly spec: boolean;
  live: boolean;
}

export interface ExperimentLogDeps {
  readonly save: (patch: Record<string, unknown>) => Promise<void>;
  readonly earlier?: readonly Experiment[];
  readonly now?: () => Date;
}

export class ExperimentLog {
  private entries: Entry[];
  private tail: Promise<void> = Promise.resolve();
  private readonly now: () => Date;

  constructor(private readonly deps: ExperimentLogDeps) {
    this.now = deps.now ?? (() => new Date());
    this.entries = (deps.earlier ?? []).map((record) => ({ record, spec: true, live: false }));
  }

  list(): readonly Experiment[] {
    return this.entries.map((entry) => entry.record);
  }

  async written(file: {
    path: string;
    content: string;
    diff: string | null;
    spec: boolean;
  }): Promise<void> {
    this.entries = this.entries.filter(
      (entry) => !entry.live || entry.record.path !== file.path || entry.record.results.length > 0,
    );
    this.leave(file.path);
    this.entries.push({
      record: {
        path: file.path,
        content: file.content,
        ...(file.diff !== null && { diff: file.diff }),
        at: this.now().toISOString(),
        results: [],
      },
      spec: file.spec,
      live: true,
    });
    await this.save();
  }

  leave(path: string): void {
    for (const entry of this.entries) if (entry.record.path === path) entry.live = false;
  }

  leaveUnder(prefix: string): void {
    for (const entry of this.entries) if (entry.record.path.startsWith(prefix)) entry.live = false;
  }

  async checked(result: ExperimentCheck, prefix = ''): Promise<void> {
    const ran = new Set(result.files);
    const touched = this.entries.filter(
      (entry) =>
        entry.live &&
        entry.record.path.startsWith(prefix) &&
        (ran.size === 0 || !entry.spec || ran.has(entry.record.path)),
    );
    if (touched.length === 0) return;
    const at = this.now().toISOString();
    for (const entry of touched)
      entry.record = {
        ...entry.record,
        results: [
          ...entry.record.results,
          {
            check: result.check,
            state: result.state,
            ...(result.output !== null && { output: result.output.slice(-MAX_OUTPUT_CHARS) }),
            at,
          },
        ],
      };
    try {
      await this.save();
    } catch (error) {
      getLogger().warn({ err: error, check: result.check }, 'experiments.result_unsaved');
    }
  }

  private save(): Promise<void> {
    const next = this.tail.then(() => this.deps.save({ [EXPERIMENTS_KEY]: this.list() }));
    this.tail = next.catch(() => {
      /* silent-catch-ok: the caller sees the failure through `next` */
    });
    return next;
  }
}

export function experimentsOf(record: Readonly<Record<string, unknown>> | null): Experiment[] {
  const parsed = experimentsPartSchema.safeParse(record?.['experiments']);
  return parsed.success ? parsed.data : [];
}
