// cr:test seeds — what the running code looks like, hashed, so a seed can
// say whether the code that would consume it still matches the code that
// produced it. Reads the bind-mounted source (uncommitted edits count).

/* eslint-disable security/detect-non-literal-fs-filename -- roots are fixed at construction from the api's own location */

import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { getLogger } from '../../../logger.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import type { GitRawExecution } from '../../../shared/core/ports/GitRawExecution.port.js';
import { getDeliverableSpec } from '../../core/deliverables/roster.js';
import type { SeedFingerprints, SeedManifest } from '../../core/seeds/manifest.js';

export interface SourceFingerprintRoots {
  // apps/api
  apiRoot: string;
  // The prompt templates (`_docs/prompts`, PROMPT_ROOT in the container).
  promptRoot: string;
  // The rogo-mvp checkout, for HEAD/dirty; null when not a checkout.
  repoRoot: string | null;
}

// The source every contract activity shares: a change here can change what
// a stored payload means to its readers.
const SHARED_PATHS = [
  'src/change-requests/core/structured-contract',
  'src/change-requests/core/deliverables',
  'src/change-requests/core/pipeline',
  'prisma/schema.prisma',
];

// A fingerprint that falls back (a path not there, git not answering) marks a seed stale; why is
// said at debug (run-logging 8.9).
function fallback(error: unknown, fields: Record<string, unknown>): void {
  getLogger().debug({ ...fields, err: error }, 'seed.fingerprint.fallback');
}

async function walk(root: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch (error) {
    fallback(error, { op: 'walk', path: root });
    return [];
  }
  const out: string[] = [];
  for (const name of entries.toSorted((a, b) => a.localeCompare(b))) {
    const full = path.join(root, name);
    const s = await stat(full);
    if (s.isDirectory()) out.push(...(await walk(full)));
    else out.push(full);
  }
  return out;
}

// sha256 over `<relative path>\0<content>\0` for every file under each root,
// roots in the given order. A missing root contributes nothing (and so
// changes the hash the day it appears).
export async function hashPaths(base: string, rels: readonly string[]): Promise<string> {
  const h = createHash('sha256');
  for (const rel of rels) {
    const full = path.join(base, rel);
    let s: Stats;
    try {
      s = await stat(full);
    } catch (error) {
      fallback(error, { op: 'hash_paths.stat', path: full });
      continue;
    }
    const files = s.isDirectory() ? await walk(full) : [full];
    for (const f of files) {
      h.update(path.relative(base, f));
      h.update('\0');
      h.update(await readFile(f));
      h.update('\0');
    }
  }
  return h.digest('hex');
}

export function contractFolderFor(activityType: string): string | null {
  let contractId: string | undefined;
  try {
    contractId = getDeliverableSpec(activityType).contractId;
  } catch (error) {
    fallback(error, { op: 'contract_folder', activityType });
    return null;
  }
  if (contractId === undefined) return null;
  return (contractId.split('@')[0] ?? contractId).replaceAll('_', '-');
}

export class SourceFingerprints {
  constructor(
    private readonly roots: SourceFingerprintRoots,
    private readonly execution: GitRawExecution,
  ) {}

  async shared(): Promise<string> {
    return await hashPaths(this.roots.apiRoot, SHARED_PATHS);
  }

  async perActivity(activityTypes: readonly string[]): Promise<SeedFingerprints['perActivity']> {
    const out: SeedFingerprints['perActivity'] = {};
    const activitiesRoot = path.join(
      this.roots.apiRoot,
      'src',
      'change-requests',
      'core',
      'activities',
    );
    let folders: string[] = [];
    try {
      folders = await readdir(activitiesRoot);
    } catch (error) {
      fallback(error, { op: 'activities', path: activitiesRoot });
      folders = [];
    }
    for (const t of [...new Set(activityTypes)].toSorted((a, b) => a.localeCompare(b))) {
      const prompt = await hashPaths(this.roots.promptRoot, [`${t}.md`, '_blocks']);
      const wanted = contractFolderFor(t);
      // `cr_review@1` lives in `cr-reviewer/`: exact name first, then prefix.
      const folder =
        wanted === null
          ? null
          : (folders.find((f) => f === wanted) ??
            folders.find((f) => f.startsWith(wanted)) ??
            null);
      const contract = folder === null ? '' : await hashPaths(activitiesRoot, [folder]);
      // eslint-disable-next-line security/detect-object-injection -- activity types come from the definition row
      out[t] = { prompt, contract };
    }
    return out;
  }

  async rogo(): Promise<SeedManifest['rogo']> {
    const migration = await this.latestMigration();
    if (this.roots.repoRoot === null) return { headSha: null, dirty: null, migration };
    try {
      const git = this.execution.client(this.roots.repoRoot);
      const headRaw = await git.raw(['rev-parse', 'HEAD']);
      const headSha = headRaw.trim();
      const status = await git.raw(['status', '--porcelain']);
      return { headSha, dirty: status.trim().length > 0, migration };
    } catch (error) {
      fallback(error, { op: 'rogo_head' });
      return { headSha: null, dirty: null, migration };
    }
  }

  private async latestMigration(): Promise<string | null> {
    try {
      const dirs = await readdir(path.join(this.roots.apiRoot, 'prisma', 'migrations'));
      const named = dirs.filter((d) => /^\d{14}_/.test(d)).toSorted((a, b) => a.localeCompare(b));
      return named.at(-1) ?? null;
    } catch (error) {
      fallback(error, { op: 'latest_migration' });
      return null;
    }
  }
}

export function hashText(text: string): string {
  return sha256(text);
}

// sha256 over a sorted list of (path, content) — the target repo's code map
// at a sha, or any document set.
export function hashDocuments(docs: readonly { path: string; content: string }[]): string {
  return sha256(
    [...docs]
      .toSorted((a, b) => a.path.localeCompare(b.path))
      .map((d) => `${d.path}\0${d.content}\0`)
      .join(''),
  );
}
