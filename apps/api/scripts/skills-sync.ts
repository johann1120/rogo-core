// Copies the repo's skill source `.claude/skills/` to Codex's `.agents/skills/`
// (_plans/mvp-rework/14-skills-for-my-sessions.md, 2.3): rsync semantics with `--delete` — a file
// that differs is rewritten, a file the source lacks is removed, and so is a folder left empty.
// Edit the source only; `pnpm lint:skills` (inside `pnpm lint`) fails on any difference.
//
//   pnpm skills:sync

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the repo root */

import { copyFile, mkdir, readdir, readFile, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

import { COPY_DIR, filesUnder, REPO_ROOT, SOURCE_DIR } from './skills-lint.js';

export interface SkillsSyncResult {
  // Relative to the copy's folder, sorted.
  written: string[];
  removed: string[];
}

async function sameBytes(a: string, b: string): Promise<boolean> {
  try {
    const [x, y] = await Promise.all([readFile(a), readFile(b)]);
    return x.equals(y);
  } catch {
    return false;
  }
}

// Removes every empty folder under `dir`, deepest first; `dir` itself stays.
async function pruneEmpty(dir: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const child = path.join(dir, entry.name);
    await pruneEmpty(child);
    const left = await readdir(child);
    if (left.length === 0) await rmdir(child);
  }
}

export async function syncSkills(root: string): Promise<SkillsSyncResult> {
  const source = path.join(root, SOURCE_DIR);
  const copy = path.join(root, COPY_DIR);
  const sourceFiles = await filesUnder(source);
  const keep = new Set(sourceFiles);
  const written: string[] = [];
  for (const file of sourceFiles) {
    const from = path.join(source, file);
    const to = path.join(copy, file);
    if (await sameBytes(from, to)) continue;
    await mkdir(path.dirname(to), { recursive: true });
    await copyFile(from, to);
    written.push(file);
  }
  const removed: string[] = [];
  for (const file of await filesUnder(copy)) {
    if (keep.has(file)) continue;
    await rm(path.join(copy, file));
    removed.push(file);
  }
  await mkdir(copy, { recursive: true });
  await pruneEmpty(copy);
  return { written, removed };
}

async function main(): Promise<void> {
  const { written, removed } = await syncSkills(REPO_ROOT);
  for (const file of written) console.log(`wrote   ${COPY_DIR}/${file}`);
  for (const file of removed) console.log(`removed ${COPY_DIR}/${file}`);
  console.log(
    `skills:sync: ${SOURCE_DIR} → ${COPY_DIR}, ${String(written.length)} written, ${String(removed.length)} removed`,
  );
}

// Imported by its spec; run by the entrypoint.
if (process.argv[1]?.endsWith('skills-sync.ts') === true) {
  await main();
}
