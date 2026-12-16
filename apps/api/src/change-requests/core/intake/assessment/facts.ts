// The deterministic fact sheet the intake starts from (request-intake design
// §2.1): what the repository looks like, which paths the request names and
// whether they exist, which change requests came before. Computed by CODE,
// never by the model — the analyst reads it, the renderers print it.
//
// In core (architecture-review Phase 12): the request-intake contract's gate
// context needs it, and a contract is core. The Temporal activity that runs it
// at the FACTS stage is a thin wrapper in infrastructure.

/* eslint-disable security/detect-non-literal-fs-filename -- every path is the CR worktree, resolved by the git service */

import type { Dirent } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { getLogger } from '../../../../logger.js';
import type { IRepositoryService } from '../../../../organization/core/ports/RepositoryService.port.js';
import { errorCodeOf, isAbsence } from '../../../../shared/core/domain/absent-on.js';
import { ChangeRequestNotFoundError } from '../../../../shared/core/domain/errors.js';
import { readSpecPatterns } from '../../../../shared/core/domain/spec-patterns.js';
import { isTestFile } from '../../../../shared/core/domain/test-files.js';
import type { IGitService } from '../../../../shared/core/ports/GitService.port.js';
import { CHANGE_REQUESTS_DIR, requirementsPathRel } from '../../deliverables/index.js';
import type { IChangeRequestService } from '../../ports/ChangeRequestService.port.js';
import {
  getProducedDocumentRepository,
  type IProducedDocumentRepository,
} from '../../ports/ProducedDocumentRepository.port.js';

export interface AssessmentFactSheet {
  repositoryName: string;
  crNumber: number;
  crTitle: string;
  crSlug: string;
  worktreePath: string;
  topLevelFileCounts: Record<string, number>;
  testFramework: string | null;
  testFileCount: number;
  pathTokens: { token: string; exists: boolean }[];
  priorCrDocs: string[];
  ownerSelectedAreas: string[];
}

export interface FactPorts {
  changeRequests: IChangeRequestService;
  repositories: IRepositoryService;
  git: IGitService;
  // Where `requirements.md` is read (one-cr-store 9.2): the CR store's documents.
  documents?: Pick<IProducedDocumentRepository, 'latest'>;
}

const SKIP_DIRS = new Set(['.git', 'node_modules', '.pnpm', 'dist', 'build', '.next']);
const MAX_FILES_PER_DIR = 5000;
const PATH_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'json',
  'md',
  'css',
  'py',
  'go',
  'rs',
  'sql',
  'prisma',
  'yml',
  'yaml',
]);
const PATH_CHARS = /^[\w.@/-]+$/;

function looksLikePath(token: string): boolean {
  if (!PATH_CHARS.test(token)) return false;
  if (token.includes('/')) return !token.startsWith('/') && !token.endsWith('/');
  const dot = token.lastIndexOf('.');
  return dot > 0 && PATH_EXTENSIONS.has(token.slice(dot + 1));
}

export async function computeAssessmentFacts(
  ports: FactPorts,
  changeRequestId: string,
): Promise<AssessmentFactSheet> {
  const cr = await ports.changeRequests.findById(changeRequestId);
  if (!cr) throw new ChangeRequestNotFoundError(changeRequestId);
  const repo = await ports.repositories.findById(cr.repositoryId);
  if (!repo) throw new Error(`Repository ${cr.repositoryId} not found`);
  const worktreePath = await ports.git.resolveWorktreePath(cr.repositoryId, cr.id);

  // A test file is the shared classifier's (one-citation-reader-and-shared-helpers 7.1), by the
  // repository's spec patterns: what the planner and the developer count as a test.
  const specPatterns = readSpecPatterns(repo.settings);
  const { topLevelFileCounts, testFileCount } = await walkWorktree(worktreePath, specPatterns);
  const testFramework = await detectTestFramework(worktreePath);
  // Path-token extraction reads the full request text: title + the
  // requirements document (the owner-typed request) + optional description.
  // The requirements as the CR store holds them (one-cr-store 9.2), the row's brief before the
  // start wrote them.
  const stored = await (ports.documents ?? getProducedDocumentRepository()).latest(
    cr.id,
    requirementsPathRel(cr.crNumber, cr.slug),
  );
  const requirements = stored?.content ?? cr.requirements ?? null;
  const crText = `${cr.title}\n${requirements ?? ''}\n${cr.description ?? ''}`;
  const pathTokens = await resolvePathTokens(crText, worktreePath);
  const priorCrDocs = await listDirNames(path.join(worktreePath, CHANGE_REQUESTS_DIR));
  const requested = cr.metadata?.['requestedAreas'];
  const ownerSelectedAreas = Array.isArray(requested)
    ? requested.filter((a): a is string => typeof a === 'string')
    : [];

  return {
    repositoryName: repo.name,
    crNumber: cr.crNumber,
    crTitle: cr.title,
    crSlug: cr.slug,
    worktreePath,
    topLevelFileCounts,
    testFramework,
    testFileCount,
    pathTokens,
    priorCrDocs,
    ownerSelectedAreas,
  };
}

async function walkWorktree(
  root: string,
  specPatterns: readonly string[],
): Promise<{ topLevelFileCounts: Record<string, number>; testFileCount: number }> {
  const topLevelFileCounts: Record<string, number> = {};
  let testFileCount = 0;
  // A file's path from the worktree root, `/`-separated, as `isTestFile` reads it.
  const isTest = (dir: string, name: string): boolean =>
    isTestFile(path.relative(root, path.join(dir, name)).split(path.sep).join('/'), specPatterns);

  const countDir = async (dir: string): Promise<{ files: number; tests: number }> => {
    const counter = { files: 0, tests: 0 };
    const queue = [dir];
    while (queue.length > 0 && counter.files < MAX_FILES_PER_DIR) {
      const current = queue.pop();
      if (current === undefined) break;
      const entries = await safeReaddir(current);
      tallyEntries(entries, current, queue, counter, isTest);
    }
    return counter;
  };

  let top: Dirent[];
  try {
    top = await readdir(root, { withFileTypes: true });
  } catch (error) {
    noteUnread('readdir', root, error);
    return { topLevelFileCounts, testFileCount };
  }
  let rootFiles = 0;
  for (const entry of top) {
    if (entry.isFile()) {
      rootFiles += 1;
      if (isTest(root, entry.name)) testFileCount += 1;
    } else if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) {
      const counted = await countDir(path.join(root, entry.name));
      topLevelFileCounts[entry.name] = counted.files;
      testFileCount += counted.tests;
    }
  }
  if (rootFiles > 0) topLevelFileCounts['.'] = rootFiles;
  return { topLevelFileCounts, testFileCount };
}

async function safeReaddir(dir: string): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (error) {
    noteUnread('readdir', dir, error);
    return [];
  }
}

function tallyEntries(
  entries: Dirent[],
  current: string,
  queue: string[],
  counter: { files: number; tests: number },
  isTest: (dir: string, name: string) => boolean,
): void {
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) queue.push(path.join(current, entry.name));
    } else if (entry.isFile()) {
      counter.files += 1;
      if (isTest(current, entry.name)) counter.tests += 1;
    }
  }
}

async function detectTestFramework(root: string): Promise<string | null> {
  const manifest = path.join(root, 'package.json');
  try {
    const raw = await readFile(manifest, 'utf8');
    const pkg = JSON.parse(raw) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = new Map(Object.entries({ ...pkg.dependencies, ...pkg.devDependencies }));
    for (const framework of ['vitest', 'jest', 'mocha', '@playwright/test', 'ava', 'tap']) {
      if (deps.has(framework)) return framework;
    }
    return null;
  } catch (error) {
    noteUnread('package_json', manifest, error);
    return null;
  }
}

async function resolvePathTokens(
  crText: string,
  root: string,
): Promise<{ token: string; exists: boolean }[]> {
  const tokens = new Set<string>();
  for (const raw of crText.split(/\s+/)) {
    const token = trimPunctuation(raw);
    if (token.length > 2 && token.length < 200 && looksLikePath(token)) tokens.add(token);
  }
  const resolved: { token: string; exists: boolean }[] = [];
  for (const token of [...tokens].slice(0, 50)) {
    let exists = false;
    const candidate = path.join(root, token);
    try {
      await stat(candidate);
      exists = true;
    } catch (error) {
      noteUnread('stat', candidate, error);
      exists = false;
    }
    resolved.push({ token, exists });
  }
  return resolved;
}

const PUNCTUATION = new Set(['.', ',', ';', ':', '(', ')', '[', ']', '{', '}', '"', "'", '`']);

function trimPunctuation(raw: string): string {
  let start = 0;
  let end = raw.length;
  while (start < end && PUNCTUATION.has(raw.charAt(start))) start += 1;
  while (end > start && PUNCTUATION.has(raw.charAt(end - 1))) end -= 1;
  return raw.slice(start, end);
}

async function listDirNames(dir: string): Promise<string[]> {
  const entries = await safeReaddir(dir);
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted((a, b) => a.localeCompare(b));
}

// A read the facts take as empty, at debug with its path and errno (run-logging 9.4): the same
// empty answer, and a failure that is not plain absence keeps its error too.
function noteUnread(op: string, at: string, error: unknown): void {
  getLogger().debug(
    {
      op,
      path: at,
      errno: errorCodeOf(error) ?? null,
      ...(!isAbsence(error, ['ENOENT', 'ENOTDIR']) && { err: error }),
    },
    'intake_assessment.fs.unread',
  );
}
