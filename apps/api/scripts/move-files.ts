// Move TypeScript files and rewrite every import that pointed at them
// (_plans/infrastructure-restructure.md, "How files move").
//
//   pnpm --filter @rogo/api exec tsx scripts/move-files.ts scripts/moves/<phase>.json
//   pnpm --filter @rogo/api exec tsx scripts/move-files.ts scripts/moves/<phase>.json --dry-run
//
// The mapping is a JSON array of { "from": "<path>", "to": "<path>" }, both
// relative to apps/api. `to` may be a file path or a directory ending in "/",
// in which case the basename is kept. The TypeScript language service (via
// ts-morph) rewrites the importers, the moved file's own relative imports and
// dynamic `import()` string literals; this script then puts the `.js`
// specifier suffix back, which ts-morph drops. Nothing here is smart about
// anything else: comments naming an old path, dependency-cruiser regexes,
// CLAUDE.md — those are the hand edits the plan lists per phase.
//
// Hand-editing relative import arithmetic across a hundred files is exactly
// where a restructure goes wrong; this exists so nobody does that.

/* eslint-disable security/detect-non-literal-fs-filename -- paths come from the operator's mapping file */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

import { Project, type SourceFile } from 'ts-morph';

interface Move {
  from: string;
  to: string;
}

const API_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function usage(): never {
  console.error('usage: tsx scripts/move-files.ts <mapping.json> [--dry-run]');
  process.exit(2);
}

async function readMapping(file: string): Promise<Move[]> {
  const raw = JSON.parse(await readFile(file, 'utf8')) as unknown;
  if (!Array.isArray(raw)) throw new TypeError(`${file}: expected a JSON array`);
  return raw.map((entry, i) => {
    const m = entry as Partial<Move>;
    if (typeof m.from !== 'string' || typeof m.to !== 'string') {
      throw new TypeError(`${file}[${String(i)}]: expected { from: string, to: string }`);
    }
    return { from: m.from, to: m.to };
  });
}

function targetOf(move: Move): string {
  const rel = move.to.endsWith('/') ? path.join(move.to, path.basename(move.from)) : move.to;
  return path.resolve(API_ROOT, rel);
}

// Validate the whole mapping before touching anything: a half-applied move
// set is worse than none.
function validate(moves: Move[], mappingFile: string): void {
  const problems: string[] = [];
  const targets = new Set<string>();
  for (const m of moves) {
    const to = targetOf(m);
    const toRel = path.relative(API_ROOT, to);
    if (!existsSync(path.resolve(API_ROOT, m.from))) problems.push(`missing source: ${m.from}`);
    if (existsSync(to)) problems.push(`target exists: ${toRel}`);
    if (targets.has(to)) problems.push(`duplicate target: ${toRel}`);
    targets.add(to);
  }
  if (problems.length > 0) {
    for (const p of problems) console.error(`  ${p}`);
    throw new Error(`${String(problems.length)} problem(s) in ${mappingFile}; nothing moved`);
  }
}

function applyMoves(project: Project, moves: Move[]): void {
  for (const m of moves) {
    const to = targetOf(m);
    const sf = project.getSourceFileOrThrow(path.resolve(API_ROOT, m.from));
    const importers = String(sf.getReferencingSourceFiles().length);
    console.log(`${m.from}\n  -> ${path.relative(API_ROOT, to)}  (${importers} importer(s))`);
    sf.move(to);
  }
}

// ts-morph rewrites a relative specifier WITHOUT its extension, and this
// package is ESM under moduleResolution node16 — every relative import must
// end in `.js`. Put it back on every specifier in every file the move touched.
function restoreJsSuffix(touched: SourceFile[]): number {
  let restored = 0;
  for (const sf of touched) {
    for (const lit of sf.getImportStringLiterals()) {
      const spec = lit.getLiteralValue();
      if (!spec.startsWith('.')) continue;
      // `path.extname` is wrong here: `Foo.port` has "extension" `.port`.
      if (/\.(?:js|mjs|cjs|json)$/.test(spec)) continue;
      lit.setLiteralValue(`${spec}.js`);
      restored += 1;
    }
  }
  return restored;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const mappingFile = args.find((a) => !a.startsWith('--'));
  if (!mappingFile) usage();

  const moves = await readMapping(path.resolve(API_ROOT, mappingFile));
  validate(moves, mappingFile);

  const project = new Project({ tsConfigFilePath: path.join(API_ROOT, 'tsconfig.json') });
  applyMoves(project, moves);

  const touched = project.getSourceFiles().filter((f) => !f.isSaved());
  const restored = restoreJsSuffix(touched);
  const summary = `${String(moves.length)} move(s), ${String(touched.length)} file(s), ${String(restored)} specifier(s) re-suffixed`;

  if (dryRun) {
    console.log(`\n--dry-run: ${summary}. Nothing written.`);
    return;
  }
  await project.save();
  console.log(`\n${summary}. Written.`);
}

try {
  await main();
} catch (error: unknown) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
