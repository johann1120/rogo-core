// cr:test seeds — the on-disk store: `<dataDir>/cr-test/seeds/<repo>/<scenario>/<step>/`
// holding `seed.json` (written last, by rename, so a half-written seed is
// never readable), `db.json` and `branch.bundle`. Every read validates; a
// seed from an older manifest version is refused, not guessed at.

/* eslint-disable security/detect-non-literal-fs-filename -- every path is composed from DATA_DIR + validated seed refs */

import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { absentOn } from '../../../shared/core/domain/absent-on.js';

import {
  type SeedDb,
  type SeedLocation,
  type SeedManifest,
  seedDbSchema,
  seedManifestSchema,
} from '../../core/seeds/manifest.js';

export const SEED_MANIFEST_FILE = 'seed.json';
export const SEED_DB_FILE = 'db.json';
export const SEED_BUNDLE_FILE = 'branch.bundle';

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

function assertSegment(value: string, what: string): void {
  if (!SAFE_SEGMENT.test(value)) throw new Error(`${what} "${value}" is not a safe path segment`);
}

export interface SeedFiles {
  manifest: SeedManifest;
  db: SeedDb;
}

export class FsSeedStore {
  constructor(private readonly dataDir: string) {}

  root(): string {
    return path.join(this.dataDir, 'cr-test', 'seeds');
  }

  dir(ref: SeedLocation): string {
    assertSegment(ref.repo, 'repo');
    assertSegment(ref.scenario, 'scenario');
    assertSegment(ref.step, 'step');
    return path.join(this.root(), ref.repo, ref.scenario, ref.step);
  }

  bundlePath(ref: SeedLocation): string {
    return path.join(this.dir(ref), SEED_BUNDLE_FILE);
  }

  async exists(ref: SeedLocation): Promise<boolean> {
    try {
      await stat(path.join(this.dir(ref), SEED_MANIFEST_FILE));
      return true;
    } catch (error) {
      // No manifest is no seed; any other failure is thrown, never read as none.
      absentOn(error, ['ENOENT', 'ENOTDIR']);
      return false;
    }
  }

  async list(): Promise<SeedLocation[]> {
    const out: SeedLocation[] = [];
    for (const repo of await this.subdirs(this.root())) {
      for (const scenario of await this.subdirs(path.join(this.root(), repo))) {
        for (const step of await this.subdirs(path.join(this.root(), repo, scenario))) {
          const ref = { repo, scenario, step };
          if (await this.exists(ref)) out.push(ref);
        }
      }
    }
    return out;
  }

  private async subdirs(dir: string): Promise<string[]> {
    try {
      const names = await readdir(dir);
      return names.filter((n) => SAFE_SEGMENT.test(n)).toSorted((a, b) => a.localeCompare(b));
    } catch (error) {
      absentOn(error, ['ENOENT', 'ENOTDIR']);
      return [];
    }
  }

  // Throws on a missing or invalid seed — the caller names the ref in its
  // own message.
  async read(ref: SeedLocation): Promise<SeedFiles> {
    const dir = this.dir(ref);
    const manifestRaw = await readFile(path.join(dir, SEED_MANIFEST_FILE), 'utf8');
    const manifest = seedManifestSchema.parse(JSON.parse(manifestRaw));
    const dbRaw = await readFile(path.join(dir, SEED_DB_FILE), 'utf8');
    const db = seedDbSchema.parse(JSON.parse(dbRaw));
    return { manifest, db };
  }

  async readManifest(ref: SeedLocation): Promise<SeedManifest> {
    const raw = await readFile(path.join(this.dir(ref), SEED_MANIFEST_FILE), 'utf8');
    return seedManifestSchema.parse(JSON.parse(raw));
  }

  // The bundle must already be at `bundlePath(ref)` (the git service writes
  // it there) — none for a seed whose tip is its base, which carries no code.
  // db.json first, then the manifest by atomic rename.
  async write(ref: SeedLocation, files: SeedFiles): Promise<string> {
    const dir = this.dir(ref);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, SEED_DB_FILE), JSON.stringify(files.db, null, 2), 'utf8');
    const tmp = path.join(dir, `${SEED_MANIFEST_FILE}.tmp`);
    await writeFile(tmp, JSON.stringify(files.manifest, null, 2), 'utf8');
    await rename(tmp, path.join(dir, SEED_MANIFEST_FILE));
    return dir;
  }

  async prepareDir(ref: SeedLocation): Promise<string> {
    const dir = this.dir(ref);
    await mkdir(dir, { recursive: true });
    return dir;
  }

  async remove(ref: SeedLocation): Promise<boolean> {
    const dir = this.dir(ref);
    if (!(await this.exists(ref))) return false;
    await rm(dir, { recursive: true, force: true });
    return true;
  }
}
