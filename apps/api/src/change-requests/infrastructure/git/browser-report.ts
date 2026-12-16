/* eslint-disable security/detect-non-literal-fs-filename */
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { getLogger } from '../../../logger.js';
import { absentOn, isAbsence } from '../../../shared/core/domain/absent-on.js';
import { failureEvidence } from '../../../shared/core/domain/failure-evidence.js';
import { isInsideRoot } from '../../../shared/core/domain/fs-paths.js';
import {
  type GitExecutionClient,
  processGitExecution,
} from '../../../shared/infrastructure/git/GitExecution.js';
import { type BrowserReport, boundBrowserReports } from '../../core/domain/browser-verification.js';
import { masked } from '../../core/domain/repo-env.js';
import {
  BROWSER_REPORT_LIMITS,
  browserMatcherPath,
  type InvalidMatchPattern,
  parseBrowserReportTask,
} from './browser-report-parser.js';
import type { VerificationProcessOptions } from './verification-process.js';

export interface OwnedBrowserReport {
  runId: string;
  root: string;
  directory: string;
  file: string;
  startedAt: number;
  touched: string[] | null;
}

// Inside the checkout, the checkout itself included (a report directory may not BE the checkout).
function within(root: string, target: string): boolean {
  return isInsideRoot(root, target, { rootCounts: true });
}

export async function touchedBrowserFiles(
  root: string,
  baseCommit: string | null,
  options: VerificationProcessOptions,
  execution: GitExecutionClient = processGitExecution,
): Promise<string[] | null> {
  if (baseCommit === null || !/^[0-9a-f]{40,64}$/i.test(baseCommit)) return null;
  const commands = [
    [
      'diff',
      '--name-only',
      '-z',
      '--no-renames',
      '--diff-filter=ACMRTUXB',
      baseCommit,
      'HEAD',
      '--',
    ],
    ['diff', '--cached', '--name-only', '-z', '--no-renames', '--diff-filter=ACMRTUXB', '--'],
    ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=ACMRTUXB', '--'],
    ['ls-files', '--others', '--exclude-standard', '-z'],
  ];
  try {
    const results = await Promise.all(
      commands.map(async (args) => {
        try {
          return await execution.execFile(args, {
            ...options,
            cwd: root,
            timeoutMs: Math.min(options.timeoutMs, 10_000),
            maxBuffer: 10 * 1024 * 1024,
            operation: 'verification.touched_files',
          });
        } catch (error) {
          options.signal?.throwIfAborted();
          const detail = error as { code?: unknown; timedOut?: boolean; stderr?: unknown };
          getLogger().warn(
            {
              exitCode: typeof detail.code === 'number' ? detail.code : -1,
              ...(detail.timedOut === true && { timedOut: true }),
              evidence: failureEvidence(typeof detail.stderr === 'string' ? detail.stderr : ''),
            },
            'verification.touched_files.unavailable',
          );
          return null;
        }
      }),
    );
    if (results.includes(null)) return null;
    const files = [
      ...new Set(results.flatMap((result) => result?.stdout.split('\0').filter(Boolean) ?? [])),
    ];
    if (files.length > BROWSER_REPORT_LIMITS.touchedFiles) {
      getLogger().warn(
        { files: files.length, limit: BROWSER_REPORT_LIMITS.touchedFiles },
        'verification.touched_files.over_limit',
      );
      return null;
    }
    return await presentTouchedFiles(root, files);
  } catch (error) {
    options.signal?.throwIfAborted();
    // The browser report then reads as unproven; this line says why.
    getLogger().warn({ err: error }, 'verification.touched_files.unavailable');
    return null;
  }
}

async function presentTouchedFiles(root: string, files: string[]): Promise<string[] | null> {
  const present: string[] = [];
  for (const file of files) {
    if (file.length > BROWSER_REPORT_LIMITS.pathChars || !within(root, path.resolve(root, file)))
      return null;
    const state = await touchedFileState(root, path.resolve(root, file));
    if (state === null) return null;
    if (state) present.push(file);
  }
  return present;
}

async function touchedFileState(root: string, target: string): Promise<boolean | null> {
  try {
    const info = await lstat(target);
    if (!info.isSymbolicLink()) return info.isFile();
    if (!within(root, await realpath(target))) return null;
    const destination = await stat(target);
    return destination.isFile();
  } catch (error) {
    // Not there: not touched. Anything else rethrows to `touchedBrowserFiles`, which logs it and
    // reads the touched files as unavailable, as it always did.
    absentOn(error, ['ENOENT']);
    return false;
  }
}

export async function prepareBrowserReport(
  state: string,
  root: string,
  runId: string,
  baseCommit: string | null,
  options: VerificationProcessOptions,
): Promise<OwnedBrowserReport> {
  const directory = path.join(state, 'reports');
  await mkdir(directory, { mode: 0o700 });
  const canonicalRoot = await realpath(root);
  const canonicalDirectory = await realpath(directory);
  if (within(canonicalRoot, canonicalDirectory))
    throw new Error('Browser report directory must be outside the checkout');
  return {
    runId,
    root: canonicalRoot,
    directory: canonicalDirectory,
    file: path.join(canonicalDirectory, 'web-e2e.json'),
    startedAt: Date.now(),
    touched: await touchedBrowserFiles(canonicalRoot, baseCommit, options),
  };
}

const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
try {
  const parse = (0,eval)('(' + workerData.parser + ')');
  const invalidPatterns = [];
  const report = parse(workerData.raw, workerData.root, workerData.touched, workerData.options, require('node:path'), require(workerData.matcher), workerData.limits, invalidPatterns);
  parentPort.postMessage({ report, invalidPatterns });
} catch (error) { parentPort.postMessage({ error: error instanceof Error ? error.message : 'Browser report parsing failed' }); }
`;

function unavailableReport(runId: string, reason: string): BrowserReport {
  return { status: 'unavailable', runId, reason };
}

function parseBounded(
  raw: string,
  owned: OwnedBrowserReport,
  endedAt: number,
): Promise<BrowserReport> {
  return new Promise((resolve) => {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
      workerData: {
        parser: parseBrowserReportTask.toString(),
        limits: BROWSER_REPORT_LIMITS,
        matcher: browserMatcherPath,
        raw,
        root: owned.root,
        touched: owned.touched,
        options: {
          runId: owned.runId,
          run: { startedAt: owned.startedAt, endedAt },
          uncertainty: [
            'One report describes its reported executions; wrapper invocations that did not write this report remain unproven.',
          ],
        },
      },
    });
    let done = false;
    const finish = (report: BrowserReport): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(report);
    };
    const unavailable = unavailableReport.bind(undefined, owned.runId);
    const timer = setTimeout(() => {
      finish(
        unavailable(
          'Browser report parsing exceeded its time budget; executions and omissions are unproven.',
        ),
      );
    }, 5000);
    worker.once(
      'message',
      (message: {
        report?: BrowserReport;
        error?: string;
        invalidPatterns?: InvalidMatchPattern[];
      }) => {
        // The worker has no logger: what it could not compile is logged here. Each pattern
        // still matched as a glob, as it always did.
        for (const { pattern, message: compileError } of message.invalidPatterns ?? [])
          getLogger().warn(
            { runId: owned.runId, pattern, reason: compileError },
            'verification.browser_report.pattern_invalid',
          );
        finish(
          message.report ??
            unavailable((message.error ?? 'Browser report parsing failed').slice(0, 500)),
        );
      },
    );
    worker.once('error', () => {
      finish(unavailable('Browser report parsing failed or exceeded its memory budget.'));
    });
    worker.once('exit', () => {
      if (!done) finish(unavailable('Browser report parser exited without evidence.'));
    });
  });
}

function maskReport(report: BrowserReport, secrets: string[]): BrowserReport {
  if (report.status === 'unavailable') return { ...report, reason: masked(report.reason, secrets) };
  const identity = <T extends { file: string; projectId: string; project: string }>(row: T): T => ({
    ...row,
    file: masked(row.file, secrets),
    projectId: masked(row.projectId, secrets),
    project: masked(row.project, secrets),
  });
  return {
    ...report,
    specs: report.specs.map((row) => identity(row)),
    touchedNotRun: report.touchedNotRun.map((file) => masked(file, secrets)),
    touchedNotRunByProject: report.touchedNotRunByProject.map((row) => identity(row)),
    errors: report.errors.map((error) => masked(error, secrets)),
    matchingAmbiguities: report.matchingAmbiguities.map((entry) => ({
      projectId: masked(entry.projectId, secrets),
      pattern: masked(entry.pattern, secrets),
    })),
    uncertainty: report.uncertainty.map((reason) => masked(reason, secrets)),
  };
}

export async function readBrowserReport(
  owned: OwnedBrowserReport,
  secrets: string[] = [],
): Promise<BrowserReport> {
  const unavailable = unavailableReport.bind(undefined, owned.runId);
  if (owned.touched === null)
    return unavailable(
      'Trusted base or touched-file evidence is unavailable; browser executions and omissions are unproven.',
    );
  try {
    const directory = await lstat(owned.directory);
    if (
      !directory.isDirectory() ||
      directory.isSymbolicLink() ||
      (await realpath(owned.directory)) !== owned.directory ||
      within(owned.root, owned.directory)
    )
      return unavailable('Browser report directory ownership is invalid.');
    const info = await lstat(owned.file);
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      (await realpath(owned.file)) !== owned.file ||
      info.size > BROWSER_REPORT_LIMITS.bytes ||
      info.mtimeMs < owned.startedAt ||
      info.mtimeMs > Date.now() + 1
    )
      return unavailable('Browser report is foreign, stale, or exceeds its size budget.');
    // O_NOFOLLOW plus fstat prevent replacing the checked report with a symlink.
    const handle = await open(owned.file, constants.O_RDONLY | constants.O_NOFOLLOW);
    let raw: string;
    try {
      const current = await handle.stat();
      if (
        !current.isFile() ||
        current.dev !== info.dev ||
        current.ino !== info.ino ||
        current.size > BROWSER_REPORT_LIMITS.bytes
      )
        return unavailable('Browser report changed ownership or exceeded its size budget.');
      const bytes = Buffer.alloc(BROWSER_REPORT_LIMITS.bytes + 1);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      if (bytesRead > BROWSER_REPORT_LIMITS.bytes)
        return unavailable('Browser report exceeds its size budget.');
      raw = bytes.subarray(0, bytesRead).toString('utf8');
    } finally {
      await handle.close();
    }
    const report = maskReport(await parseBounded(raw, owned, Date.now()), secrets);
    return (
      boundBrowserReports([{ browserReport: report }])[0]?.browserReport ??
      unavailable('Browser report exceeded its evidence budget.')
    );
  } catch (error) {
    if (isAbsence(error, ['ENOENT']))
      return unavailable(
        'No owned JSON report was produced. Configure the required script with the Playwright JSON reporter; the report destination environment alone does not enable it.',
      );
    getLogger().warn({ err: error, runId: owned.runId }, 'verification.browser_report.unreadable');
    return unavailable(
      'Owned browser report could not be read safely; executions and omissions are unproven.',
    );
  }
}
