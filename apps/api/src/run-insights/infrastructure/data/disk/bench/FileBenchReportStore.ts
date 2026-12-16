// The bench's reports on disk (post-deploy-bench 1.3): `<root>/<run-id>/report.{json,md}`, root
// `$DATA_DIR/bench` — on the stack that ran it, beside its seeds, readable by the api that will
// serve `GET /api/dev/bench/runs/:id/report` (Phase 3). A `bench_runs` table adapter implements the
// same port later; this one stays the store of the reports themselves.

import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from '@rogo/api-schemas/primitives';
import type { BenchReport, BenchVerdict } from '../../../../core/bench/framework/domain.js';
import type { BenchReportStore, StoredRun } from '../../../../core/bench/framework/ports.js';

// A run id names a folder: no separator, no dot-dot, bounded.
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function assertRunId(runId: string): string {
  if (!RUN_ID.test(runId) || runId.includes('..')) {
    throw new Error(`bench run id ${JSON.stringify(runId)} is not [A-Za-z0-9._-]{1,64}`);
  }
  return runId;
}

const VERDICTS = new Set<string>(['green', 'red', 'skipped', 'error']);

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function storedOf(runId: string, report: unknown, writtenAt: string): StoredRun | null {
  if (!isRecord(report) || typeof report['label'] !== 'string') return null;
  const run = isRecord(report['run']) ? report['run'] : {};
  const verdict = isRecord(report['verdict']) ? report['verdict']['verdict'] : null;
  return {
    runId,
    suite: text(run['suite']),
    stack: text(run['stack']),
    label: report['label'],
    date: text(report['date']) ?? '',
    sha: text(run['sha']),
    comparisonKey: text(report['comparisonKey']),
    verdict:
      typeof verdict === 'string' && VERDICTS.has(verdict) ? (verdict as BenchVerdict) : null,
    writtenAt,
  };
}

export class FileBenchReportStore implements BenchReportStore {
  constructor(private readonly root: string) {}

  /** Where one run's files are. */
  folderOf(runId: string): string {
    return path.join(this.root, assertRunId(runId));
  }

  async write(report: BenchReport, markdown: string): Promise<{ json: string; markdown: string }> {
    const runId = report.run?.runId;
    if (runId === undefined) throw new Error('a stored bench report names its run (report.run)');
    const folder = this.folderOf(runId);
    const json = path.join(folder, 'report.json');
    const md = path.join(folder, 'report.md');
    // The folder is the store's own root plus a checked run id.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    await mkdir(folder, { recursive: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    await writeFile(json, `${JSON.stringify(report, null, 2)}\n`);
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    await writeFile(md, markdown);
    return { json, markdown: md };
  }

  async read(runId: string): Promise<BenchReport | null> {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      const text = await readFile(path.join(this.folderOf(runId), 'report.json'), 'utf8');
      return JSON.parse(text) as BenchReport;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  /** A run's Markdown report (`GET /api/dev/bench/runs/:id/report`); null when none is written. */
  async readMarkdown(runId: string): Promise<string | null> {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      return await readFile(path.join(this.folderOf(runId), 'report.md'), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async list(): Promise<StoredRun[]> {
    let names: string[];
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      names = await readdir(this.root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const runs: StoredRun[] = [];
    for (const name of names.filter((n) => RUN_ID.test(n))) {
      const file = path.join(this.root, name, 'report.json');
      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename
        const [text, info] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
        const stored = storedOf(name, JSON.parse(text), info.mtime.toISOString());
        if (stored !== null) runs.push(stored);
      } catch {
        // silent-catch-ok: a folder with no readable report (a run still going, or one that
        // died) is not a stored run.
      }
    }
    return runs.toSorted((a, b) => b.writtenAt.localeCompare(a.writtenAt));
  }
}
