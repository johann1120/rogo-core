/* eslint-disable security/detect-non-literal-fs-filename -- the copy's own staging and data folders, from copy.sh / to-local.sh */
// Claude Code's transcripts from the source, under the copy's paths (copy.sh / to-local.sh).
//
//   node scripts/prod-copy/transcripts.mjs <staged> <dest> <src_data> <src_root> <copy_data> <copy_root>
//
// <staged> is the source's `<DATA_DIR>/harness/claude_code/projects/`, rsynced here; <dest> the
// copy's. A session resumes from `<dest>/<slug(cwd)>/<sessionId>.jsonl` (transcript-files.ts), and
// rewrite.sql has moved every cwd in the database onto the copy's paths — so each project folder is
// renamed to the slug of its rewritten cwd, and every path inside it is rewritten as rewrite.sql's.
// Folders are merged into <dest> (local keeps its own sessions); a file already there is replaced.
// <staged> is emptied.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { claudeProjectSlug } from '../../apps/api/src/agent-execution/infrastructure/agents/harnesses/claude-code/claude-project-slug.ts';

const [staged, dest, srcData, srcRoot, copyData, copyRoot] = process.argv.slice(2);
if (!copyRoot) {
  console.error(
    'usage: transcripts.mjs <staged> <dest> <src_data> <src_root> <copy_data> <copy_root>',
  );
  process.exit(2);
}

// rewrite.sql's order: DATA_DIR first, through placeholders (the copy's paths may start with the
// source's SOURCE_ROOT).
const pairs = [
  [`${srcData}/`, '@@ROGO_COPY_DATA@@/'],
  [`${srcRoot}/`, '@@ROGO_COPY_ROOT@@/'],
  ['@@ROGO_COPY_DATA@@/', `${copyData}/`],
  ['@@ROGO_COPY_ROOT@@/', `${copyRoot}/`],
];
const rewrite = (text) => pairs.reduce((t, [from, to]) => t.replaceAll(from, to), text);
// A cwd is a folder: `<root>` alone matches as `<root>/`.
const rewriteDir = (dir) => rewrite(`${dir}/`).slice(0, -1);

// claudeProjectDir's key: the real path when it exists, NFC on macOS.
function keyOf(dir) {
  let real = dir;
  try {
    real = realpathSync(dir);
  } catch {
    // not on this box (a removed worktree): keyed by the path as written
  }
  return process.platform === 'darwin' ? real.normalize('NFC') : real;
}

// The session's start cwd: the first transcript line that names one.
function cwdOf(folder) {
  for (const name of readdirSync(folder)) {
    if (!name.endsWith('.jsonl')) continue;
    for (const line of readFileSync(path.join(folder, name), 'utf8').split('\n')) {
      if (!line.includes('"cwd"')) continue;
      try {
        const cwd = JSON.parse(line).cwd;
        if (typeof cwd === 'string' && cwd !== '') return cwd;
      } catch {
        // a torn last line
      }
    }
  }
  return null;
}

// The new folder name. From the transcript's own cwd when its slug is this folder's name; else,
// for a slug short enough to carry no hash, by the slugged prefixes; else unchanged.
function renamed(name, folder) {
  const cwd = cwdOf(folder);
  if (cwd !== null && claudeProjectSlug(cwd) === name)
    return claudeProjectSlug(keyOf(rewriteDir(cwd)));
  if (name.length <= 200) {
    for (const [from, to] of [
      [srcData, copyData],
      [srcRoot, copyRoot],
    ]) {
      const prefix = claudeProjectSlug(`${from}/`);
      if (name.startsWith(prefix)) return claudeProjectSlug(`${to}/`) + name.slice(prefix.length);
    }
  }
  return null;
}

const TEXT = new Set(['.jsonl', '.json', '.txt', '.md']);
let files = 0;
function rewriteFiles(dir) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) {
      rewriteFiles(p);
      continue;
    }
    if (!TEXT.has(path.extname(name))) continue;
    const before = readFileSync(p, 'utf8');
    const after = rewrite(before);
    if (after !== before) {
      writeFileSync(p, after);
      files += 1;
    }
  }
}

// Move <from>'s entries into <to>, merging folders, replacing files.
function merge(from, to) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    const a = path.join(from, name);
    const b = path.join(to, name);
    if (statSync(a).isDirectory() && existsSync(b) && statSync(b).isDirectory()) merge(a, b);
    else {
      rmSync(b, { recursive: true, force: true });
      renameSync(a, b);
    }
  }
  rmSync(from, { recursive: true, force: true });
}

let moved = 0;
const unmapped = [];
mkdirSync(dest, { recursive: true });
for (const name of existsSync(staged) ? readdirSync(staged) : []) {
  const folder = path.join(staged, name);
  if (!statSync(folder).isDirectory()) continue;
  const next = renamed(name, folder);
  if (next === null) unmapped.push(name);
  rewriteFiles(folder);
  merge(folder, path.join(dest, next ?? name));
  moved += 1;
}
rmSync(staged, { recursive: true, force: true });
console.log(
  `copy: claude transcripts: ${moved} project folders into ${dest}, ${files} files rewritten` +
    (unmapped.length > 0 ? `; kept their source name (no cwd found): ${unmapped.join(', ')}` : ''),
);
